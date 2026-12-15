# PLAN.md: Build order (TypeScript, Next.js, Supabase, PostgreSQL)

Read README.md and EDGE_CASES.md first. Do not start a phase until the previous checkpoint passes.

Stack: Node 20, TypeScript strict, Next.js 15 (App Router), hosted Supabase Postgres (direct `DATABASE_URL`, no Docker), supabase-js, pg, Zod, libphonenumber-js, Vitest, tsx.

Fixed values (in src/lib/config.ts): MAX_CONCURRENT=5, RESERVE_MINUTES=3, MAX_ATTEMPTS=3, BACKOFF_MINUTES=[5,15], CALL_TIMEOUT_MINUTES=10, MAX_UPLOAD_ROWS=10000, IDEMPOTENCY_TTL_HOURS=24, DEFAULT_COUNTRY_CODE='+91', DIALLER_SEED=42, CALLING_WINDOW 09:00 to 21:00 Asia/Kolkata.

**Golden rules**
1. TypeScript never reads a balance, slot count, or lead status and then writes it. Each money or concurrency change is one PL/pgSQL function call, or one conditional UPDATE, checked by its result.
2. Race tests run against real Postgres through `pg` with separate connections. No mocks.
3. No sleeps or retries inside race tests to make them pass. A flaky test is a bug in the code.
4. Every ID in EDGE_CASES.md needs a test whose name starts with that ID in lowercase (for example `bal-06 ...`).
5. Business logic lives in `src/lib/` and the SQL functions. Route handlers in `src/app/api/` only parse, call, and respond.

## Phase 1: Scaffold (30 min)
- `pnpm create next-app` (TypeScript, App Router, no Tailwind needed). Add dependencies: @supabase/supabase-js, pg, zod, libphonenumber-js. Dev: vitest, tsx, @types/pg, dotenv.
- `tsconfig.json` with `"strict": true`. Add `vitest.config.ts`.
- Create a Supabase project. Copy the Postgres connection string and the API keys into `.env.example` and `.env`. No Docker and no local Supabase stack.
- Create folder layout from README section 7. Empty files are fine.
- `src/lib/config.ts` (constants above) and `src/lib/env.ts` (Zod parse of env vars, throws on missing).
- `src/lib/clock.ts`: `Clock` interface, `SystemClock`, `FixedClock`.
- `src/app/api/health/route.ts`.
- **Checkpoint:** `.env` connects to Supabase Postgres, `pnpm dev` serves `/api/health` with 200, `pnpm test` runs with 0 tests and exits 0.

## Phase 2: Schema (30 min)
- `supabase/migrations/0001_schema.sql`:
  - Tables: workspaces, campaigns, leads, calls, dnc_numbers, idempotency_keys.
  - CHECK: `balance_minutes >= 0` (BAL-07), `active_calls >= 0`. `take_call_slot` enforces the current cap; do not constrain `active_calls <= max_concurrent` because a lowered cap must allow existing calls to drain (CAP-03).
  - Unique: dnc (workspace_id, phone_e164); leads (campaign_id, phone_e164) (UPLOAD-07); idempotency (workspace_id, key).
  - Partial index on leads (status, next_attempt_at) where status in ('queued','retry_scheduled').
  - Row level security enabled on every table, with no policies for anon. The app uses the service role on the server only.
- Run `supabase/migrations/0001_schema.sql` in the Supabase SQL Editor.
- **Checkpoint:** migration runs without error; inserting a negative balance raises an error (BAL-07).

## Phase 3: Hours and retries as pure logic (30 min)
- `src/lib/hours.ts`: `isCallable(utc: Date)`, `nextCallableAt(utc: Date)`, both using Asia/Kolkata (HOURS-01 to HOURS-04, HOURS-08).
- `src/lib/retries.ts`: `nextAttempt(attempts, outcome, now)` returns null for terminal outcomes or attempt 3; otherwise now plus backoff, moved through `nextCallableAt` (HOURS-06, RETRY-04, RETRY-06).
- Also write the SQL twin `hours_is_callable(timestamptz)` in migration 0002 and a test that the TypeScript and SQL versions agree at the boundaries.
- **Checkpoint:** all HOURS unit tests and RETRY-04, RETRY-06 pass. No database needed for TypeScript tests.

## Phase 4: Money and concurrency functions (90 min, the core)
`supabase/migrations/0002_functions.sql`, each function language plpgsql, security definer:
1. `reserve_minutes(ws uuid, minutes int) returns boolean`: conditional UPDATE, return `found` (BAL-01, BAL-06).
2. `take_call_slot(ws uuid) returns boolean`: conditional UPDATE on `active_calls < max_concurrent` (CAP-01).
3. `claim_next_lead(ws uuid, p_now timestamptz) returns table(...)`: one transaction:
   a. Select one lead FOR UPDATE SKIP LOCKED from running campaigns in the workspace, status queued or retry_scheduled, next_attempt_at <= p_now (DIAL-01, DIAL-02).
   b. If not hours_is_callable(p_now): set next_attempt_at to next callable time, return 'outside_hours' (HOURS-05, HOURS-07).
   c. If the phone is on DNC: set dnc_blocked, return 'dnc' (DNC-01).
   d. If not take_call_slot: return 'cap_full' (CAP-01).
   e. If not reserve_minutes: set campaign status paused with reason insufficient_balance, return 'no_balance' (BAL-02).
   f. Insert calls row with status dialling and reserved_minutes 3, set lead to dialling, return 'claimed' with call id and phone. The commit happens before the dialler is called (CB-06).
   Any RAISE or failed branch after a reservation rolls back the whole function, so slot and minutes never leak (CAP-02).
4. `settle_call(call uuid, seconds int) returns boolean`: conditional on status in ('dialling','in_progress'). If matched: billed = ceil(seconds/60) capped at reserved, refund reserved minus billed, decrement active_calls, set lead status from outcome (CB-01, CAP-04, BAL-03, BAL-08).
5. `release_failed_dial(call uuid) returns boolean`: refund full reservation, free slot, lead back to queued (CB-05, CAP-05).
6. `sweep_stuck_calls(p_now timestamptz) returns int`: calls in dialling older than CALL_TIMEOUT_MINUTES become timed_out, full refund, slot freed (OPS-02, CB-04).
7. `begin_idempotent(ws uuid, key text, req_hash text) returns table(state text, status int, body jsonb)`: INSERT ... ON CONFLICT DO NOTHING; report 'new', 'replay', 'mismatch', or 'in_progress' (IDEM-01 to IDEM-05).
- **Checkpoint:** a SQL-level script exercises each branch once with fixed times, and each function's return value matches the table above.
- Apply `0003_dnc_call_outcome.sql` after `0002_functions.sql` so the calls table accepts every supported callback outcome.

## Phase 5: Auth, workspace, admin (30 min)
- `src/lib/auth.ts`: API keys from `crypto.randomBytes(32).toString('base64url')`, stored as SHA-256 hash. Bearer lookup returns 401 when missing or wrong (AUTH checks via API tests).
- `scripts/cli.ts create-workspace` prints the key once.
- `POST /api/admin/workspaces/[id]/topup` checks ADMIN_TOKEN, then `UPDATE ... SET balance_minutes = balance_minutes + $1`. Topup resumes a campaign paused for balance on the next worker tick (BAL-05).
- Every campaign query filters by the caller's workspace id. A foreign id returns 404, not 403 (LIFE-04).
- **Checkpoint:** key works, wrong key 401, stored value is a hash, cross-workspace read returns 404.

## Phase 6: Idempotency wrapper (30 min)
- `src/lib/idempotency.ts`: `withIdempotency(request, workspaceId, handler)`. Reads the `Idempotency-Key` header. Missing returns 400 (UPLOAD-10). Hashes the body. Calls `begin_idempotent`. On 'replay' returns the stored response, on 'mismatch' returns 422 idempotency_key_reused (IDEM-02), on 'in_progress' returns 409 then the client retries, on 'new' runs the handler and stores the response (IDEM-01, IDEM-03, OPS-04).
- **Checkpoint:** IDEM-01, IDEM-02, IDEM-03, IDEM-05 pass.

## Phase 7: Campaigns and lead upload (45 min)
- `POST /api/v1/campaigns` creates a draft campaign. `GET /api/v1/campaigns/[id]` returns counts by status.
- `src/lib/csv.ts`: strip UTF-8 BOM (UPLOAD-05), require `phone` column (UPLOAD-03), ignore extra columns (UPLOAD-04), empty file (UPLOAD-01), header only (UPLOAD-02), row cap (UPLOAD-08).
- `src/lib/phone.ts`: strip spaces and dashes; 10 digits get +91; valid E.164 from any country is accepted with `isForeign` true (PHONE-01 to PHONE-07). Letters, too short, and empty are rejected with line number and reason (PHONE-04 to PHONE-06).
- `src/lib/leads.ts`: normalise, dedupe in memory (PHONE-08, UPLOAD-06), check DNC (DNC-04), insert in batches with `ON CONFLICT DO NOTHING` (UPLOAD-07).
- Upload to a running campaign returns 409 campaign_running (UPLOAD-09).
- **Checkpoint:** `samples/leads.csv` yields the expected summary; PHONE and UPLOAD tests pass.

## Phase 8: DNC (15 min)
- `POST /api/v1/dnc` inserts with ON CONFLICT DO NOTHING (DNC-05). `DELETE /api/v1/dnc/[phone]` returns 404 when absent (DNC-06).
- Existing leads are not rewritten. `claim_next_lead` catches later additions (DNC-01).
- **Checkpoint:** DNC-02, DNC-03, DNC-05, DNC-06 pass.

## Phase 9: Dialling worker and callbacks (90 min)
- `src/lib/dialler/fake.ts`: seeded PRNG (mulberry32, seed 42). Outcomes: answered 60%, busy 15%, no_answer 20%, failed 5%. Answered duration 20 to 400 seconds, capped at maxSeconds 180 (BAL-04).
- `worker/index.ts`: loop over running campaigns. For each, call `claim_next_lead` until it returns anything other than 'claimed'. For 'claimed', call the dialler inside try/catch. On throw call `release_failed_dial` (CB-05). Otherwise the dialler schedules a callback. Sleep 1 second between rounds. Run `sweep_stuck_calls` every 60 seconds (OPS-02).
- `POST /api/internal/dialler/callback`: check shared secret header (CB-03), unknown call id returns 404 (CB-02), call `settle_call`. Lead status and next attempt come from `retries.ts` when outcome is busy or no_answer (RETRY-01, RETRY-02, RETRY-03).
- `POST /api/v1/campaigns/[id]/start` and `/pause`. Start on a running campaign is a no-op (LIFE-01). Pause lets in-flight calls finish (DIAL-03, RETRY-05, LIFE-02).
- **Checkpoint:** `pnpm worker` run against the sample file ends with balance equal to start minus billed minutes, never negative.

## Phase 10: Recovery (30 min)
- Worker restart: leads in dialling are not claimed until the sweeper handles their call (OPS-01).
- Supabase down: route handlers return 503 with code database_unavailable. Worker backs off exponentially (OPS-03).
- **Checkpoint:** OPS-01, OPS-02, OPS-03, CB-04 pass.

## Phase 11: Race tests (60 min)
Each file uses a `pg` Pool with at least 60 max connections against the Supabase database in `TEST_DATABASE_URL`. Keep the direct connection (port 5432), not the transaction pooler, for these tests. Each test has a Vitest timeout.
- `tests/race/no-overspend.test.ts`: 50 parallel `reserve_minutes(ws, 3)` against 5 minutes: exactly 1 true, balance 2. Against 30 minutes: exactly 10 true, balance 0 (BAL-06).
- `tests/race/concurrency-cap.test.ts`: cap 5, 20 leads, 5 workers, dialler holds calls open. A sampler reads active_calls every millisecond; max is 5 (CAP-01). Release all; active_calls returns to 0.
- `tests/race/idempotency-parallel.test.ts`: 10 parallel identical requests with one key create exactly one campaign (IDEM-04).
- `tests/race/no-double-dial.test.ts`: 2 workers call `claim_next_lead` on one lead: exactly one 'claimed' (DIAL-01).
- `tests/race/duplicate-callback.test.ts`: same callback twice in parallel: refunded once, active_calls decremented once (CB-01).
- **Checkpoint:** `for i in $(seq 10); do pnpm test:race || break; done` passes all ten runs.

## Phase 12: Remaining edge tests and coverage check (60 min)
- Write every remaining test in EDGE_CASES.md, named with its ID prefix.
- `scripts/check-edge-cases.ts` reads EDGE_CASES.md, extracts each ID, and searches `tests/` for a test name starting with that ID. It lists any missing IDs and exits 1 if any are missing.
- **Checkpoint:** `pnpm check:edges` exits 0. `pnpm test` passes.

## Phase 13: Demo and rehearsal (30 min)
- `pnpm cli demo --file samples/leads.csv`: prints a live table of lead states and balance every second for 30 seconds.
- Fresh clone plus README commands works with no edits.
- Record a 3-minute backup screen capture.
- Rehearse the 10-minute presentation (README section 9), timed.

## Phase 14: Submission (by Fri 18 Dec, 12:00 PM IST)
- Public GitHub repo `rana-safe-dialler`. README renders on the homepage. Supabase migrations included; the .env files are not.
- Send the repo link to Sricharan Munagala at least two hours before the 2:00 PM interview. Include the backup recording link.

## Common mistakes
- Reading the balance in TypeScript, then calling an update. That is a race. Call one function.
- Using the Supabase client's `.update()` with a read-modify-write pattern for money. Use the RPC.
- Forgetting that the callback can arrive twice. `settle_call` must check the call is still open.
- Checking calling hours only at scheduling time. `claim_next_lead` checks at dial time.
- Calling the dialler before committing the call row. The callback may then find nothing.
- Writing race tests that go through Next.js route handlers only. Call the SQL functions directly so the timing is real.
- Adding sleeps to stabilise a race test. That hides the bug.
