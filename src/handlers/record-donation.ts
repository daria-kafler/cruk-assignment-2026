/**
 * AWS Lambda handler for POST /donations: parses and validates the request,
 * records the donation, and returns whether the thank-you milestone was triggered.
 */
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { DonationsTableClient } from '../db/donations-table-client';
import { createLogger } from '../logger';
import type { ServiceLogger } from '../models/donation';
import { validateCreateDonation } from '../models/validation';
import { SnsNotificationPublisher } from '../notifications/sns-notification-publisher';
import { DonationService } from '../services/donation-service';
import {
  errorResponse,
  getCorrelationId,
  getHeader,
  jsonResponse,
  requireEnv,
} from './http-utils';

export interface RecordDonationHandlerDeps {
  createService: (logger: ServiceLogger) => DonationService;
  createLogger: (correlationId: string) => ServiceLogger;
}

let cachedTableClient: DonationsTableClient | undefined;
let cachedPublisher: SnsNotificationPublisher | undefined;

function getDefaultService(logger: ServiceLogger): DonationService {
  // Reused across warm Lambda invocations to avoid recreating AWS SDK clients
  cachedTableClient ??= new DonationsTableClient(
    requireEnv('DONATIONS_TABLE_NAME'),
  );
  cachedPublisher ??= new SnsNotificationPublisher(
    requireEnv('THANK_YOU_TOPIC_ARN'),
  );

  return new DonationService({
    store: cachedTableClient,
    publisher: cachedPublisher,
    logger,
  });
}

function parseJsonBody(rawBody: string | null): { ok: true; value: unknown } | { ok: false } {
  if (!rawBody) {
    return { ok: false };
  }

  try {
    return { ok: true, value: JSON.parse(rawBody) };
  } catch {
    return { ok: false };
  }
}

export function createRecordDonationHandler(
  deps: RecordDonationHandlerDeps = {
    createService: getDefaultService,
    createLogger,
  },
) {
  return async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
    const correlationId = getCorrelationId(event);
    const logger = deps.createLogger(correlationId);

    const parsedBody = parseJsonBody(event.body);
    if (!parsedBody.ok) {
      logger.warn('Rejected request with invalid JSON body');
      return errorResponse(
        400,
        'INVALID_JSON',
        'Request body must be valid JSON',
        correlationId,
      );
    }

    const idempotencyKey = getHeader(event.headers, 'idempotency-key');
    const payload =
      idempotencyKey &&
      typeof parsedBody.value === 'object' &&
      parsedBody.value !== null &&
      !Array.isArray(parsedBody.value) &&
      !('donationId' in parsedBody.value)
        ? { ...parsedBody.value, donationId: idempotencyKey }
        : parsedBody.value;

    const validation = validateCreateDonation(payload);
    if (!validation.success) {
      logger.warn('Rejected donation request due to validation errors', {
        errors: validation.errors,
      });
      return errorResponse(
        400,
        'VALIDATION_ERROR',
        'Invalid donation payload',
        correlationId,
        validation.errors,
      );
    }

    try {
      const service = deps.createService(logger);
      const outcome = await service.recordDonation(validation.data);

      if (outcome.duplicate) {
        return jsonResponse(
          200,
          {
            donation: outcome.donation,
            totalDonations: outcome.totalDonations,
            thankYouSent: outcome.thankYouSent,
            duplicate: true,
          },
          correlationId,
        );
      }

      return jsonResponse(
        201,
        {
          donation: outcome.donation,
          totalDonations: outcome.totalDonations,
          thankYouSent: outcome.thankYouSent,
        },
        correlationId,
      );
    } catch (error) {
      logger.error('Unhandled error recording donation', {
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

export const handler = createRecordDonationHandler();
