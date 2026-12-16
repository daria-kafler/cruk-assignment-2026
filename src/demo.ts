/**
 * Single-command local smoke test that exercises both Lambda handlers end-to-end
 * (1st -> 2nd -> 3rd donation, idempotent retry, history lookup, and validation error)
 * against an in-memory store with real Powertools structured JSON logs.
 */
import { randomUUID } from 'node:crypto';
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { createGetUserDonationsHandler } from './handlers/get-user-donations';
import { createRecordDonationHandler } from './handlers/record-donation';
import { createLogger } from './logger';
import type {
  Donation,
  DonationStore,
  NotificationPublisher,
  SaveDonationResult,
} from './models/donation';
import { DonationService } from './services/donation-service';

const CYAN = '\x1b[36m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const DIM = '\x1b[2m';
const BOLD = '\x1b[1m';
const RESET = '\x1b[0m';

function createLocalStore(): DonationStore {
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

function buildRequest(
  method: 'GET' | 'POST',
  path: string,
  options: {
    body?: unknown;
    headers?: Record<string, string>;
    pathParameters?: Record<string, string>;
  } = {},
): APIGatewayProxyEvent {
  return {
    body: options.body !== undefined ? JSON.stringify(options.body) : null,
    headers: options.headers ?? {},
    multiValueHeaders: {},
    httpMethod: method,
    isBase64Encoded: false,
    path,
    pathParameters: options.pathParameters ?? null,
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    resource: path,
    requestContext: {
      requestId: randomUUID(),
    } as APIGatewayProxyEvent['requestContext'],
  };
}

async function runStep(
  title: string,
  requestSummary: string,
  execute: () => Promise<APIGatewayProxyResult>,
): Promise<void> {
  console.log(`\n${DIM}${'─'.repeat(64)}${RESET}`);
  console.log(`${BOLD}${CYAN}${title}${RESET}`);
  console.log(`${DIM}→ ${requestSummary}${RESET}\n`);

  const response = await execute();
  const statusColour = response.statusCode < 400 ? GREEN : YELLOW;

  console.log(`\n${BOLD}${statusColour}← HTTP ${response.statusCode}${RESET}`);
  console.log(JSON.stringify(JSON.parse(response.body), null, 2));
}

async function runDemo(): Promise<void> {
  const store = createLocalStore();
  const publisher: NotificationPublisher = {
    async publishThankYou(notification) {
      console.log(
        `\n${BOLD}${GREEN}★ [SNS THANK-YOU PUBLISHED]${RESET}`,
        JSON.stringify(notification, null, 2),
      );
    },
  };

  const recordDonation = createRecordDonationHandler({
    createService: (logger) => new DonationService({ store, publisher, logger }),
    createLogger,
  });
  const getUserDonations = createGetUserDonationsHandler({
    getStore: () => store,
    createLogger,
  });

  await runStep(
    '1. First donation (expect 201, thankYouSent: false)',
    'POST /donations  {"userId":"user-1","amount":20}',
    () =>
      recordDonation(
        buildRequest('POST', '/donations', { body: { userId: 'user-1', amount: 20 } }),
      ),
  );

  await runStep(
    '2. Second donation (expect 201, thankYouSent: true + SNS message)',
    'POST /donations  {"userId":"user-1","amount":35}',
    () =>
      recordDonation(
        buildRequest('POST', '/donations', { body: { userId: 'user-1', amount: 35 } }),
      ),
  );

  await runStep(
    '3. Third donation (expect 201, thankYouSent: false — once-only milestone)',
    'POST /donations  {"userId":"user-1","amount":15}',
    () =>
      recordDonation(
        buildRequest('POST', '/donations', { body: { userId: 'user-1', amount: 15 } }),
      ),
  );

  await runStep(
    '4a. New donation with an Idempotency-Key — saved normally (expect 201)',
    'POST /donations  [Idempotency-Key: retry-demo-1]  {"userId":"user-1","amount":10}',
    () =>
      recordDonation(
        buildRequest('POST', '/donations', {
          headers: { 'Idempotency-Key': 'retry-demo-1' },
          body: { userId: 'user-1', amount: 10 },
        }),
      ),
  );

  await runStep(
    '4b. Simulated network retry of 4a (same Idempotency-Key) — ignored, count stays 4 (expect 200)',
    'POST /donations  [Idempotency-Key: retry-demo-1]  {"userId":"user-1","amount":10}',
    () =>
      recordDonation(
        buildRequest('POST', '/donations', {
          headers: { 'Idempotency-Key': 'retry-demo-1' },
          body: { userId: 'user-1', amount: 10 },
        }),
      ),
  );

  await runStep(
    '5. Fetch user donation history (expect 200, totalDonations: 4)',
    'GET /users/user-1/donations',
    () =>
      getUserDonations(
        buildRequest('GET', '/users/user-1/donations', {
          pathParameters: { userId: 'user-1' },
        }),
      ),
  );

  await runStep(
    '6. Invalid payload (expect 400 VALIDATION_ERROR)',
    'POST /donations  {"userId":"","amount":-5}',
    () =>
      recordDonation(
        buildRequest('POST', '/donations', { body: { userId: '', amount: -5 } }),
      ),
  );

  console.log(`\n${DIM}${'─'.repeat(64)}${RESET}\n`);
}

void runDemo();
