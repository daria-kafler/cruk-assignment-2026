/**
 * Structured JSON logger backed by AWS Lambda Powertools with optional per-request correlation IDs.
 */
import { Logger } from '@aws-lambda-powertools/logger';
import type { ServiceLogger } from './models/donation';

const baseLogger = new Logger({
  serviceName: 'cruk-donation-service',
});

export function createLogger(correlationId?: string): ServiceLogger {
  const child = correlationId
    ? baseLogger.createChild({ persistentLogAttributes: { correlationId } })
    : baseLogger;

  return {
    info(message, context) {
      if (context) {
        child.info(message, context);
      } else {
        child.info(message);
      }
    },
    warn(message, context) {
      if (context) {
        child.warn(message, context);
      } else {
        child.warn(message);
      }
    },
    error(message, context) {
      if (context) {
        child.error(message, context);
      } else {
        child.error(message);
      }
    },
  };
}
