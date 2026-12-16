import type { APIGatewayProxyEvent } from 'aws-lambda';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createGetUserDonationsHandler } from '../../src/handlers/get-user-donations';
import type {
  Donation,
  DonationStore,
  ServiceLogger,
} from '../../src/models/donation';

function createApiGatewayRequest(
  overrides: Partial<APIGatewayProxyEvent> = {},
): APIGatewayProxyEvent {
  return {
    body: null,
    headers: {},
    multiValueHeaders: {},
    httpMethod: 'GET',
    isBase64Encoded: false,
    path: '/users/user-1/donations',
    pathParameters: { userId: 'user-1' },
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    resource: '/users/{userId}/donations',
    requestContext: {
      requestId: 'req-get-456',
    } as APIGatewayProxyEvent['requestContext'],
    ...overrides,
  };
}

describe('getUserDonations handler (GET /users/{userId}/donations)', () => {
  let findByUserId: ReturnType<typeof vi.fn<DonationStore['findByUserId']>>;
  let logger: ServiceLogger;
  let handler: (event: APIGatewayProxyEvent) => Promise<{
    statusCode: number;
    headers?: Record<string, string | number | boolean>;
    body: string;
  }>;

  beforeEach(() => {
    findByUserId = vi.fn<DonationStore['findByUserId']>();
    logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const fakeStore = { findByUserId } as unknown as DonationStore;
    handler = createGetUserDonationsHandler({
      getStore: () => fakeStore,
      createLogger: () => logger,
    });
  });

  test('returns 200 OK with the user donation history and count', async () => {
    // GIVEN
    const savedDonations: Donation[] = [
      {
        donationId: 'don-1',
        userId: 'user-1',
        amount: 10,
        currency: 'GBP',
        createdAt: '2026-12-16T10:00:00.000Z',
      },
      {
        donationId: 'don-2',
        userId: 'user-1',
        amount: 25,
        currency: 'GBP',
        createdAt: '2026-12-16T11:00:00.000Z',
      },
    ];
    findByUserId.mockResolvedValueOnce(savedDonations);
    const getHistoryRequest = createApiGatewayRequest({
      pathParameters: { userId: 'user-1' },
    });

    // WHEN
    const response = await handler(getHistoryRequest);
    const body = JSON.parse(response.body);

    // THEN
    expect(response.statusCode).toBe(200);
    expect(response.headers?.['X-Correlation-Id']).toBe('req-get-456');
    expect(body).toEqual({
      userId: 'user-1',
      totalDonations: 2,
      donations: savedDonations,
    });
    expect(findByUserId).toHaveBeenCalledWith('user-1');
  });

  test('returns 400 Bad Request when userId path parameter is missing or blank', async () => {
    // GIVEN
    const missingUserIdRequest = createApiGatewayRequest({
      pathParameters: { userId: '   ' },
    });

    // WHEN
    const response = await handler(missingUserIdRequest);
    const body = JSON.parse(response.body);

    // THEN
    expect(response.statusCode).toBe(400);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(findByUserId).not.toHaveBeenCalled();
  });

  test('returns 500 Internal Server Error and logs context when storage fails', async () => {
    // GIVEN
    findByUserId.mockRejectedValueOnce(new Error('DynamoDB read error'));
    const failingHistoryRequest = createApiGatewayRequest({
      pathParameters: { userId: 'user-1' },
    });

    // WHEN
    const response = await handler(failingHistoryRequest);
    const body = JSON.parse(response.body);

    // THEN
    expect(response.statusCode).toBe(500);
    expect(body.error).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
      correlationId: 'req-get-456',
    });
    expect(logger.error).toHaveBeenCalledWith(
      'Unhandled error fetching user donations',
      expect.objectContaining({ userId: 'user-1', error: 'DynamoDB read error' }),
    );
  });
});
