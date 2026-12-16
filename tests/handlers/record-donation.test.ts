import type { APIGatewayProxyEvent } from 'aws-lambda';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createRecordDonationHandler } from '../../src/handlers/record-donation';
import type {
  Donation,
  DonationStore,
  NotificationPublisher,
  SaveDonationResult,
  ServiceLogger,
} from '../../src/models/donation';
import { DonationService } from '../../src/services/donation-service';

function createApiGatewayRequest(
  overrides: Partial<APIGatewayProxyEvent> = {},
): APIGatewayProxyEvent {
  return {
    body: null,
    headers: {},
    multiValueHeaders: {},
    httpMethod: 'POST',
    isBase64Encoded: false,
    path: '/donations',
    pathParameters: null,
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    resource: '/donations',
    requestContext: {
      requestId: 'req-test-123',
    } as APIGatewayProxyEvent['requestContext'],
    ...overrides,
  };
}

function createInMemoryStore(): DonationStore {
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

describe('recordDonation handler (POST /donations)', () => {
  let store: DonationStore;
  let publishThankYou: ReturnType<typeof vi.fn<NotificationPublisher['publishThankYou']>>;
  let logger: ServiceLogger;
  let handler: (event: APIGatewayProxyEvent) => Promise<{
    statusCode: number;
    headers?: Record<string, string | number | boolean>;
    body: string;
  }>;

  beforeEach(() => {
    store = createInMemoryStore();
    publishThankYou = vi.fn<NotificationPublisher['publishThankYou']>().mockResolvedValue();
    logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const service = new DonationService({
      store,
      publisher: { publishThankYou },
      logger,
    });
    handler = createRecordDonationHandler({
      createService: () => service,
      createLogger: () => logger,
    });
  });

  test('returns 201 Created for a valid first donation', async () => {
    // GIVEN
    const firstDonationRequest = createApiGatewayRequest({
      body: JSON.stringify({ userId: 'user-1', amount: 25 }),
    });

    // WHEN
    const response = await handler(firstDonationRequest);
    const body = JSON.parse(response.body);

    // THEN
    expect(response.statusCode).toBe(201);
    expect(response.headers?.['Content-Type']).toBe('application/json');
    expect(response.headers?.['X-Correlation-Id']).toBe('req-test-123');
    expect(body.totalDonations).toBe(1);
    expect(body.thankYouSent).toBe(false);
    expect(body.donation).toMatchObject({
      userId: 'user-1',
      amount: 25,
      currency: 'GBP',
    });
  });

  test('returns 201 Created with thankYouSent true on a second donation', async () => {
    // GIVEN
    await handler(
      createApiGatewayRequest({ body: JSON.stringify({ userId: 'user-1', amount: 10 }) }),
    );
    const secondDonationRequest = createApiGatewayRequest({
      body: JSON.stringify({ userId: 'user-1', amount: 20 }),
    });

    // WHEN
    const secondResponse = await handler(secondDonationRequest);
    const body = JSON.parse(secondResponse.body);

    // THEN
    expect(secondResponse.statusCode).toBe(201);
    expect(body.totalDonations).toBe(2);
    expect(body.thankYouSent).toBe(true);
    expect(publishThankYou).toHaveBeenCalledTimes(1);
  });

  test('returns 200 OK when the same Idempotency-Key header is sent twice', async () => {
    // GIVEN
    const firstRequest = createApiGatewayRequest({
      headers: { 'Idempotency-Key': 'idem-key-1' },
      body: JSON.stringify({ userId: 'user-1', amount: 15 }),
    });
    await handler(firstRequest);

    const retryRequest = createApiGatewayRequest({
      headers: { 'idempotency-key': 'idem-key-1' },
      body: JSON.stringify({ userId: 'user-1', amount: 15 }),
    });

    // WHEN
    const retryResponse = await handler(retryRequest);
    const body = JSON.parse(retryResponse.body);

    // THEN
    expect(retryResponse.statusCode).toBe(200);
    expect(body.duplicate).toBe(true);
    expect(body.totalDonations).toBe(1);
    expect(body.donation.donationId).toBe('idem-key-1');
  });

  test('returns 400 Bad Request when the request body is invalid JSON', async () => {
    // GIVEN
    const malformedJsonRequest = createApiGatewayRequest({
      body: '{ not valid json',
    });

    // WHEN
    const response = await handler(malformedJsonRequest);
    const body = JSON.parse(response.body);

    // THEN
    expect(response.statusCode).toBe(400);
    expect(body.error.code).toBe('INVALID_JSON');
    expect(body.error.correlationId).toBe('req-test-123');
  });

  test('returns 400 Bad Request with field details when validation fails', async () => {
    // GIVEN
    const invalidPayloadRequest = createApiGatewayRequest({
      body: JSON.stringify({ userId: '', amount: -5 }),
    });

    // WHEN
    const response = await handler(invalidPayloadRequest);
    const body = JSON.parse(response.body);

    // THEN
    expect(response.statusCode).toBe(400);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details.length).toBeGreaterThanOrEqual(2);
  });

  test('returns 500 Internal Server Error and logs context when storage fails', async () => {
    // GIVEN
    const failingService = {
      recordDonation: vi.fn().mockRejectedValue(new Error('DynamoDB connection timeout')),
    } as unknown as DonationService;
    const failingHandler = createRecordDonationHandler({
      createService: () => failingService,
      createLogger: () => logger,
    });
    const donationRequest = createApiGatewayRequest({
      headers: { 'x-correlation-id': 'corr-999' },
      body: JSON.stringify({ userId: 'user-1', amount: 20 }),
    });

    // WHEN
    const response = await failingHandler(donationRequest);
    const body = JSON.parse(response.body);

    // THEN
    expect(response.statusCode).toBe(500);
    expect(body.error).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
      correlationId: 'corr-999',
    });
    expect(logger.error).toHaveBeenCalledWith(
      'Unhandled error recording donation',
      expect.objectContaining({ error: 'DynamoDB connection timeout' }),
    );
  });
});
