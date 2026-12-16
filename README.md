# CRUK Donation Service

A serverless TypeScript service on AWS that records GBP donations, tracks each supporter's donation count, and publishes a one-time thank-you notification via **Amazon SNS** when a supporter reaches **2 donations**.

- **Live API:** `https://53eq7uq3l6.execute-api.eu-west-2.amazonaws.com/v1/` *(try it below under [Live API](#live-api-try-online))*

---

## Architecture

```mermaid
flowchart LR
    Client["Any Client"] -->|"HTTPS JSON"| APIGW["API Gateway (REST API)"]
    APIGW -->|"POST /donations"| RecordFn["Lambda: record-donation (Node 26)"]
    APIGW -->|"GET /users/{userId}/donations"| ListFn["Lambda: get-user-donations (Node 26)"]
    RecordFn -->|"PutItem + Consistent Query"| DDB[("DynamoDB: DonationsTable")]
    ListFn -->|"Consistent Query"| DDB
    RecordFn -->|"Publish once on 1 -> 2"| SNS["SNS: ThankYouNotificationsTopic"]
    RecordFn -.->|"JSON Logs"| CW["CloudWatch Logs & Alarms"]
    ListFn -.->|"JSON Logs"| CW
```

### Project structure
- `bin/` & `lib/` — AWS CDK v2 stack (`RecruitmentNodejsTestStack`)
- `src/models/` — domain types, `DonationStore` / `NotificationPublisher` interfaces, and Zod validation
- `src/services/` — core donation & milestone logic (decoupled from AWS SDK)
- `src/db/` — DynamoDB table client (`DonationsTableClient`)
- `src/notifications/` — Amazon SNS publisher (`SnsNotificationPublisher`)
- `src/handlers/` — API Gateway Lambda handlers (`POST /donations`, `GET /users/{userId}/donations`)
- `src/logger.ts` — structured JSON logger (`@aws-lambda-powertools/logger`)
- `src/demo.ts` — single-command local smoke test exercising both handlers end-to-end without AWS
- `tests/` — unit, handler, and CDK template tests (Vitest, `GIVEN / WHEN / THEN`)

### Design & Trade-offs
- **Test-Driven Development (TDD) & modernised toolchain:** Core business logic, validation, and API Gateway Lambda handlers were built test-first (`Red -> Green -> Refactor`) using `GIVEN / WHEN / THEN` tests. The starter repo was upgraded from deprecated CDK v1 (`@aws-cdk/core`) to CDK v2 (`aws-cdk-lib`), targeting Lambda's Node.js 26 LTS (`nodejs26.x`, ARM64) runtime and switching to Vitest + `tsx` for TypeScript 7 compatibility.
- **On-demand DynamoDB (`PAY_PER_REQUEST`):** Lambda containers are stateless and scale horizontally, so an in-memory map would lose data on cold starts and diverge across concurrent instances. DynamoDB provides serverless persistence with zero idle cost.
- **Single-table keys & race-safe milestone claim:** Donations (`SortKey = DONATION#<id>`) and milestone claims (`SortKey = MILESTONE#2`) share one table partitioned by `USER#<userId>`. Claiming `MILESTONE#2` uses an atomic conditional write (`attribute_not_exists`), preventing duplicate thank-you notifications even when two requests arrive simultaneously.
- **Idempotency & persist-first resilience:** Optional `donationId` / `Idempotency-Key` prevents retries from double-counting donations. Donations are saved before SNS is called; if SNS fails, the error is logged with full context and the API still returns `201` (`thankYouSent: false`) rather than dropping a recorded donation.
- **Least-privilege IAM:** `record-donation` has DynamoDB read/write and `sns:Publish`; `get-user-donations` only has read-only DynamoDB access.

---

## Running & Testing Locally

Requires **Node.js 22+** (developed on Node.js 26 LTS).

```bash
npm install
npm run build   # TypeScript type-check (tsc --noEmit)
npm test        # Unit, handler, and CDK assertion tests (35 tests)
npm run demo    # Runs an end-to-end local walkthrough in one terminal
npx cdk synth   # Bundles Lambdas via esbuild and outputs CloudFormation YAML
```

### What `npm run demo` runs
In a single terminal (no AWS account or second window needed), `npm run demo` invokes both Lambda handlers against an in-memory store and prints the HTTP responses, Powertools JSON logs, and simulated SNS thank-you message for:
1. First donation (`201`, `thankYouSent: false`)
2. Second donation (`201`, `thankYouSent: true` + SNS thank-you payload)
3. Third donation (`201`, `thankYouSent: false` — once-only milestone)
4. Simulated network retry using `Idempotency-Key` (first request saves with `201`; identical retry is ignored with `200`, `duplicate: true`, and no double-counting)
5. Fetching user history (`200`, `totalDonations: 4`)
6. Invalid payload (`400`, `VALIDATION_ERROR` with `correlationId`)

---

## API

All amounts are in GBP — Cancer Research UK is a UK charity, so fixing input currency to GBP keeps validation simple while returning `"currency": "GBP"` in responses so payloads remain self-describing for any client. Endpoints are unauthenticated as requested in the assignment brief.

| Endpoint | Purpose | Responses |
| --- | --- | --- |
| `POST /donations` | Record a donation and trigger a one-time SNS thank-you when count reaches 2 | `201 Created`, `200 OK` (duplicate retry), `400 Bad Request`, `500 Internal Server Error` |
| `GET /users/{userId}/donations` | Fetch a user's donation history and total count | `200 OK`, `400 Bad Request`, `500 Internal Server Error` |

**`POST /donations` payload:**
```json
{
  "userId": "user-1",
  "amount": 25.5,
  "donationId": "optional-idempotency-id"
}
```
An `Idempotency-Key` header can be used instead of `donationId` in the body. All errors return JSON containing a `correlationId` (also returned in the `X-Correlation-Id` header) without exposing stack traces.

### Live API (Try Online)

Base URL: **`https://53eq7uq3l6.execute-api.eu-west-2.amazonaws.com/v1/`**

Run these `curl` commands in your terminal using any fresh `userId` (for example `reviewer-1`) to test the `1 -> 2` milestone and idempotency flow live:

```bash
# 1st donation -> 201 Created (totalDonations: 1, thankYouSent: false)
curl -i -X POST https://53eq7uq3l6.execute-api.eu-west-2.amazonaws.com/v1/donations \
  -H 'Content-Type: application/json' \
  -d '{"userId":"reviewer-1","amount":20}'

# 2nd donation -> 201 Created (totalDonations: 2, thankYouSent: true -> SNS published)
curl -i -X POST https://53eq7uq3l6.execute-api.eu-west-2.amazonaws.com/v1/donations \
  -H 'Content-Type: application/json' \
  -d '{"userId":"reviewer-1","amount":35}'

# 3rd donation -> 201 Created (totalDonations: 3, thankYouSent: false -> sent once only)
curl -i -X POST https://53eq7uq3l6.execute-api.eu-west-2.amazonaws.com/v1/donations \
  -H 'Content-Type: application/json' \
  -d '{"userId":"reviewer-1","amount":15}'

# Idempotent retry -> first saves with 201 (totalDonations: 4); identical retry returns 200 (duplicate: true, count stays 4)
curl -i -X POST https://53eq7uq3l6.execute-api.eu-west-2.amazonaws.com/v1/donations \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: reviewer-retry-1' \
  -d '{"userId":"reviewer-1","amount":10}'

curl -i -X POST https://53eq7uq3l6.execute-api.eu-west-2.amazonaws.com/v1/donations \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: reviewer-retry-1' \
  -d '{"userId":"reviewer-1","amount":10}'

# View recorded donations -> 200 OK (4 donations)
curl -i https://53eq7uq3l6.execute-api.eu-west-2.amazonaws.com/v1/users/reviewer-1/donations
```

---

## Scaling & Observability

### Already in place
- **Auto-scaling defaults:** AWS Lambda and on-demand DynamoDB scale automatically with traffic, and API Gateway rate-limits requests to protect against sudden spikes.
- **Structured JSON logging:** Logs are written as JSON (using `@aws-lambda-powertools/logger`) with a `correlationId`, `userId`, and `donationId` so individual requests are easy to search in CloudWatch. *(Run `npm run demo` to see the JSON log output locally.)*
- **Error alerting:** A CloudWatch alarm flags unhandled errors on `record-donation`.

### How I would evolve it for high traffic
- **Async notification retries:** Put an SQS queue (with a Dead-Letter Queue) in front of SNS so failed notifications retry automatically without slowing down the API.
- **Production hardening:** Turn on automatic DynamoDB backups, protect the table from accidental deletion, and add authentication and payment webhook checks.

---

## Possible Next Steps

- **Gamified milestones:** Support an escalating milestone list (e.g. `2, 5, 10, 25`) with tailored thank-you messages — the `MILESTONE#<n>` sort-key schema already supports this without database changes.
- **CI/CD:** Add a GitHub Actions workflow running `npm run build`, `npm test`, and `cdk diff` on pull requests.
