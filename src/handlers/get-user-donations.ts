/**
 * AWS Lambda handler for GET /users/{userId}/donations: returns a user's
 * recorded donations and total count using read-only database access.
 */
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { DonationsTableClient } from '../db/donations-table-client';
import { createLogger } from '../logger';
import type { DonationStore, ServiceLogger } from '../models/donation';
import {
  errorResponse,
  getCorrelationId,
  jsonResponse,
  requireEnv,
} from './http-utils';

export interface GetUserDonationsHandlerDeps {
  getStore: () => DonationStore;
  createLogger: (correlationId: string) => ServiceLogger;
}

let cachedTableClient: DonationsTableClient | undefined;

function getDefaultStore(): DonationStore {
  // Reused across warm Lambda invocations to avoid recreating AWS SDK clients
  cachedTableClient ??= new DonationsTableClient(
    requireEnv('DONATIONS_TABLE_NAME'),
  );
  return cachedTableClient;
}

export function createGetUserDonationsHandler(
  deps: GetUserDonationsHandlerDeps = {
    getStore: getDefaultStore,
    createLogger,
  },
) {
  return async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
    const correlationId = getCorrelationId(event);
    const logger = deps.createLogger(correlationId);

    const rawUserId = event.pathParameters?.userId;
    const userId = rawUserId ? decodeURIComponent(rawUserId).trim() : '';

    if (!userId) {
      logger.warn('Rejected request with missing or blank userId path parameter');
      return errorResponse(
        400,
        'VALIDATION_ERROR',
        'userId path parameter is required',
        correlationId,
      );
    }

    try {
      const donations = await deps.getStore().findByUserId(userId);
      return jsonResponse(
        200,
        {
          userId,
          totalDonations: donations.length,
          donations,
        },
        correlationId,
      );
    } catch (error) {
      logger.error('Unhandled error fetching user donations', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
      return errorResponse(
        500,
        'INTERNAL_ERROR',
        'An unexpected error occurred',
        correlationId,
      );
    }
  };
}

export const handler = createGetUserDonationsHandler();
