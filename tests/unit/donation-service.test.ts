import { beforeEach, describe, expect, test, vi } from 'vitest';
import type {
  Donation,
  DonationRepository,
  NotificationPublisher,
  SaveDonationResult,
  ServiceLogger,
} from '../../src/models/donation';
import { DonationService } from '../../src/services/donation-service';

function createInMemoryTestRepository(): DonationRepository {
  const donationsByUser = new Map<string, Donation[]>();
  const claimedMilestones = new Set<string>();

  return {
    async save(donation: Donation): Promise<SaveDonationResult> {
      const existingList = donationsByUser.get(donation.userId) ?? [];
      const existing = existingList.find((d) => d.donationId === donation.donationId);
      if (existing) {
        return { created: false, donation: existing };
      }

      donationsByUser.set(donation.userId, [...existingList, donation]);
      return { created: true, donation };
    },

    async findByUserId(userId: string): Promise<Donation[]> {
      return donationsByUser.get(userId) ?? [];
    },

    async tryClaimMilestone(userId: string, milestone: number): Promise<boolean> {
      const key = `${userId}#${milestone}`;
      if (claimedMilestones.has(key)) {
        return false;
      }
      claimedMilestones.add(key);
      return true;
    },
  };
}

describe('DonationService', () => {
  let repository: DonationRepository;
  let publishThankYou: ReturnType<typeof vi.fn<NotificationPublisher['publishThankYou']>>;
  let publisher: NotificationPublisher;
  let logger: ServiceLogger;
  let service: DonationService;

  beforeEach(() => {
    repository = createInMemoryTestRepository();
    publishThankYou = vi.fn<NotificationPublisher['publishThankYou']>().mockResolvedValue();
    publisher = { publishThankYou };
    logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    service = new DonationService({ repository, publisher, logger });
  });

  test('records a first donation in GBP without sending a thank-you notification', async () => {
    // GIVEN
    const newSupporterDonation = { userId: 'user-1', amount: 20 };

    // WHEN
    const firstDonation = await service.recordDonation(newSupporterDonation);

    // THEN
    expect(firstDonation.duplicate).toBe(false);
    expect(firstDonation.totalDonations).toBe(1);
    expect(firstDonation.thankYouSent).toBe(false);
    expect(firstDonation.donation).toMatchObject({
      userId: 'user-1',
      amount: 20,
      currency: 'GBP',
    });
    expect(firstDonation.donation.donationId).toBeTruthy();
    expect(firstDonation.donation.createdAt).toBeTruthy();
    expect(publishThankYou).not.toHaveBeenCalled();
  });

  test('sends a special thank-you notification once when a user makes their 2nd donation', async () => {
    // GIVEN
    await service.recordDonation({ userId: 'user-1', amount: 15 });

    // WHEN
    const secondDonation = await service.recordDonation({ userId: 'user-1', amount: 30 });

    // THEN
    expect(secondDonation.duplicate).toBe(false);
    expect(secondDonation.totalDonations).toBe(2);
    expect(secondDonation.thankYouSent).toBe(true);
    expect(publishThankYou).toHaveBeenCalledTimes(1);
    expect(publishThankYou).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        donationId: secondDonation.donation.donationId,
        totalDonations: 2,
        milestone: 2,
      }),
    );
  });

  test('does not re-send the special thank-you notification on a 3rd donation', async () => {
    // GIVEN
    await service.recordDonation({ userId: 'user-1', amount: 10 });
    await service.recordDonation({ userId: 'user-1', amount: 10 });

    // WHEN
    const thirdDonation = await service.recordDonation({ userId: 'user-1', amount: 10 });

    // THEN
    expect(thirdDonation.duplicate).toBe(false);
    expect(thirdDonation.totalDonations).toBe(3);
    expect(thirdDonation.thankYouSent).toBe(false);
    expect(publishThankYou).toHaveBeenCalledTimes(1);
  });

  test('tracks donation counts independently per user', async () => {
    // GIVEN
    const userDonation = await service.recordDonation({ userId: 'user-1', amount: 10 });

    // WHEN
    const differentUserDonation = await service.recordDonation({ userId: 'user-2', amount: 25 });
    const userOneHistory = await service.getUserDonations('user-1');

    // THEN
    expect(userDonation.totalDonations).toBe(1);
    expect(differentUserDonation.totalDonations).toBe(1);
    expect(differentUserDonation.thankYouSent).toBe(false);
    expect(userOneHistory.totalDonations).toBe(1);
    expect(publishThankYou).not.toHaveBeenCalled();
  });

  test('handles duplicate donationId idempotently without double-counting or triggering thank-you', async () => {
    // GIVEN
    const originalDonation = await service.recordDonation({
      userId: 'user-1',
      amount: 20,
      donationId: 'don-abc',
    });

    // WHEN
    const duplicateRetry = await service.recordDonation({
      userId: 'user-1',
      amount: 20,
      donationId: 'don-abc',
    });

    // THEN
    expect(duplicateRetry.duplicate).toBe(true);
    expect(duplicateRetry.totalDonations).toBe(1);
    expect(duplicateRetry.thankYouSent).toBe(false);
    expect(duplicateRetry.donation).toEqual(originalDonation.donation);
    expect(publishThankYou).not.toHaveBeenCalled();
  });

  test('persists the donation and logs an error if notification publishing fails', async () => {
    // GIVEN
    await service.recordDonation({ userId: 'user-1', amount: 10 });
    publishThankYou.mockRejectedValueOnce(new Error('SNS unavailable'));

    // WHEN
    const secondDonationWithSnsOutage = await service.recordDonation({
      userId: 'user-1',
      amount: 25,
    });

    // THEN
    expect(secondDonationWithSnsOutage.duplicate).toBe(false);
    expect(secondDonationWithSnsOutage.totalDonations).toBe(2);
    expect(secondDonationWithSnsOutage.thankYouSent).toBe(false);
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to publish thank-you notification',
      expect.objectContaining({
        userId: 'user-1',
        totalDonations: 2,
        milestone: 2,
        error: 'SNS unavailable',
      }),
    );

    const savedHistory = await service.getUserDonations('user-1');
    expect(savedHistory.totalDonations).toBe(2);
  });

  test('returns a user donation history and total count', async () => {
    // GIVEN
    await service.recordDonation({ userId: 'user-1', amount: 12, donationId: 'd-1' });
    await service.recordDonation({ userId: 'user-1', amount: 18, donationId: 'd-2' });

    // WHEN
    const userHistory = await service.getUserDonations('user-1');

    // THEN
    expect(userHistory.userId).toBe('user-1');
    expect(userHistory.totalDonations).toBe(2);
    expect(userHistory.donations).toHaveLength(2);
    expect(userHistory.donations.map((d) => d.donationId)).toEqual(['d-1', 'd-2']);
  });
});
