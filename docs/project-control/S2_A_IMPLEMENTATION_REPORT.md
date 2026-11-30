# S2-A implementation report: audit integrity and confirmation history

Date: 2026-11-30. Branch `feature/ppms-s2-a-audit-confirmation-history` (private; pushed to the `staging` remote only; not merged). Started from `838475f` (verified HEAD of `docs/ppms-approved-decisions-roadmap`, with DEC-015 to DEC-025 and the Stage 2 roadmap present). Decisions implemented: **DEC-015** (appointment transitions and confirmation history) and **DEC-023** (audit-log integrity). Out of scope and untouched: S2-B to S2-H, STAFF MFA policy (DEC-022 stays for the portal stage), retention, key custody and rotation, Module C, any form, portal page or notification. `ENQUIRY_STORAGE_ENABLED` remains false.

## 1. The problem
1. `audit_logs` (created in migration 0001) had no append-only protection: any role with UPDATE, DELETE or TRUNCATE could rewrite or erase audit evidence, and no row recorded which authenticated database role wrote it.
2. A re-confirmation of an appointment request overwrote `confirmed_by_user_id` and `confirmed_at` on the same row. Nothing preserved the earlier confirmation, and rescheduling and cancellation left no record of who acted.
3. The status change and any record of it were not tied together by the database.

## 2. Design
- **Migration `0010_audit_integrity_confirmation_history`** (owner scope `enquiry`; applied by the runners only with `MIGRATE_ENQUIRY=true`, after 0009; migrations 0001-0009 are not edited and their hash pins are unchanged).
- **audit_logs.** Three nullable columns (`actor_identity_source`, `actor_db_role`, `correlation_id`), so existing writers keep working. A BEFORE INSERT trigger stamps `actor_db_role := session_user` (a supplied value is overwritten), sets the source label (`application_asserted` when an actor id is present, `system` otherwise, `database_session` only if the writer claims it) and takes `correlation_id` from `ppms.correlation_id` when present. Four validated CHECKs: source values, correlation format, role length, and `audit_metadata_is_safe` (no top-level metadata key matching password, otp, token, secret, cookie, authorization, recovery, mobile, phone, email, message, note, full name, encryption key, api key or mfa; nested keys are not inspected). BEFORE UPDATE OR DELETE and BEFORE TRUNCATE triggers refuse the operation; `UPDATE, DELETE, TRUNCATE` are revoked from PUBLIC.
- **appointment_request_confirmations.** Append-only history: id, request (ON DELETE RESTRICT), `sequence_no` (unique per request), event type (`CONFIRMED`, `RECONFIRMED`, `RESCHEDULED`, `CANCELLED`), from and to status, actor, source (`application_asserted`), authenticated `db_role`, `occurred_at` (database time), the confirmation time, the displaced confirmation (`prior_*`) for re-confirmations, the preferred date and time snapshot (the request holds only a preference, not a confirmed slot) and an optional correlation id. No personal data and no clinical data. All privileges revoked from PUBLIC.
- **Writer.** `appointment_requests_confirmation_history` is an AFTER INSERT OR UPDATE row trigger, SECURITY DEFINER with `search_path = pg_catalog, public`. Because it runs in the same statement and transaction as the status change, a failed history insert aborts the whole change. It records: a request created already CONFIRMED (event CONFIRMED); a change to CONFIRMED or to the confirmer or confirmation time while CONFIRMED (CONFIRMED the first time, RECONFIRMED afterwards or when evidence already existed, with the displaced values); a change to RESCHEDULED or CANCELLED. For reschedule and cancel it requires an acting user, supplied through the transaction setting `ppms.actor_user_id` and validated by `enquiry_require_user` as an active PSYCHOLOGIST or SUPER_ADMIN; STAFF, patients and unknown users are refused (DEC-015 condition 8), and a missing actor is refused. For confirmations the actor is the confirmer already authorised by the 0009 trigger.
- **Insert guard.** A BEFORE INSERT trigger on the history table refuses any insert unless `pg_trigger_depth() >= 2`, so a role that somehow holds INSERT still cannot write a row directly; only the history trigger can. UPDATE, DELETE and TRUNCATE are refused by triggers.
- **Evidence guard** (`appointment_requests_confirmation_evidence_guard`, BEFORE UPDATE): confirmation evidence cannot be removed (set to NULL) once present, and cannot change unless the request is CONFIRMED (that is, only as part of a confirmation).
- **Existing rules kept (DEC-015).** `RESCHEDULED to AVAILABILITY_DISCUSSION` stays prohibited; CANCELLED and CLOSED stay final (no reopening was added); only an active PSYCHOLOGIST or SUPER_ADMIN may confirm; STAFF may not.
- **Context helper.** `src/lib/enquiry/audit-context.ts` builds the transaction-local `set_config` statement with validated input. It is documentation of intended use, not an audit writer; no enquiry audit writer was added.

## 3. Migration details and safety
- Sequence: manifest entry `0010_audit_integrity_confirmation_history.sql` (owner `enquiry`), down file alongside, hash pins for both added.
- Up file: idempotent (`IF NOT EXISTS`, `CREATE OR REPLACE`, drop-and-create triggers); existing-table constraints added `NOT VALID` then validated (the 0008 pattern), so a database whose audit rows already contain sensitive keys fails the migration instead of being silently accepted. It refuses to apply without 0001 and 0009, and **refuses when confirmed requests already exist without history** (starting history mid-life would hide the first confirmation; an owner-approved repair plan is needed).
- Down file: **refuses to run** when the history table holds any row or any audit row carries the new columns (every audit row written after 0010 does), and offers no override. Consequently it works only on a database that has recorded nothing since 0010. **Limitation:** once audit or confirmation evidence exists, 0010 cannot be rolled back by the repository's own file; removal would need a separately approved export-and-repair plan. No script in the repository runs down files.
- The migration was applied, verified, rolled back and re-applied on PGlite and on disposable PostgreSQL 18.6 (down 0010, down 0009, up 0009, up 0010 on a clean schema). It was never run against any persistent database.

## 4. Trigger and function security, privilege model
- Definer functions: `appointment_requests_confirmation_history` only (fixed search path; verified by a hostile-schema test). Other new functions are invoker functions with no privileges of their own.
- Ownership: all objects are owned by the migration role; the runtime role must not own them (checked by `verifyEnquiryApplicationRole`, which now also covers `audit_logs` and the history table).
- Runtime privileges required: `audit_logs` SELECT and INSERT; history SELECT only; `appointment_requests` SELECT, INSERT, UPDATE. The runtime role needs **no** privilege on `users` for the guards (they run as definer). Granting is S2-B and was not done; nothing was granted or revoked on any existing database.
- Administrative trust boundary: the table owner and superusers can disable triggers, change privileges or replace functions. Verification detects a disabled or weakened trigger, wrong function properties and PUBLIC privileges but cannot prevent an owner from doing it.
- Identity: the acting user for reschedule and cancel is application-asserted; the database records the authenticated login role next to it. A caller with UPDATE on `appointment_requests` can assert any active administrator or psychologist (the test shows the row then names the caller's real database role). This is the DEC-016 model and is not a database-authenticated identity.

## 5. Transaction boundaries
Confirmation, reschedule and cancel: one UPDATE statement; BEFORE guards, the row change and the AFTER history insert are one atomic unit. If any of them fails (no actor, unauthorised actor, history failure, evidence guard) nothing changes (tested, including a multi-statement transaction rolled back as a whole). Audit rows are inserted by their writers in their own statements; S2-A makes no claim that an existing writer's audit insert shares a transaction with its business change.

## 6. Test evidence
PGlite (`audit-history.test.ts`, 17 tests): TC-ENQ-080 (database role stamped and not forgeable, existing `appendAuditLog` path, UPDATE/DELETE/TRUNCATE refused, 19 sensitive keys, source and correlation checks), 082 (first confirmation, re-confirmation, displaced values, earlier rows byte-identical, insert-as-confirmed, cancellation with and without prior confirmation), 083 (history immutable, direct insert refused, foreign-key restriction, **simulated history failure rolls back the change**, missing or unauthorised actor leaves nothing changed), 084 (STAFF, patient and unknown confirmers refused; invalid transitions including RESCHEDULED to AVAILABILITY_DISCUSSION kept and cleared; CANCELLED and CLOSED final; evidence cannot be removed or altered outside a confirmation), 086 (apply preconditions and the guarded down file), 087, 088 (context helper).
Real PostgreSQL (`audit-history.pg.test.ts`, 8 tests; 16.16 in CI and 18.6 locally): TC-ENQ-081 (least-privilege role can insert and select but not update, delete or truncate; an over-privileged role is still stopped by the triggers; 15 non-owner attacks refused: disable, drop or replace triggers and functions, take ownership, escalate through helpers, `SET ROLE postgres`, `session_replication_role = replica`, direct call of the history function; a hostile `search_path` schema cannot make STAFF a valid actor), 083 (the runtime role drives a confirmation purely by UPDATE and cannot touch the history table or `users`), 085 (**concurrency**: eight concurrent re-confirmations on separate connections give a contiguous unique sequence 1-9 with a consistent displaced-confirmation chain; competing first confirmations give exactly one CONFIRMED event; a confirmation racing a cancellation ends consistent), 087 (verification detects a disabled trigger, PUBLIC UPDATE on `audit_logs`, a lost search path and an INSERT-only history trigger; the least-privilege role passes, the over-privileged role fails the named checks).
Mutation checks (temporary, restored byte-identical): eight deliberate defects (history writer without search path; history on INSERT only; no audit UPDATE/DELETE trigger; weakened insert guard; displaced values not recorded; evidence guard removed; STAFF accepted as actor; role taken from the caller) were **all caught** by the tests.
Existing tests updated for the new behaviour (not reduced): 0009 rollback tests now run in order 0010 then 0009 on a clean database; manifest, hash-pin and transition tests extended; the transition test sets the acting user for reschedule and cancel.

## 7. Regression and gates (local, commit `2d334e3`, PGlite and disposable PostgreSQL 18.6)
| Command | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0, 0 errors, 2 pre-existing warnings |
| `npm run build` | exit 0 (after the disk problem below) |
| `npm run docs:audit`, `docs:validate`, `qa:validate` | exit 0 each (95 cases) |
| `npm run test:network` | exit 0 (11/11) |
| default `npm test` (bounded concurrency 3) | exit 0, **918/918**, 0 skipped |
| `TEST_CONCURRENCY=4 npm test` | exit 0, 918/918 |
| `npm run test:serial` | exit 0, 918/918 |
| `npm run test:pg` (PostgreSQL 18.6) | exit 0, 7 files, **34 tests**, 0 skipped: availability-admin 7, booking 1, lifecycle 3, audit-history 8, enquiry schema 13, identity schema 1, dispatcher 1 |
| gitleaks `838475f..HEAD` | no leaks |
Existing workflows covered by the same runs: booking, appointment lifecycle and history, availability administration, identity and MFA schema, the enquiry schema and migration verification. PostgreSQL 16: CI service `postgres:16` (16.16): 34 tests, parsed per file, 0 skipped. **PostgreSQL 17 and managed-provider compatibility were not tested.**

## 8. GitHub Actions
Run for the final code commit `2d334e3a279a858a86781af24047214a05506eaa`: https://github.com/ravishori/dr-vandana-ppms-staging/actions/runs/46385256664 - **success** (verify job: unit tests 918/918, lint, typecheck, docs, qa:validate, build, network tests; PostgreSQL job: 34/34 on 16.16). The first push (`65f5685`) failed CI run 46384351469 because a new test file had a destructive statement textually before its guard call (caught by the repository's own safeguard test); fixed in `2d334e3`. The documentation/evidence commit that follows this report has its own run, recorded in the final response.

## 9. Environment incident (not a product defect)
During the first full local gate run the machine's C: drive reached 0 bytes free (`ENOSPC` during the build and while writing logs), so that run's results were discarded. Freed only my own artefacts (the regenerable `.next` build output and test temporary directories; the new tests now remove the temporary directories they create) and re-ran every gate. The disk is near-full because of data outside this project; the owner should free space.

## 10. Known limitations and residual risks
- Owner/superuser bypass of triggers is not preventable (detected only when verification runs).
- The acting user for reschedule and cancel is application-asserted, not database-authenticated; the authenticated role is recorded beside it.
- No audit rows are written by the history trigger itself, and no enquiry audit writer exists; the history table is the evidence for confirmation events. Closing a request is not recorded in the history table (DEC-015 lists confirmation, re-confirmation, rescheduling and cancellation).
- Audit `created_at` is supplied by the writer. The metadata key guard inspects top-level keys only.
- 0010 cannot be rolled back by its own down file once evidence exists.
- Existing requests confirmed before 0010 would block the migration (no such rows are expected: storage was never enabled).
- Not independently verified: PostgreSQL 17, managed providers, connection poolers, existing PPMS tables' least-privilege grants, behaviour under the real application role (no role was created on any persistent database).
- Risk register entries R-01, R-02 and R-03 are addressed at database level; they remain open until the independent audit confirms and the audit writer exists.

## 11. Files changed (`838475f..HEAD`; 18 files, +1323/-58, before this report)
Added: `drizzle/0010_audit_integrity_confirmation_history.sql` and `.down.sql`, `src/lib/enquiry/audit-context.ts`, `audit-history.test.ts`, `audit-history.pg.test.ts`. Modified: `src/lib/identity/db.ts` (manifest), `src/lib/enquiry/{schema-verification.ts, migration-hashes.json, schema.test.ts, schema.pg.test.ts, runtime.test.ts}`, `src/lib/identity/migration-manifest.test.ts`, `src/lib/testing/{pg-runner.test.ts, qa-catalogue.test.ts}`, `docs/project-control/{DATABASE_STATUS, ENQUIRY_ENCRYPTION_ARCHITECTURE}.md`, `docs/ppms/ENQUIRY_SCHEMA_VERIFICATION_RUNBOOK.md`, `docs/qa/test-cases/enquiry.md` (TC-ENQ-080 to 088). Earlier audit and remediation reports are unchanged.

## 12. Commit history
`65f5685` migration 0010, verification, tests; `2d334e3` guard-order and temporary-directory fixes; then the evidence commit (this report and status records).

## 13. Confirmations
No persistent or production database was touched (PGlite and disposable local and CI PostgreSQL only; the local cluster and databases were dropped and deleted); nothing was deployed or merged; synthetic data only; no real keys; no purchases; `ENQUIRY_STORAGE_ENABLED` unchanged (false); S2-B to S2-H and Module C not started. Stopping for the independent audit and owner approval.
