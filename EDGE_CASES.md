# EDGE_CASES.md: Catalogue of edge cases (TypeScript stack)

Every ID here needs a test whose name starts with that ID in lowercase, for example `bal-06 ...`. `pnpm check:edges` confirms this. Columns: ID, case, expected behaviour, handled in, proved by.

## Calling hours (HOURS)

| ID | Case | Expected behaviour | Handled in | Proved by |
|---|---|---|---|---|
| HOURS-01 | Dial at 08:59:59 IST | Not dialled. Rescheduled to 09:00 IST today | `hours_is_callable`, `claim_next_lead` | `tests/unit/hours.test.ts` |
| HOURS-02 | Dial at exactly 09:00:00 IST | Dialled | `src/lib/hours.ts` | `tests/unit/hours.test.ts` |
| HOURS-03 | Dial at 20:59:59 IST | Dialled | `src/lib/hours.ts` | `tests/unit/hours.test.ts` |
| HOURS-04 | Dial at exactly 21:00:00 IST | Not dialled. Rescheduled to 09:00 next day | `hours_is_callable` | `tests/unit/hours.test.ts` |
| HOURS-05 | Lead uploaded 20:59, dial would start 21:00 | Waits until 09:00 next day | `claim_next_lead` | `tests/api/database-flows.test.ts` |
| HOURS-06 | Retry backoff from 20:50 (15 min) | Moved to 09:00 next day, not 21:05 | `src/lib/retries.ts` | `tests/unit/retries.test.ts` |
| HOURS-07 | Campaign started at midnight IST | Nothing dials until 09:00 IST | `claim_next_lead` | `tests/api/database-flows.test.ts` |
| HOURS-08 | Input is UTC, rule is IST | Converted correctly using the same fixed IST offset in TypeScript and SQL | `hours.ts`, SQL `at time zone` | `tests/unit/hours.test.ts` |
| HOURS-09 | 100 due leads at 21:00 IST | One set-based update moves every due lead to next callable time | `reschedule_outside_hours` | `tests/api/worker.test.ts` |
| HOURS-10 | Demo worker clock offset | Claim time shifts by `CLOCK_OFFSET_MINUTES` | `worker/index.ts` | `tests/unit/hours.test.ts` |

## Do-not-call (DNC)

| ID | Case | Expected behaviour | Handled in | Proved by |
|---|---|---|---|---|
| DNC-01 | Number added to DNC after upload | Blocked at dial time, lead set to dnc_blocked | `claim_next_lead` | `tests/api/database-flows.test.ts` |
| DNC-02 | Same number in two campaigns of one workspace | Blocked in both | `claim_next_lead` | `tests/api/database-flows.test.ts` |
| DNC-03 | Number on workspace A's DNC, uploaded to B | Not blocked for B (scoped by workspace_id) | `dnc_numbers` key | `tests/api/database-flows.test.ts` |
| DNC-04 | DNC number appearing twice in the CSV | Counted once in dncBlocked | `src/lib/leads.ts` | `tests/api/database-flows.test.ts` |
| DNC-05 | Adding a DNC number that already exists | Succeeds, changes nothing | `POST /api/v1/dnc` | `tests/api/database-flows.test.ts` |
| DNC-06 | Removing a number not on the list | 404 | `DELETE /api/v1/dnc/[phone]` | `tests/api/database-flows.test.ts` |
| DNC-07 | 50 DNC leads before 3 valid leads | One worker tick blocks all DNC leads and claims all valid leads | `worker/index.ts` | `tests/api/worker.test.ts` |

## Phone numbers and upload (PHONE, UPLOAD)

| ID | Case | Expected behaviour | Handled in | Proved by |
|---|---|---|---|---|
| PHONE-01 | 10-digit Indian mobile 9876543210 | Normalised to +919876543210 | `src/lib/phone.ts` | `tests/unit/phone.test.ts` |
| PHONE-02 | Already E.164 +919876543210 | Accepted unchanged | `src/lib/phone.ts` | `tests/unit/phone.test.ts` |
| PHONE-03 | "098765 43210", "+91-98765-43210" | Normalised to E.164 | `src/lib/phone.ts` | `tests/unit/phone.test.ts` |
| PHONE-04 | Too short, 12345 | Rejected: invalid_number with line | `src/lib/phone.ts` | `tests/unit/phone.test.ts` |
| PHONE-05 | Letters, "98765abc10" | Rejected: invalid_number | `src/lib/phone.ts` | `tests/unit/phone.test.ts` |
| PHONE-06 | Empty phone cell | Rejected: missing_phone | `src/lib/phone.ts` | `tests/unit/phone.test.ts` |
| PHONE-07 | Valid foreign number +14155550100 | Accepted, isForeign true, dialled only in IST hours | `src/lib/phone.ts`, `claim_next_lead` | `tests/unit/phone.test.ts` |
| PHONE-08 | Same number in two formats in one file | Normalised, then deduplicated, counted once | `src/lib/leads.ts` | `tests/api/database-flows.test.ts` |
| PHONE-09 | Bare 10-digit number starts with 1 to 5 | Rejected as `invalid_number`; explicit `+` E.164 remains accepted | `src/lib/phone.ts` | `tests/unit/phone.test.ts` |
| UPLOAD-01 | Empty file | 400: empty_file | `src/lib/csv.ts` | `tests/unit/csv.test.ts` |
| UPLOAD-02 | Header only | 200, accepted 0 | `src/lib/csv.ts` | `tests/unit/csv.test.ts` |
| UPLOAD-03 | Missing phone column | 400: missing_column | `src/lib/csv.ts` | `tests/unit/csv.test.ts` |
| UPLOAD-04 | Extra columns | Ignored | `src/lib/csv.ts` | `tests/unit/csv.test.ts` |
| UPLOAD-05 | UTF-8 BOM at start | Header still recognised | `src/lib/csv.ts` | `tests/unit/csv.test.ts` |
| UPLOAD-06 | Duplicate rows in one file | Removed, duplicatesRemoved reported | `src/lib/leads.ts` | `tests/api/database-flows.test.ts` |
| UPLOAD-07 | Same number in two uploads to one campaign | Second copy ignored (unique key) | `leads` unique constraint | `tests/api/database-flows.test.ts` |
| UPLOAD-08 | More than 10,000 rows | 413: too_many_rows | `src/lib/csv.ts` | `tests/unit/csv.test.ts`, `tests/api/http-routes.test.ts` |
| UPLOAD-09 | Upload to a running campaign | 409: campaign_running | route handler | `tests/api/database-flows.test.ts` |
| UPLOAD-10 | No Idempotency-Key header | 400: missing_idempotency_key | `src/lib/idempotency.ts` | `tests/api/database-flows.test.ts` |
| UPLOAD-11 | Upload includes a number already in the campaign | `alreadyInCampaign` accounts for it in the row summary | `src/lib/leads.ts` | `tests/api/database-flows.test.ts` |
| UPLOAD-12 | Upload to a completed campaign | 409: `campaign_completed` | `src/lib/leads.ts` | `tests/api/database-flows.test.ts` |
| UPLOAD-13 | Multipart upload with a `file` field | File contents are parsed as CSV | Upload route | `tests/api/http-routes.test.ts` |
| UPLOAD-14 | Newline inside a quoted CSV field | Preserved within one record | `src/lib/csv.ts` | `tests/unit/csv.test.ts` |

## Prepaid balance (BAL)

| ID | Case | Expected behaviour | Handled in | Proved by |
|---|---|---|---|---|
| BAL-01 | Balance exactly 3, one call | Call starts, balance 0, next refused | `reserve_minutes` | `tests/race/no-overspend.test.ts` |
| BAL-02 | Balance 2 | No call. Campaign paused: insufficient_balance | `claim_next_lead` | `tests/api/database-flows.test.ts` |
| BAL-03 | Answered in 1 second | Billed 1 minute; 2 refunded | `settle_call` | `tests/api/database-flows.test.ts` |
| BAL-04 | Dialler asked for 181 seconds | Capped at 180 | `src/lib/dialler/fake.ts` | `tests/unit/dialler.test.ts` |
| BAL-05 | Top-up while paused for balance | Campaign resumes on next worker tick | topup route, `claim_next_lead` | `tests/api/database-flows.test.ts` |
| BAL-06 | 50 parallel reservations, 5 minutes | Exactly 1 succeeds; never negative | `reserve_minutes` | `tests/race/no-overspend.test.ts` |
| BAL-07 | Negative balance written directly | Rejected by CHECK constraint | `0001_schema.sql` | `tests/api/database-flows.test.ts` |
| BAL-08 | 61 seconds | Billed 2 minutes | `settle_call` | `tests/api/database-flows.test.ts` |
| BAL-09 | Credit while a call is in progress | Credit available for later calls; in-progress call settles normally | `settle_call`, topup | `tests/api/database-flows.test.ts` |
| BAL-10 | 50 claims compete for a 5-minute balance | Exactly one claim, one active call, and campaign pauses for insufficient balance | `claim_next_lead` | `tests/race/no-overspend.test.ts` |

## Concurrency cap (CAP)

| ID | Case | Expected behaviour | Handled in | Proved by |
|---|---|---|---|---|
| CAP-01 | Cap 5, 20 leads, 5 workers | Active calls never exceed 5 | `take_call_slot` | `tests/race/concurrency-cap.test.ts` |
| CAP-02 | Failure after slot taken, before commit | No leak: whole function rolls back | `claim_next_lead` (single transaction) | `tests/api/database-flows.test.ts` |
| CAP-03 | Cap lowered from 5 to 2 with 4 active | No new calls until active is below 2; existing calls finish | `take_call_slot` | `tests/api/database-flows.test.ts` |
| CAP-04 | Call settles | Slot freed in same transaction as settlement | `settle_call` | `tests/api/database-flows.test.ts` |
| CAP-05 | Dialler throws after commit | Slot and minutes released | `release_failed_dial` | `tests/api/database-flows.test.ts` |
| CAP-06 | Sample active calls during parallel claim/settle loops | Maximum observed active calls is exactly 5 | `take_call_slot` | `tests/race/concurrency-cap.test.ts` |

## Double dialling (DIAL)

| ID | Case | Expected behaviour | Handled in | Proved by |
|---|---|---|---|---|
| DIAL-01 | Two workers claim one lead | Exactly one claimed | `claim_next_lead` (FOR UPDATE SKIP LOCKED) | `tests/race/no-double-dial.test.ts` |
| DIAL-02 | Lead already dialling | Never selected again | `claim_next_lead` status filter | `tests/race/no-double-dial.test.ts` |
| DIAL-03 | Pause between claim and dial | In-flight call finishes; no new claims | `claim_next_lead`, pause route | `tests/api/database-flows.test.ts` |

## Retries (RETRY)

| ID | Case | Expected behaviour | Handled in | Proved by |
|---|---|---|---|---|
| RETRY-01 | Busy, then answered | Lead answered; 2 calls recorded | `src/lib/retries.ts`, callback route | `tests/api/database-flows.test.ts` |
| RETRY-02 | No answer on all 3 attempts | Lead failed; 3 calls recorded | `src/lib/retries.ts` | `tests/api/database-flows.test.ts` |
| RETRY-03 | Invalid number | No retry; no minutes charged | `src/lib/retries.ts` | `tests/api/database-flows.test.ts` |
| RETRY-04 | Retry lands outside hours | Moved to 09:00 IST | `src/lib/retries.ts`, `hours.ts` | `tests/unit/retries.test.ts` |
| RETRY-05 | Paused while waiting to retry | Retry does not fire until resumed | `claim_next_lead` | `tests/api/database-flows.test.ts` |
| RETRY-06 | Dialler reports failed | Terminal; no retry | `src/lib/retries.ts` | `tests/unit/retries.test.ts` |
| RETRY-07 | Demo uses a reduced backoff scale | Retry delay is multiplied by `BACKOFF_SCALE` | `src/lib/retries.ts` | `tests/unit/retries.test.ts` |

## Callbacks (CB)

| ID | Case | Expected behaviour | Handled in | Proved by |
|---|---|---|---|---|
| CB-01 | Same callback sent twice in parallel | Settled and refunded once | `settle_call` (conditional on open status) | `tests/race/duplicate-callback.test.ts` |
| CB-02 | Unknown call id | 404; nothing changes | callback route | `tests/api/database-flows.test.ts` |
| CB-03 | Wrong or missing secret | 401; nothing changes | callback route | `tests/api/database-flows.test.ts` |
| CB-04 | Callback after sweeper timed the call out | Ignored; no double refund | `settle_call` | `tests/api/database-flows.test.ts` |
| CB-05 | Dialler throws when placing call | Reservation and slot released; lead back to queued | `release_failed_dial` | `tests/api/database-flows.test.ts` |
| CB-06 | Call row must exist before the dialler is contacted | Callback always finds the row | `claim_next_lead` commits first | `tests/api/database-flows.test.ts` |
| CB-07 | Callback delivery keeps failing after retries | Call stays open with reservation held for the sweeper | `worker/index.ts` | `tests/api/worker.test.ts` |

## Idempotency (IDEM)

| ID | Case | Expected behaviour | Handled in | Proved by |
|---|---|---|---|---|
| IDEM-01 | Same key, same body | Stored response returned; one object | `begin_idempotent`, `withIdempotency` | `tests/api/idempotency.test.ts` |
| IDEM-02 | Same key, different body | 422: idempotency_key_reused | `begin_idempotent` ('mismatch') | `tests/api/idempotency.test.ts` |
| IDEM-03 | Key older than 24 hours | Treated as new | `begin_idempotent` | `tests/api/idempotency.test.ts` |
| IDEM-04 | 10 parallel requests, same key | One runs; others get stored response or 409 then replay | `begin_idempotent` (conflict and row lock) | `tests/race/idempotency-parallel.test.ts`, `tests/api/http-routes.test.ts` |
| IDEM-05 | Same key in two workspaces | Independent (keyed by workspace_id) | `begin_idempotent` | `tests/api/idempotency.test.ts` |
| IDEM-06 | In-progress key older than 60 seconds | Treated as new and handler retries | `begin_idempotent` | `tests/api/idempotency.test.ts` |
| IDEM-07 | Fresh in-progress key | API returns 409 without running the handler | `withIdempotency` | `tests/api/idempotency.test.ts` |
| IDEM-08 | Pause, DNC changes, and top-up omit the key | These mutations still succeed | `withOptionalIdempotency` | `tests/api/http-routes.test.ts` |
| IDEM-09 | Campaign create, upload, or start omits the key | Each route returns 400 | `withIdempotency` | `tests/api/http-routes.test.ts` |

## Campaign lifecycle (LIFE)

| ID | Case | Expected behaviour | Handled in | Proved by |
|---|---|---|---|---|
| LIFE-01 | Start a running campaign | No-op; no error; no double dialling | start route | `tests/api/database-flows.test.ts` |
| LIFE-02 | Pause, then resume | No lead lost; none dialled twice | pause/start routes, `claim_next_lead` | `tests/api/database-flows.test.ts` |
| LIFE-03 | Start a campaign with zero leads | Completes immediately | start route | `tests/api/database-flows.test.ts` |
| LIFE-04 | Workspace A's key on workspace B's campaign | 404 | route query filter | `tests/api/database-flows.test.ts` |
| LIFE-05 | All leads finished | Campaign status completed | `settle_call` | `tests/api/database-flows.test.ts` |

## Operations (OPS)

| ID | Case | Expected behaviour | Handled in | Proved by |
|---|---|---|---|---|
| OPS-01 | Worker restarts mid-campaign | Dialling leads not re-claimed; sweeper handles them | `claim_next_lead` status filter, worker | `tests/api/database-flows.test.ts` |
| OPS-02 | Call stuck in dialling over 10 minutes | Timed out; full refund; slot freed | `sweep_stuck_calls` | `tests/api/database-flows.test.ts` |
| OPS-03 | Database unavailable | 503: database_unavailable; worker backs off | error mapping, worker | `tests/api/database-flows.test.ts` |
| OPS-04 | Expired idempotency keys | Treated as new; cleared on access | `begin_idempotent` | `tests/api/idempotency.test.ts` |

## Database permissions (SEC)

| ID | Case | Expected behaviour | Handled in | Proved by |
|---|---|---|---|---|
| SEC-01 | Anonymous role calls privileged SQL functions | Execute denied for money and lead-claim functions | `0004_lock_down_functions.sql` | `tests/api/security.test.ts` |

## HTTP authentication (AUTH)

| ID | Case | Expected behaviour | Handled in | Proved by |
|---|---|---|---|---|
| AUTH-01 | Wrong workspace API key | 401: `unauthorized` | `src/lib/auth.ts` | `tests/api/http-routes.test.ts` |
