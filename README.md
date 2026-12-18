# Safe Campaign Dialler API

A backend where a customer uploads a lead list and runs a calling campaign. The dialler is a fake, seeded simulator. The focus is correctness under concurrency: calling hours (09:00 to 21:00 IST), do-not-call (DNC) rules, a per-workspace concurrency cap, prepaid minutes that can never be overspent, retries, and idempotent requests.

Built for the RANA AI interview task "Safe campaign dialler API" (Backend / Full-Stack Engineer, Voice AI Platform).

---

## 1. Stack

| Layer | Choice | Reason |
|---|---|---|
| Language | TypeScript, strict mode | Types for the API contract and database rows |
| Web and API | Next.js 15 (App Router route handlers) | API lives in `src/app/api/**/route.ts` |
| Database | PostgreSQL via a hosted Supabase project | The API, worker, and CLI use direct PostgreSQL connections through `pg` and `DATABASE_URL` |
| Money and concurrency | PL/pgSQL functions in migrations, called over `pg` | Row locks and conditional updates run atomically inside PostgreSQL |
| Validation | Zod | Request bodies and CSV rows |
| Phone numbers | libphonenumber-js | E.164 normalisation |
| Tests | Vitest; race tests use `pg` directly | Race tests use separate real connections, capped at 20 |
| Dialling worker | Separate Node process (`worker/index.ts`, run with `tsx`) | Serverless functions cannot run a continuous loop |

**Why the functions live in SQL:** each PL/pgSQL function runs as one transaction, so row locks, conditional updates, and multi-step invariants remain atomic under concurrent requests.

**Rule:** TypeScript never reads a balance, slot count, or lead status and then writes it. It calls one database function, which does the check and the change together.

---

## 2. Requirements and where they are met

| Requirement from the email | Where it is met |
|---|---|
| Customer uploads a lead list | `POST /api/v1/campaigns/[id]/leads` |
| Starts a calling campaign | `POST /api/v1/campaigns/[id]/start` |
| Fake dialler | `src/lib/dialler/fake.ts` (seeded simulator, reports through a callback) |
| Calling hours 09:00 to 21:00 IST | `hours_is_callable()` SQL function, mirrored in `src/lib/hours.ts` |
| Do-not-call list | `dnc_numbers` table, checked at upload and inside `claim_next_lead()` |
| Per-workspace concurrency cap | `workspaces.max_concurrent` and `active_calls`, changed only by `take_call_slot()` |
| Retries and idempotency keys | `src/lib/retries.ts`, `begin_idempotent()` SQL function, `src/lib/idempotency.ts` |
| No overspending of prepaid minutes | `reserve_minutes()` (one conditional UPDATE), settled by `settle_call()` |
| Tests for race conditions | `tests/race/` (real Postgres, parallel connections) |
| Free tools or mocks only | Supabase free tier Postgres, fake dialler |

Out of scope: a web UI (not requested), real telephony, real payments, multi-region deployment.

---

## 3. Quick start

Requirements: Node.js 20+, pnpm (or npm), and a Supabase project (PostgreSQL 15+).

### 1. Clone and install

```bash
git clone https://github.com/RishiPandey9/safe-campaign-dialler-API.git
cd safe-campaign-dialler-API
pnpm install
```

### 2. Configure `.env`

Copy `.env.example` to `.env` (in PowerShell: `Copy-Item .env.example .env`) and fill in:

1. **`DATABASE_URL`**: Open your Supabase project dashboard → **Project Settings → Database → Connection string** (URI format) and paste it here. If the direct host is unreachable over IPv4, use the Supabase **Session pooler** URI.
2. **`TEST_DATABASE_URL`**: Point to a separate disposable database for tests, or set it equal to `DATABASE_URL` and set `ALLOW_TESTS_ON_APP_DB=1` only when running tests (tests create uniquely named fixture workspaces and delete only their own).
3. **`ADMIN_TOKEN`** and **`DIALLER_CALLBACK_SECRET`**: These are self-generated shared secrets (not from Supabase). Generate two different random values:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

### 3. Apply database migrations

```bash
pnpm db:migrate
```

### 4. Run the app, worker, and live demo

Create a workspace first (prints the API key once):

```bash
pnpm cli create-workspace --name "Demo Co" --minutes 60 --max-concurrent 3
```

Open three terminals:

```bash
# Terminal 1: Next.js API (http://localhost:3000)
pnpm dev

# Terminal 2: Dialling worker (set BACKOFF_SCALE=0.05 for a faster demo)
pnpm worker

# Terminal 3: Live demo
pnpm cli demo --file samples/leads.csv --api-key <API_KEY> --seconds 60
```

> **PowerShell note:** Use `pnpm.cmd` instead of `pnpm` if PowerShell script execution is restricted.

### 5. Run demos and tests

```bash
pnpm demo:race                       # safe side-by-side race demo (unsafe read-then-write vs atomic UPDATE)
pnpm test                            # unit and API tests (Vitest)
pnpm test:race                       # race-condition tests against real Postgres
REQUIRE_DB_TESTS=1 pnpm test:all     # full suite + edge-case report
pnpm check:edges                     # verifies all 93 edge cases in EDGE_CASES.md passed
```

In PowerShell, enable required DB tests with `$env:REQUIRE_DB_TESTS='1'; pnpm.cmd test:all` (and `$env:ALLOW_TESTS_ON_APP_DB='1'` if using the same DB).

### Hosted Supabase tips

- If the direct database host is unreachable over IPv4, use the Supabase pooler connection string.
- Keep the race-test pool at or below your project's connection limit. This repository caps it at 20 connections.

---

## Try it by hand (upload your own CSV)

The demo command is only a helper. Everything it does is a normal API call, so you can upload your own file.

CSV format: a header row with `phone,name`. Ten-digit Indian numbers get +91 added. Valid international numbers (with +) are accepted and flagged. See `samples/leads.csv` for an example.

Run the API (`pnpm dev`) and the worker (`pnpm worker`) in two terminals first.

```bash
# 1. Create a workspace and copy the API key it prints (shown once)
pnpm cli create-workspace --name "Test Co" --minutes 60

# 2. Create a campaign
curl -X POST http://localhost:3000/api/v1/campaigns \
  -H "Authorization: Bearer <API_KEY>" \
  -H "Idempotency-Key: create-1" \
  -H "Content-Type: application/json" \
  -d '{"name":"My campaign"}'

# 3. Upload your own CSV
curl -X POST http://localhost:3000/api/v1/campaigns/<CAMPAIGN_ID>/leads \
  -H "Authorization: Bearer <API_KEY>" \
  -H "Idempotency-Key: upload-1" \
  -F "file=@my-leads.csv"

# 4. Start the campaign
curl -X POST http://localhost:3000/api/v1/campaigns/<CAMPAIGN_ID>/start \
  -H "Authorization: Bearer <API_KEY>" \
  -H "Idempotency-Key: start-1"

# 5. Check progress
curl http://localhost:3000/api/v1/campaigns/<CAMPAIGN_ID> \
  -H "Authorization: Bearer <API_KEY>"
```

Notes:
- Upload also accepts a raw CSV body with `Content-Type: text/csv`.
- Sending the same `Idempotency-Key` with the same body returns the stored response. The same key with a different body returns 422.
- On Windows PowerShell, use `curl.exe` and put each command on a single line.

---

## 4. API

Workspace API routes need `Authorization: Bearer <workspace_api_key>`. Keys are stored as SHA-256 hashes. The internal callback uses `x-dialler-secret`, and admin top-ups use `x-admin-token`.

Campaign create, lead upload, and campaign start require an `Idempotency-Key`. Pause, DNC add/delete, and admin top-up accept the header optionally. The same key and body replays the stored response; reusing a key with a different body returns 422. Completed keys expire after 24 hours, while an `in_progress` key older than 60 seconds can be retried.

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/v1/campaigns` | Create a campaign |
| POST | `/api/v1/campaigns/[id]/leads` | Upload CSV (`phone`, `name`) |
| POST | `/api/v1/campaigns/[id]/start` | Start dialling |
| POST | `/api/v1/campaigns/[id]/pause` | Stop new dials; in-flight calls finish |
| GET | `/api/v1/campaigns/[id]` | Status and lead counts |
| GET | `/api/v1/dnc` | List the workspace's DNC numbers |
| POST | `/api/v1/dnc` | Add numbers to the workspace DNC list |
| DELETE | `/api/v1/dnc/[phone]` | Remove a number from DNC |
| POST | `/api/internal/dialler/callback` | Dialler reports a result (shared secret) |
| POST | `/api/admin/workspaces/[id]/topup` | Add prepaid minutes (admin token) |
| GET | `/api/health` | Liveness |

Upload response example:

```json
{
  "campaignId": "7c1e...",
  "accepted": 48,
  "duplicatesRemoved": 3,
  "alreadyInCampaign": 1,
  "dncBlocked": 2,
  "foreignNumbers": 1,
  "rejected": [{ "line": 14, "phone": "12345", "reason": "invalid_number" }]
}
```

Error responses use one shape: `{ "error": { "code": "campaign_running", "message": "..." } }`.

---

## 5. Design decisions

**Calling hours.** Timezone is always `Asia/Kolkata`. SQL converts the supplied timestamp with `at time zone 'Asia/Kolkata'`; TypeScript uses the same fixed UTC+05:30 rule for retry scheduling. The worker passes its current time to `claim_next_lead()` and checks calling hours before claiming. `CLOCK_OFFSET_MINUTES` shifts the worker's claim time for demonstrations.

**Do-not-call.** Checked at upload (lead set to `dnc_blocked`) and inside `claim_next_lead()`, so a number added mid-campaign is still caught. The DNC check and the claim share one transaction.

**Foreign numbers.** Valid E.164 numbers from any country are accepted and flagged `is_foreign = true`. They are dialled only during IST hours. The brief sets hours in IST and says nothing about country limits, so rejecting them would be an assumption.

**Concurrency cap.** `take_call_slot()` runs `UPDATE workspaces SET active_calls = active_calls + 1 WHERE id = $1 AND active_calls < max_concurrent` and returns whether a row changed. Zero rows means the cap is full. The slot is released by `settle_call()` or by the sweeper.

**Prepaid minutes (the core race).** `reserve_minutes()` runs a conditional `UPDATE` using the reserve amount in `app_settings`. PostgreSQL row locks serialise parallel attempts, so 50 parallel attempts against 5 minutes produce exactly one reservation. The fake dialler caps each call at the reserved duration, so billing never exceeds the reservation. Settlement rounds up to the whole minute and refunds the difference in the same transaction.

**Claiming a lead.** `claim_next_lead()` selects one eligible lead with `FOR UPDATE SKIP LOCKED`. In the same transaction it checks hours and DNC, takes a slot, reserves minutes, and inserts the call row with status `dialling`. Any failed check rolls the whole thing back. Two workers never claim the same lead.

**Balance runs out mid-campaign.** The campaign pauses with reason `insufficient_balance`. A top-up resumes it. Pause was chosen over fail because a failed campaign cannot resume, which would force the customer to rebuild it.

**Pausing.** In-flight calls finish, no new dials start, and the campaign resumes from the same lead when restarted. Stopping a live call mid-sentence would harm the end user.

**Callbacks.** The dialler may send duplicates. `settle_call()` only acts while the call is `dialling` or `in_progress`, so a second callback changes nothing. Callback delivery retries up to five times after the initial attempt; if delivery still fails, the call stays open for `sweep_stuck_calls()`, which uses the timeout in `app_settings` and refunds it in full.

**Dialling order.** The call row is committed before the dialler is contacted, so a callback always finds it. If the dialler throws, `release_failed_dial()` refunds the reservation, frees the slot, and returns the lead to `queued`.

**Retries.** Three attempts total, with backoff of 5 minutes then 15 minutes multiplied by `BACKOFF_SCALE` (default `1`). For a fast demo, set `BACKOFF_SCALE=0.05`. Busy and no-answer retry. Answered, invalid number, DNC, and failed are terminal. A retry that lands outside hours moves to 09:00 IST.

**Idempotency.** `begin_idempotent(ws, key, hash)` inserts a row with `in_progress` using `INSERT ... ON CONFLICT DO NOTHING`. A concurrent duplicate sees `in_progress`, which the API maps to 409. A stale in-progress key older than 60 seconds can be claimed again. The stored request hash catches a key reused with a different body.

---

## 6. Edge cases

The full catalogue is in **EDGE_CASES.md**: 93 cases across 13 groups. Each row gives the expected behaviour, the file that handles it, and the test that proves it. `pnpm check:edges` reads the Vitest JSON report and counts an ID only when a matching test passed.

Demonstrate these live:

- **BAL-06:** 50 parallel reservations, exactly one succeeds.
- **CAP-01:** 20 leads, 5 workers, active calls never exceed 5.
- **DIAL-01:** two workers claim one lead, exactly one dial.
- **CB-01:** duplicate callback, refunded once.
- **IDEM-04:** parallel duplicate requests, exactly one object created.
- **HOURS-04:** a dial at 21:00 IST is not placed.

---

## 7. File guide

| Path | Purpose | Why it exists |
|---|---|---|
| `README.md` | This document | Reviewer's first read |
| `EDGE_CASES.md` | Catalogue of every edge case with its test | Covers the brief's edge-case criterion |
| `PLAN.md` | Build order with checkpoints | Work order for the implementer |
| `package.json` | Scripts and dependencies | `pnpm db:migrate`, `pnpm test:all`, `pnpm test:race`, `pnpm worker`, `pnpm check:edges` |
| `tsconfig.json` | Strict TypeScript settings | Catches type errors in the API contract |
| `vitest.config.ts` | Test runner config; race tests run serially per file | Predictable parallel tests |
| `supabase/migrations/0001_schema.sql` | Tables, CHECK constraints, unique keys, indexes | Schema with database-level guards. Run in Supabase SQL Editor |
| `supabase/migrations/0002_functions.sql` | `reserve_minutes`, `take_call_slot`, `claim_next_lead`, `settle_call`, `release_failed_dial`, `sweep_stuck_calls`, `begin_idempotent`, `hours_is_callable` | All money and concurrency logic, atomic in Postgres. Run in Supabase SQL Editor |
| `supabase/migrations/0003_dnc_call_outcome.sql` | Allows the `dnc` callback outcome on settled calls | Applied by `pnpm db:migrate` |
| `supabase/migrations/0004_lock_down_functions.sql` | Restricts privileged SQL function execution | Prevents anonymous/authenticated callers from changing balances |
| `supabase/migrations/0005_reschedule_outside_hours.sql` | Set-based reschedule for due leads outside calling hours | Keeps worker claims moving efficiently |
| `supabase/migrations/0006_app_settings.sql` | Shared database settings for reservation, timeout, and idempotency expiry | Single source for SQL and TypeScript |
| `src/app/api/**/route.ts` | Route handlers per endpoint | Thin HTTP layer: parse, call a service, return |
| `src/lib/env.ts` | Typed environment variables (Zod) | Fails fast on missing config |
| `src/lib/config.ts` | Shared runtime config and `app_settings` reader | Avoids duplicated reservation and timeout values |
| `src/lib/db.ts` | `pg` pool and query helpers | One place for direct PostgreSQL connections |
| `src/lib/auth.ts` | API key hashing and workspace lookup | Tenancy enforced on every request |
| `src/lib/idempotency.ts` | Wraps `begin_idempotent` and stores responses | Safe retries for clients |
| `src/lib/hours.ts` | IST calling-hours rules for scheduling | TypeScript side of the hours rule |
| `src/lib/phone.ts` | E.164 normalisation and foreign flag | Input cleaning in one place |
| `src/lib/csv.ts` | CSV parsing with BOM and column checks | Upload validation |
| `src/lib/leads.ts` | Upload pipeline: parse, normalise, dedupe, insert | Business logic, no HTTP |
| `src/lib/retries.ts` | Retry decision and backoff | Decides when a lead is tried again |
| `src/lib/dialler/fake.ts` | Seeded fake dialler | Deterministic demo and tests |
| `src/lib/errors.ts` | Error codes and HTTP mapping | One error shape everywhere |
| `worker/index.ts` | Dialling loop; calls `claim_next_lead`, then the dialler | Runs continuously outside Next.js |
| `scripts/cli.ts` | Create workspace, top up, demo | Presenter's tool |
| `scripts/migrate.ts` | Applies SQL migrations to configured databases | Run with `pnpm db:migrate` |
| `scripts/check-edge-cases.ts` | Checks passing Vitest JSON report coverage for every EDGE_CASES ID | Coverage proof |
| `scripts/demo-naive-race.ts` | Safe live demo: shows an unsafe read-then-write reservation overspending next to the real conditional UPDATE | Live race contrast without touching production logic |
| `samples/leads.csv` | Sample with a DNC hit, bad number, duplicate, foreign number | Used in demo and tests |
| `tests/unit/` | Pure logic (hours, phone, csv, retries, billing rounding) | Fast feedback, no database |
| `tests/api/` | Route handler and database flow tests | Endpoints behave as documented |
| `tests/race/` | Parallel tests against real Postgres | Proves the concurrency guarantees |

---

## 8. Known limitations

- The fake dialler runs in-process. Real telephony needs signed webhooks and carrier reconciliation.
- The worker is a polling loop. Production would use `pg_cron` or a job queue.
- Stuck calls are refunded in full. Real systems reconcile against carrier records.
- No API rate limiting yet.
- Single database, no read replicas.
