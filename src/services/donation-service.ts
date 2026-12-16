/**
 * Core donation business logic: records idempotent GBP donations, tracks user counts,
 * and triggers a once-only thank-you notification when a user crosses the donation milestone.
 */
import { randomUUID } from 'node:crypto';
import type {
  Donation,
  DonationRepository,
  NotificationPublisher,
  RecordDonationResult,
  ServiceLogger,
  UserDonationsResult,
} from '../models/donation';
import type { CreateDonationInput } from '../models/validation';

export const DEFAULT_THANK_YOU_MILESTONE = 2;

export interface DonationServiceDependencies {
  repository: DonationRepository;
  publisher: NotificationPublisher;
  logger: ServiceLogger;
  thankYouMilestone?: number;
}

export class DonationService {
  private readonly repository: DonationRepository;
  private readonly publisher: NotificationPublisher;
  private readonly logger: ServiceLogger;
  private readonly thankYouMilestone: number;

  constructor(deps: DonationServiceDependencies) {
    this.repository = deps.repository;
    this.publisher = deps.publisher;
    this.logger = deps.logger;
    this.thankYouMilestone = deps.thankYouMilestone ?? DEFAULT_THANK_YOU_MILESTONE;
  }

  async recordDonation(input: CreateDonationInput): Promise<RecordDonationResult> {
    const candidate: Donation = {
      donationId: input.donationId ?? randomUUID(),
      userId: input.userId,
      amount: input.amount,
      currency: 'GBP',
      createdAt: new Date().toISOString(),
    };

    const saveResult = await this.repository.save(candidate);
    const donations = await this.repository.findByUserId(input.userId);
    const totalDonations = donations.length;

    if (!saveResult.created) {
      this.logger.info('Duplicate donation ignored', {
        userId: input.userId,
        donationId: saveResult.donation.donationId,
        totalDonations,
      });

      return {
        donation: saveResult.donation,
        totalDonations,
        thankYouSent: false,
        duplicate: true,
      };
    }

    this.logger.info('Donation recorded', {
      userId: input.userId,
      donationId: saveResult.donation.donationId,
      amount: saveResult.donation.amount,
      totalDonations,
    });

    const thankYouSent = await this.maybeSendThankYou(
      saveResult.donation,
      totalDonations,
    );

    return {
      donation: saveResult.donation,
      totalDonations,
      thankYouSent,
      duplicate: false,
    };
  }

  async getUserDonations(userId: string): Promise<UserDonationsResult> {
    const donations = await this.repository.findByUserId(userId);
    return {
      userId,
      totalDonations: donations.length,
      donations,
    };
  }

  private async maybeSendThankYou(
    donation: Donation,
    totalDonations: number,
  ): Promise<boolean> {
    if (totalDonations < this.thankYouMilestone) {
      return false;
    }

    const claimed = await this.repository.tryClaimMilestone(
      donation.userId,
      this.thankYouMilestone,
    );

    if (!claimed) {
      return false;
    }

    const notification = {
      userId: donation.userId,
      donationId: donation.donationId,
      totalDonations,
      milestone: this.thankYouMilestone,
      message: `Thank you so much for making ${totalDonations} donations to Cancer Research UK! Your continued support helps fund life-saving research.`,
    };

    try {
      await this.publisher.publishThankYou(notification);
      this.logger.info('Thank-you notification published', {
        userId: donation.userId,
        donationId: donation.donationId,
        totalDonations,
        milestone: this.thankYouMilestone,
      });
      return true;
    } catch (error) {
      this.logger.error('Failed to publish thank-you notification', {
        userId: donation.userId,
        donationId: donation.donationId,
        totalDonations,
        milestone: this.thankYouMilestone,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }
}
