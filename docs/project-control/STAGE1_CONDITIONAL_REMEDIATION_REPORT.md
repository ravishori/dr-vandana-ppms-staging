# Stage 1 conditional remediation report

Scope: the conditions in `STAGE1_INDEPENDENT_REMEDIATION_VERIFICATION.md` (not modified): CI recovery, redaction identity, blind-index version integrity, the appointment-request transition inconsistency, the migration-history investigation, default test reliability and the additional privilege review. **Stage 2 was not started, enquiry storage stays disabled by default, nothing was deployed, no production or shared database was touched, and no real client data was used.**

## 1. Starting and final state
| Item | Value |
|---|---|
| Starting branch / commit | `fix/enquiry-stage1-security-remediation` at `b7c26fa` (clean apart from the untracked verification report) |
| Working branch | `fix/enquiry-stage1-conditional-remediation` (private; pushed to the `staging` remote only; not merged) |
| Commits | `fa1211a` (verification report added unchanged), `a113628` (remediation code and documentation), `c5f016f` (QA catalogue results), plus this report's evidence commit (final SHA in the final response) |
| Verified commit | GitHub Actions and the local gates ran on source identical to the final commit: `a113628`/`c5f016f` carry all code; the evidence commit changes documentation only |
| Earlier reports | the original audit and the verification report are unchanged (zero diff against their committed versions) |

## 2. CI failure root causes and fixes
| Failure | Root cause | Fix | Evidence |
|---|---|---|---|
| `test:pg` reported `tests null` | The runner parsed the spec reporter (`ℹ tests N`). A piped child on Node 22 emits TAP (`# tests N`), so counts were missing; the runner failed closed but the job could not pass. | `scripts/lib/pg-test-runner.mjs`: the runner starts each file with an explicit `--test-reporter=tap`, parses TAP and spec, requires tests/pass/fail/skipped, treats missing counts as failure (exit code 0 alone is not proof), also rejects zero tests, skips, cancellations and failures; the child environment drops `NODE_TEST_CONTEXT` | `pg-runner.test.ts` (TC-ENQ-073/074) uses `src/lib/testing/fixtures/ci-tap-summary.txt`, the exact summary lines copied from the CI log, plus spec, malformed, incomplete, empty and zero-test cases and a live Node run |
| `qa:validate` failed (37 SHAs) | `actions/checkout` fetched one commit; the validator verifies every recorded SHA | CI `verify` job uses `fetch-depth: 0`. The validator was **not** weakened: it now stops with one clear message on a shallow clone (never skips), and unknown or malformed SHAs still fail. The 37 recorded references were not changed | `qa-catalogue.test.ts` (TC-ENQ-075): temporary repositories show full clone passes, depth-1 clone fails loudly, `--unshallow` passes again, unknown/future/malformed SHAs fail; a structural test pins `fetch-depth: 0` before the step |

## 3. GitHub Actions result
Run <https://github.com/ravishori/dr-vandana-ppms-staging/actions/runs/46372893616> for commit `c5f016fa20ed051dec2f2031c68830401be92c02`: **success**. Job `verify` (Node 22): `npm test` 901/901 (concurrency 4), lint, typecheck, `docs:validate`, `qa:validate` (86 cases, 43 executed), `build`, `test:network` all passed. Job `appointment-pg-concurrency` on **PostgreSQL 16.16** (`postgres:16` service): `npm run test:pg` passed with parsed counts, 26 tests, 0 skipped. The run is on `c5f016f`; the final evidence commit (documentation only) has its own run, recorded in the final response.

## 4. PostgreSQL test counts per file (disposable local PostgreSQL 18.6 and CI PostgreSQL 16.16, identical)
| File | Tests |
|---|---|
| `src/lib/appointments/availability-admin.pg.test.ts` | 7 |
| `src/lib/appointments/booking.pg.test.ts` | 1 |
| `src/lib/appointments/lifecycle.pg.test.ts` | 3 |
| `src/lib/enquiry/schema.pg.test.ts` | 13 |
| `src/lib/identity/schema.pg.test.ts` | 1 |
| `src/lib/notifications/dispatcher.pg.test.ts` | 1 |
| **Total** | **26 passed, 0 skipped, 0 failed, 0 cancelled** |
Local isolation: loopback non-5432 port, database `ppms_local_cond`, destructive-test guard in every file; the enquiry test removes its own schema and roles; the database was dropped and the cluster deleted afterwards.

## 5. S1-05 redaction identity: analysis and fix
Problem (confirmed by the verification): the trigger accepted a session variable naming an active administrator, so any role holding UPDATE could redact a note and produce an audit row attributed to that administrator.
What PostgreSQL can and cannot establish: it authenticates the **login role** (`session_user`); it cannot authenticate an end user behind a shared application login, so an application-level user id is always an assertion by the caller.
Fix (`drizzle/0009_enquiry_core.sql`, `enquiry_activities_immutable`, `enquiry_activity_redact_note`):
- The session variable is no longer sufficient. The redaction branch applies only when the statement runs as the table owner (`current_user`, i.e. inside the SECURITY DEFINER function) while the login session is a different role. That requires EXECUTE on the function, which the migration grants to nobody; the owner decides who gets it.
- The requested administrator must still be an active SUPER_ADMIN, but the audit row records the authenticated database role and `identity_source: application_asserted`, so the record no longer implies an identity the database verified.
- The function raises when the activity is missing or already redacted.
- The application should not hold UPDATE on activities at all (recommended grants: SELECT and INSERT only); a least-privilege role is checked by `verifyEnquiryApplicationRole`.
Evidence (real PostgreSQL, `schema.pg.test.ts` TC-ENQ-076): an UPDATE-privileged role that sets the variable and updates is refused; it cannot call the function, DELETE, TRUNCATE, grant itself EXECUTE, disable the trigger, `SET ROLE` to the owner or replace the trigger function; the note stays untouched and no audit row appears; a retention role with only EXECUTE cannot touch the table, is refused for STAFF, PSYCHOLOGIST and unknown users as the requested administrator, and succeeds only for an active SUPER_ADMIN with an audit row `{db_role: <retention role>, identity_source: application_asserted}`; a second redaction fails; the owner/superuser connection itself is not an authorised path. PGlite (`schema.test.ts`) also shows the variable route is closed.
Dependencies and limits (owner decisions): who holds the retention login role; whether per-person login roles are wanted for attested identity; the owner or a superuser can still bypass the triggers (administrative trust boundary, below).

## 6. S1-08 blind-index version integrity
- `bidx_key_version` is NOT NULL with **no default**; verification fails a database where the default exists (legacy detection).
- `buildRecordBlindIndexes()` derives the version from the current key and generates mobile index, email index and request fingerprint under that one key; `crypto.test.ts` recomputes the HMACs independently with the known key bytes to prove version and index agree, before and after rotating the current version.
- A trigger refuses a version change without re-generated indexes (PGlite and real PostgreSQL tests): a relabel alone is rejected.
- Reads: `mobileBlindIndexes`/`blindIndexLookup` query every configured version; `schema.test.ts` writes one row before and one after a rotation and finds both during the transition, only the new one after the old key is retired, identifies the unmatched rows (`blindIndexVersionStatus` = UNKNOWN), fails safely (`assertBlindIndexVersionKnown`), and shows that re-indexing (new version with regenerated index) makes the old row matchable again. Cross-version duplicate detection is therefore tested.
- No key material is stored; `data_key_registry.notes` remains free text (limit noted).
- **Outstanding:** the re-index job does not exist, so rotation is not operationally complete; an old key must stay configured while rows use it. No rotation interval was set.

## 7. S1-12 appointment-request transition matrix (OWNER DECISION REQUIRED)
`RESCHEDULED -> AVAILABILITY_DISCUSSION` is now **explicitly blocked** (it needs the confirmation fields cleared, which would erase who confirmed and when); tested with the fields kept and cleared. Every other rule below is **my earlier proposal, not an approved policy**, and is presented for the owner's decision.

| From \ To | RECEIVED | UNDER_REVIEW | CONTACT_PENDING | AVAIL_DISCUSSION | CONFIRMED | RESCHEDULED | CANCELLED | CLOSED |
|---|---|---|---|---|---|---|---|---|
| REQUEST_RECEIVED | - | yes | yes | yes | yes* | no | yes | yes |
| UNDER_REVIEW | yes | - | yes | yes | yes* | no | yes | yes |
| CONTACT_PENDING | yes | yes | - | yes | yes* | no | yes | yes |
| AVAILABILITY_DISCUSSION | yes | yes | yes | - | yes* | no | yes | yes |
| CONFIRMED | no | no | no | no | - | yes | yes | yes |
| RESCHEDULED | no | no | no | **no (blocked, owner decision)** | yes* | - | yes | yes |
| CANCELLED | no | no | no | no | no | no | - | no |
| CLOSED | no | no | no | no | no | no | no | - |
`*` = a confirmation: requires an active SUPER_ADMIN or PSYCHOLOGIST as confirmer and a time. Enquiries (`NEW`, `CONTACT_PENDING`, `CONTACTED`, `CLOSED`): NEW to any other state; CONTACT_PENDING to CONTACTED or CLOSED; CONTACTED to CONTACT_PENDING or CLOSED; CLOSED terminal.
Confirmation fields: must be NULL in the four pre-confirmation states (CHECK); set on entering CONFIRMED; **retained** in RESCHEDULED, CANCELLED and CLOSED. A re-confirmation (RESCHEDULED to CONFIRMED) may change the confirmer and time and **overwrites** the earlier values: the database keeps no history of earlier confirmations (no audit row is written yet; that belongs to a later stage).
Required actor role: the database enforces a role only for the **confirmer** (and for assignees and activity actors: STAFF, SUPER_ADMIN or PSYCHOLOGIST). It does not check who performs other status changes; that is application-layer authorisation, not yet built.
Decisions the owner must make: (a) approve or change the matrix (in particular whether RESCHEDULED may return to AVAILABILITY_DISCUSSION and, if so, how the confirmation history is kept: a separate history table is the usual answer rather than clearing the fields); (b) whether CANCELLED/CLOSED may ever reopen; (c) which roles may make non-confirming status changes; (d) whether earlier confirmations must be preserved on re-confirmation.

## 8. Historical migration 0009 exposure (repository evidence only; no database was contacted)
| Category | Environment | Evidence | Held the earlier 0009? |
|---|---|---|---|
| Confirmed disposable | GitHub Actions `postgres:16` service container, one per run | runs on `feature/enquiry-stage1-db-foundation` (`b7a7057`, `ee8da71`, success): the old CI list included `src/lib/identity/schema.pg.test.ts`, which applies every migration | **Yes**, ephemeral, destroyed with the runner |
| Confirmed disposable | GitHub Actions unit-test job and every local test run (PGlite, in memory) | every test world applies all migrations | Yes, in memory only |
| Confirmed disposable | Local PostgreSQL 18.6 clusters in the assistant's workspace (`ppms_local_stage1`, `_remediation`, `_verify`, `_cond`) | recorded in the task reports; each was dropped and the cluster deleted | Yes, destroyed |
| Documented persistent databases | none recorded | `DATABASE_STATUS.md` and `DEPLOYMENT_STATUS.md`: no hosted staging database provisioned, no Neon project, production database for the public website not part of PPMS and never targeted; the staging migration guard names a Neon `ppms_staging` target but nothing says it exists | no evidence either way |
| Unknown or undocumented | any database an operator may have migrated with `db:migrate` or `db:migrate:local` using the Stage 1 code (including a Neon branch, a laptop database or a copy) | the repository keeps no migration table and no run log; the staging repository has no Actions secrets or environments configured (none returned by the GitHub API) | **Cannot be established** |
Statement: repository evidence cannot prove that an undocumented external database was never migrated. Mitigation: `docs/ppms/ENQUIRY_SCHEMA_VERIFICATION_RUNBOOK.md` and the read-only `npm run enquiry:verify-schema` (SELECT statements only, read-only connection, no repair, no down migration, no data change; it fails the `column:` and `column-no-default:` checks on a database with the earlier 0009). Any discrepancy must be escalated for a separately approved repair plan. A test proves the tool issues only SELECT statements.

## 9. S1-14 default test reliability
Findings: Node's default runs (available CPUs - 1) test files at once; each database-backed file starts an in-memory PostgreSQL (about 250-300 MB), so on a busy machine this exhausts memory (reproduced again: `npm run test:unlimited` 602 passed, 33 failed, 32 out-of-memory messages). CI uses `TEST_CONCURRENCY=4`. Local default and CI differed only by that cap.
Change: `scripts/lib/test-concurrency.mjs` makes `npm test` default to a bound from free memory (2.5 GB per file) and CPUs, never above 4 and never below 1, printing the chosen value. Explicit modes remain: `TEST_CONCURRENCY=N`, `npm test -- --concurrency=N`, `npm run test:serial`, `npm run test:unlimited` (Node's own default). No test was removed or skipped, and a real failure still fails the run (the child's exit status is the run's exit status; a test asserts this).
Results (local, 8-10 GB free): default `npm test` (concurrency 3 and 3) 901/901 twice; `TEST_CONCURRENCY=4` 901/901; `npm run test:serial` 901/901; `npm run test:unlimited` fails from memory (kept as an explicit opt-in). Limits: the default adapts to the free memory at the start of the run; with under about 2.5 GB free it runs serially, slowly but reliably.

## 10. S1-13 and S1-18: privilege review
- Guard functions `enquiry_record_guard`, `appointment_requests_confirmation_guard`, `enquiry_activities_actor_guard` are now SECURITY DEFINER with a fixed search path, so the application role needs no privilege on the identity tables (a real-PostgreSQL run showed it did before); `enquiry_require_user` is not executable by PUBLIC (verified).
- `verifyEnquirySchema` also checks the redaction function's owner equals the table owner (otherwise the trigger fails closed), the legacy-version columns and defaults, and the helper's PUBLIC privileges.
- `verifyEnquiryApplicationRole(role)` (read-only; `ENQUIRY_APP_DB_ROLE`): not a superuser, no BYPASSRLS, not the owner of any enquiry object, not a member of the owner role, no DELETE/TRUNCATE/REFERENCES/TRIGGER on any table, no UPDATE on activities, no EXECUTE on redaction. Real PostgreSQL tests: a least-privilege role passes; an over-privileged role fails exactly the expected checks; the owner, a missing role, an owner-role member and unsafe names fail.
- A least-privilege role is held to the rules in a live session (TRUNCATE, UPDATE, DELETE, redaction refused; INSERT and record UPDATE work).
- Migration runners: unchanged scope separation (`MIGRATE_ENQUIRY=true` is separate from `ENQUIRY_STORAGE_ENABLED`); the staging and local target guards are untouched; the manifest tests still pass.
- Administrative trust boundary (documented in `ENQUIRY_ENCRYPTION_ARCHITECTURE.md`): the owner and superusers can disable triggers, change privileges, replace functions or set session authorization; compensating checks are the verification commands and keeping the owner role out of the application.

## 11. Files changed (`b7c26fa..HEAD`, before this report; 25 files, +1121/-115)
Added: `docs/ppms/ENQUIRY_SCHEMA_VERIFICATION_RUNBOOK.md`, `scripts/lib/test-concurrency.mjs`, `scripts/verify-enquiry-schema.ts`, `src/lib/testing/fixtures/ci-tap-summary.txt`, `src/lib/testing/qa-catalogue.test.ts`, `src/lib/testing/test-concurrency.test.ts`, the verification report (unchanged). Modified: `.github/workflows/ci.yml`, `package.json`, `docs/project-control/{DATABASE_STATUS,ENQUIRY_ENCRYPTION_ARCHITECTURE}.md`, `docs/qa/README.md`, `docs/qa/test-cases/enquiry.md`, `drizzle/0009_enquiry_core.sql` (corrected in place again; only the 0009 hash pin changed, 0001-0008 and the down file are byte-identical), `scripts/lib/pg-test-runner.mjs`, `scripts/qa-catalogue.mjs`, `scripts/run-pg-tests.mjs`, `scripts/run-unit-tests.mjs`, `src/lib/enquiry/{crypto,crypto.test,migration-hashes.json,schema-verification,schema.pg.test,schema.test}.ts`, `src/lib/testing/pg-runner.test.ts`. 0009 was edited in place because no persistent database is documented; because exposure cannot be ruled out, section 8 and the runbook exist, and the new verification checks identify an earlier version.

## 12. Tests added and executed
New tests: TC-ENQ-074 to 079; extended 063, 066, 073; 044-073 re-executed (catalogue: 43 executed, 43 planned; the original acceptance cases 001-043 stay PLANNED). Commands on the final source (exit codes): typecheck 0; lint 0 (0 errors, 2 pre-existing warnings); build 0; docs:audit 0; docs:validate 0; qa:validate 0 (86 cases); test:network 0; default `npm test` 0 (901/901, twice); `TEST_CONCURRENCY=4 npm test` 0 (901/901); `npm run test:serial` 0 (901/901); `npm run test:pg` 0 (26/26 on 18.6; same on 16.16 in CI); gitleaks on `b7c26fa..HEAD`: no leaks.

## 13. Remaining risks
Owner or superuser can bypass triggers; redaction user identity is application-asserted; re-index job and key rotation not operationally complete; unknown external databases may hold the earlier 0009; status-transition rules unapproved; no feature code uses the runtime gate or idempotency helpers yet; the startup failure takes the whole application down (fail closed with a large blast radius); `data_key_registry.notes` is free text.

## 14. Decisions requiring owner approval (OWNER DECISION REQUIRED)
Transition matrix and confirmation-history policy (section 7); who holds the retention login role and whether per-person login roles are wanted; the application database role and its grants; retention periods and redaction versus physical deletion; key custody, rotation interval, compromise response, blind-index key custody; a repair plan for any database found to hold the earlier 0009 (separate approval); whether to build the re-index job.

## 15. Confirmation
No production or shared database was connected to or modified; no database was contacted for the migration-history investigation (repository and GitHub metadata only); nothing was deployed or merged; `ENQUIRY_STORAGE_ENABLED` remains false by default; only synthetic data was used; no new dependency or paid service was added; the earlier audit and verification reports were not modified.

## 16. Recommendation
**B. CONDITIONALLY ACCEPTED - OWNER DECISIONS REMAIN.** CI is green on PostgreSQL 16.16 and Node 22, and the technical gaps raised by the verification are corrected and tested. What remains needs the owner: the decisions in section 14 and, for any database that may have received the earlier 0009, a verification run and (if needed) an approved repair plan. This does not authorise Stage 2 and does not claim production readiness.
