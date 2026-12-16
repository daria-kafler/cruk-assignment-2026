/**
 * Shared HTTP response builders, header helpers, and environment variable lookup
 * for API Gateway Lambda handlers.
 */
import { randomUUID } from 'node:crypto';
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';

const BASE_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
};

export function getHeader(
  headers: APIGatewayProxyEvent['headers'] | undefined,
  headerName: string,
): string | undefined {
  if (!headers) {
    return undefined;
  }

  const target = headerName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target && value) {
      return value;
    }
  }

  return undefined;
}

export function getCorrelationId(event: APIGatewayProxyEvent): string {
  return (
    getHeader(event.headers, 'x-correlation-id') ??
    event.requestContext?.requestId ??
    randomUUID()
  );
}

export function jsonResponse(
  statusCode: number,
  body: unknown,
  correlationId: string,
): APIGatewayProxyResult {
  return {
    statusCode,
    headers: {
      ...BASE_HEADERS,
      'X-Correlation-Id': correlationId,
    },
    body: JSON.stringify(body),
  };
}

export function errorResponse(
  statusCode: number,
  code: string,
  message: string,
  correlationId: string,
  details?: unknown,
): APIGatewayProxyResult {
  return jsonResponse(
    statusCode,
    {
      error: {
        code,
        message,
        ...(details !== undefined ? { details } : {}),
        correlationId,
      },
    },
    correlationId,
  );
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}
