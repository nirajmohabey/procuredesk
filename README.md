# ProcureDesk

A purchasing demo where you can submit a request, approve it against a department budget, and follow the purchase order through receipt.

[Open ProcureDesk](https://procuredesk-xi.vercel.app) · [Hosting and database setup](docs/NATIVE_VERCEL.md) · [Operator guide](docs/OPERATOR_HANDOFF.md)

## Purchase recovery drill

Two $70 requests compete for a $100 budget. The worker stops after the simulated supplier accepts the winning order. The drill backs up that interrupted state, restores it to a fresh database, and redelivers the queue message and signed receipt to both databases. It fails if either ledger records more than one purchase or spends anything other than $70. [Recorded run](https://procuredesk-xi.vercel.app/recovery) · [Proposed AWS architecture and Terraform checks](docs/aws-architecture.md)

With Docker Compose, run the following commands from the repository root. The drill uses a disposable PostgreSQL 17 instance. It needs no cloud account, credentials or payment card.

```sh
docker compose up --build --abort-on-container-exit --exit-code-from drill
docker compose down --volumes
```

Alternatively, install the Node dependencies and PostgreSQL 17 client tools, set `RECOVERY_ADMIN_URL` to the **postgres** maintenance database of a local test instance with permission to create databases, and run `node scripts/recovery-drill.mjs`. The drill creates and removes two uniquely named databases. Its JSON output includes the measured restore time and the checked ledger balances. The local queue transport passes the relay’s SQS message directly to the consumer. The hosted purchasing app continues to run on Vercel and Neon.

To test a **worker rollback**, use a full Git clone with Docker and Python 3. Run `python3 scripts/docker-rollback/run.py --output rollback-evidence.json`. The script builds images from the current checkout’s commit and the previous release commit, stops the candidate after supplier acceptance and starts the previous worker on the same database. Its JSON records both local Docker image IDs, the synthetic purchase order, the worker logs and the time until reconciliation.

Select **Open demo workspace** to create private sample data for four fictional roles. You can switch roles to see both sides of an approval. A signed, HttpOnly cookie gives that browser access for 30 days. Clearing the cookie or using another browser requires starting a separate workspace. Viewing the page alone creates no records.

## Run locally

Requires Node.js 24 or newer, npm, Git, and a dedicated PostgreSQL database. Configure `DATABASE_URL`, optional migration connection `DATABASE_URL_UNPOOLED`, and `SESSION_SECRET` in an ignored `.env.local`. Keep their values out of source. See [native setup](docs/NATIVE_VERCEL.md) for the environment contract.

```sh
npm ci --no-audit --no-fund
node scripts/migrate-postgres.mjs
npm run dev
```

Open the loopback URL printed by Next.js. There is no external sign-in step. The first workspace request seeds fictional organizations and purchasing records after the schema migration has been applied. Stop the server with Ctrl+C.

```sh
npm run typecheck
npm run build
npm start
```

The database migration is an explicit maintainer operation before promotion. Request handlers do not create or alter tables. `scripts/migrate-postgres.mjs` applies versioned `postgres/*.sql`, records their hashes, and refuses changed applied migrations. The legacy `db:migrate` command targets the old local D1 store; use the PostgreSQL script for this native deployment.

## Try the workflow

1. Select Maya, create an equipment request, save it, and submit. Submission freezes the commercial details.
2. Select Alex, open the request, inspect the department's available funds, and approve. The amount becomes reserved and one purchase order is created.
3. Open Purchase orders. **Dispatch next order** handles one eligible queued job, oldest first. An older seeded order may be processed first; inspect the matching purchase-order number and queue state.
4. Simulate the intended order's receipt. Reserved funds become spent; available funds remain unchanged by fulfillment. Inspect its timeline and budget ledger.
5. Run Reliability lab as Alex or Niraj. Jordan is read-only finance; only the Niraj administrator persona can reset the selected demonstration organization.

The approval queue and pending amount include every submitted request visible to the selected persona, including older seed requests. The overview previews four rows. Retrying a reset with its original key in the newly seeded workspace preserves later changes.

**Queue for dispatch** requeues a stopped job but does not send it. After the queue action, use **Dispatch next order** separately. An active lease must expire before requeue. See the [operator handoff](docs/OPERATOR_HANDOFF.md) for recovery and escalation.

## Accounting and authorization

- Currency is integer USD cents. Available = limit - reserved - spent.
- Approval commits a budget reservation, purchase order, audit event, and outbox intent together.
- PostgreSQL budget-row locking and constraints protect competing approvals; these require native PostgreSQL verification, not an inference from old SQLite results.
- A valid signed receipt moves funds from reserved to spent once. Duplicate receipts and late dispatch acknowledgements must preserve terminal state.
- Only the requester edits or submits a draft. Submitted values are immutable. No persona can approve or reject its own request.
- The server verifies the browser session and organization/persona permissions. Client roles and balances do not grant authority.
- Idempotency keys bind an operation to its validated inputs; changed input under the same scoped key conflicts.

## Current architecture

```mermaid
flowchart LR
    Browser[React purchasing workspace] --> Session[First-party browser session]
    Session --> API[Next.js Node route handlers]
    API --> Service[Scoped domain services]
    Service --> DB[(Neon PostgreSQL)]
    DB --> Outbox[Leased dispatch intent]
    Outbox --> Vendor[Durable vendor simulator]
    Vendor --> Receipt[Signed receipt service]
    Receipt --> DB
```

The native `pg` adapter executes each domain batch on one PostgreSQL connection from BEGIN through COMMIT or ROLLBACK. PostgreSQL migrations define its tables, accounting triggers, row locks, and constraints. Zod validates input. The purchasing interface, operation keys, leased outbox, and simulator boundaries are retained from the earlier product.

## Verification and historical evidence

Native build, session isolation, PostgreSQL concurrency/recovery, hosted browser workflow, and production-alias checks must have their own dated results and commit references. Their current publication status is tracked in [NATIVE_VERCEL.md](docs/NATIVE_VERCEL.md). A configured test or deployment is not an executed result.

The original [verification report](docs/VERIFICATION.md) and [purchasing pilot](docs/PURCHASING_PILOT.md) are **historical Sites/D1 release evidence**. The recorded 16-test SQLite suite, its 25 independent-connection race fixtures, five hosted lab checks, and simulated pilot observations are not relabeled as native PostgreSQL or new Vercel results. The pilot was an internal AI-assisted exercise with fictional personas; no independent customer participation, paid client work, or business savings are claimed.

The retained `npm test` SQLite suite supplies compatibility evidence. The separate PostgreSQL suite is `tests/postgres.integration.test.mjs`; its execution and database environment must be recorded separately. Passing SQLite checks cannot establish PostgreSQL locking behavior or hosted performance.

## Scope

This is a portfolio sandbox with persistent records and a simulated supplier. No real purchase, payment, supplier message, or automatic fulfillment occurs. Both sides of the durable simulator use the application database. Dispatch is operator-triggered, not an autonomous worker daemon.

The hosted sandbox supports one item per request, USD, seeded November 2026 monthly budgets and whole-order receipts. Refunds, approved-order cancellation, tax calculation, multi-stage approvals, attachments, real company membership provisioning, and external supplier integration are outside this release. The recovery report measures one small local PostgreSQL fixture. Production database recovery times, availability, throughput and compliance remain unverified.

## Source map

| Location | Responsibility |
| --- | --- |
| `app/` | Purchasing UI and native Next.js HTTP routes |
| `src/server/http.ts`, `src/server/session.ts` | Browser owner session and HTTP boundary |
| `src/server/service.ts`, `src/server/postgres.ts` | Domain operations and native PostgreSQL adapter |
| `postgres/`, `scripts/migrate-postgres.mjs` | Explicit, versioned PostgreSQL migrations |
| `tests/postgres*.mjs`, `tests/session.test.mjs` | Native database and browser-session acceptance checks |
| `docs/` | Current operating handoff and separately labeled historical evidence |
| `vite.config.ts`, `worker/`, `drizzle/`, `.openai/` | Retained legacy Sites/D1 implementation assets |

The optional `dev:sites`, `build:sites`, and `start:sites` scripts retain legacy tooling for reference. The current source's HTTP/session boundary is native Node/PostgreSQL; those script names alone do not establish a working dual-runtime release. The old Sites deployment remains a separate historical application.
