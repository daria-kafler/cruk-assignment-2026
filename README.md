# CRUK Donation Service

A serverless TypeScript service on AWS that records GBP donations, tracks each supporter's donation count, and publishes a one-time thank-you notification via **Amazon SNS** when a supporter reaches **2 donations**.

## Architecture

```mermaid
flowchart LR
    Client["Any Client"] -->|"HTTPS JSON"| APIGW["API Gateway (REST API)"]
    APIGW -->|"POST /donations"| RecordFn["Lambda: record-donation (Node 26)"]
    APIGW -->|"GET /users/{userId}/donations"| ListFn["Lambda: get-user-donations (Node 26)"]
    RecordFn -->|"PutItem + Consistent Query"| DDB[("DynamoDB: DonationsTable")]
    ListFn -->|"Consistent Query"| DDB
    RecordFn -->|"Publish once on 1 -> 2"| SNS["SNS: ThankYouNotificationsTopic"]
    RecordFn -.->|"JSON Logs & X-Ray"| CW["CloudWatch & X-Ray"]
    ListFn -.->|"JSON Logs & X-Ray"| CW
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

All amounts are in **GBP** — Cancer Research UK is a UK charity, so fixing input currency to GBP keeps validation simple while returning `"currency": "GBP"` in responses so payloads remain self-describing for any client. Endpoints are unauthenticated as requested in the assignment brief.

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

---

## Deploying to AWS

This repository is deployment-ready via AWS CDK v2 (not currently deployed; everything can be verified locally using `npm test`, `npm run demo`, and `npx cdk synth`).

**Prerequisites:** [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html) configured (`aws configure`). Docker is not required — Lambdas bundle locally with `esbuild`.

```bash
# One-time setup per AWS account/region
npx cdk bootstrap

# Deploy (pass notificationEmail to receive real thank-you emails via SNS)
npx cdk deploy -c notificationEmail=you@example.com
```

After deploying:
1. Confirm the SNS subscription email sent to `you@example.com`.
2. Copy the `ApiUrl` from the stack outputs and test it with `curl`:
   ```bash
   curl -i -X POST <ApiUrl>donations -H 'Content-Type: application/json' -d '{"userId":"user-1","amount":20}'
   curl -i -X POST <ApiUrl>donations -H 'Content-Type: application/json' -d '{"userId":"user-1","amount":35}'
   curl -i <ApiUrl>users/user-1/donations
   ```

To remove all deployed resources cleanly:
```bash
npx cdk destroy
```

---

## Design & Trade-offs

- **On-demand DynamoDB (`PAY_PER_REQUEST`):** Lambda containers are stateless and scale horizontally, so an in-memory map would lose data on cold starts and diverge across concurrent instances. DynamoDB provides serverless persistence with zero idle cost.
- **Single-table keys & race-safe milestone claim:** Donations (`SortKey = DONATION#<id>`) and milestone claims (`SortKey = MILESTONE#2`) share one table partitioned by `USER#<userId>`. Claiming `MILESTONE#2` uses an atomic conditional write (`attribute_not_exists`), preventing duplicate thank-you notifications even when two requests arrive simultaneously.
- **Idempotency & persist-first resilience:** Optional `donationId` / `Idempotency-Key` prevents retries from double-counting donations. Donations are saved before SNS is called; if SNS fails, the error is logged with full context and the API still returns `201` (`thankYouSent: false`) rather than dropping a recorded donation.
- **Least-privilege IAM:** `record-donation` has DynamoDB read/write and `sns:Publish`; `get-user-donations` only has read-only DynamoDB access.
- **Tooling modernisation:** Upgraded the starter repo from deprecated CDK v1 (`@aws-cdk/core`) to CDK v2 (`aws-cdk-lib`), targeted Lambda's Node.js 26 LTS (`nodejs26.x`, ARM64) runtime, and moved to Vitest + `tsx` for TypeScript 7 compatibility. Core business logic and handlers were developed test-first (TDD).

---

## Scaling & Observability in Production

### Scaling to thousands of users
- **Async notification outbox:** For high-volume campaigns (e.g. Stand Up To Cancer telethons), replace synchronous SNS calls inside `record-donation` with **DynamoDB Streams → EventBridge Pipes / SQS (+ Dead-Letter Queue) → Notification Lambda**. This lowers API latency and adds automatic retries with a DLQ for failed deliveries.
- **O(1) donation counts:** Today `findByUserId` runs a strongly consistent query on `USER#<id>`. For high-frequency donors with thousands of donations, maintain a materialised `SUMMARY` counter atomically via `TransactWriteItems` alongside each donation write.
- **Burst & abuse protection:** Pair API Gateway throttling/usage plans with **AWS WAF**, use **Lambda Provisioned Concurrency** ahead of scheduled TV spikes, and set reserved concurrency per function.
- **Data durability & security:** Switch DynamoDB to `RemovalPolicy.RETAIN` + Point-in-Time Recovery (PITR), add Cognito/JWT or IAM authentication, and validate upstream payment provider webhooks (e.g. Stripe signatures).

### Logging, monitoring & debugging at scale
- **Structured JSON logging:** `@aws-lambda-powertools/logger` emits JSON logs with `correlationId`, `userId`, and `donationId`. Propagating `correlationId` into SNS message attributes enables end-to-end tracing across downstream consumers.
- **Distributed tracing:** AWS X-Ray active tracing is enabled on API Gateway and both Lambdas to isolate cold starts, DynamoDB latency, and SNS latency.
- **Metrics & alarms:** Combine AWS golden signals (p95/p99 latency, 4xx/5xx rates, throttles) with CloudWatch Embedded Metric Format (EMF) business metrics (`DonationsRecorded`, `ThankYouSent`, `ThankYouPublishFailures`), and alert on SLO impact (e.g. elevated 5xx rate, Lambda errors, or DLQ depth > 0).
- **CloudWatch Logs Insights:** Structured logs allow instant incident queries:
  ```sql
  fields @timestamp, level, correlationId, userId, message, error
  | filter level = "ERROR"
  | sort @timestamp desc
  | limit 50
  ```

---

## Possible Next Steps

- **Escalating gamified milestones:** Support a configurable milestone list (e.g. `2, 5, 10, 25`) with tailored messages — the `MILESTONE#<n>` sort-key schema already supports this without database changes.
- **Notification retries & DLQ:** Decouple SNS publishing behind SQS + a Dead-Letter Queue.
- **CI/CD:** GitHub Actions pipeline running `npm run build`, `npm test`, and `cdk diff` on PRs, with OIDC-based `cdk deploy` across environments.
