# Testing and QA status

Rule: every execution is recorded with date, commit, environment, suite, counts and report location. **Old runs are history, not current status.**
Frameworks: Node's built-in test runner (`node --import tsx --test`, driven by `scripts/run-unit-tests.mjs`, which only discovers tests under `src/lib` and `src/data`),
PGlite for database tests (in-process PostgreSQL), TypeScript (`tsc --noEmit`), ESLint, `next build`. There is **no** browser end-to-end framework; live checks were manual.
`*.pg.test.ts` files (4) need a real PostgreSQL and are destructive; they run in CI on postgres:16 and were not run in the executions below.
Reports exist only as console output or temporary logs unless a path is shown; the CI job's results were not read.

## Recorded executions
| Date (IST) | Commit | Environment | Suite | Passed | Failed | Skipped | Report |
|---|---|---|---|---|---|---|---|
| 2026-11-21 | `aff7c14` | local Windows, Node, PGlite | full `npm test` (before the dashboard commit) | 694 | 0 | 0 | console output (not saved) |
| 2026-11-29 | `cca232b` | local Windows, Node, PGlite | full `npm test`; also `tsc --noEmit` clean, `npm run build` OK with `/psychologist/practice`, `/patients`, `/settings` in the route list | 697 | 0 | 0 | console output (not saved) |
| 2026-11-29 | `62169a2` | local Windows, Node, PGlite, machine under load | full `npm test` (run 1) | 678 | 4 | 0 | `%TEMP%\suite.log` (temporary). Failures: 2 external-URL tests (nimh.nih.gov unreachable from Node `fetch`) and `staging-seed.test.ts` failed as a whole file under load (it passes in isolation: 48/48, and passed inside the full run at `f33a044`). 682 tests counted because that file's tests were not counted. |
| 2026-11-29 | `62169a2` | local Windows, Node, PGlite | full `npm test` (run 2, before `dev-tooling-guard.test.ts` existed) | 694 | 3 | 0 | `%TEMP%\suite2.log` (temporary). All 3 failures are the external-URL tests (network), not PPMS code. **Cause found 2026-11-29:** Node 24 allows only 250 ms per connection attempt (`net.getDefaultAutoSelectFamilyAttemptTimeout`); nimh.nih.gov answers over IPv4 in about 0.85-1.4 s and IPv6 is unreachable here, so the Node `fetch` aborts with ETIMEDOUT while `curl` waits. Raising the attempt timeout to 3000 ms, or disabling autoselection, makes `fetch` succeed (200 in about 0.9 s). Fixed at `f33a044`: unit tests inject `fetch` (same assertions, no network) and the live check is `npm run test:network` (11/11). |
| 2026-11-29 | `62169a2` | local Windows, Node, PGlite | `dev-tooling-guard.test.ts` in isolation (new, uncommitted at the time) | 5 | 0 | 0 | console output (not saved) |
| 2026-11-29 | `cca232b` | local Windows, Node, PGlite | `practice-overview.test.ts` in isolation | 3 | 0 | 0 | console output (not saved) |
| 2026-11-29 | `62169a2+` | local Windows, Node | final gates on the tree that became the documentation commit: `tsc --noEmit` clean; `eslint .` 0 errors / 2 warnings; `npm run build` OK with `/psychologist/practice`, `/patients`, `/settings`; `dev-tooling-guard.test.ts` + `practice-overview.test.ts` | 8 | 0 | 0 | console output (not saved) |
| 2026-11-29 | `f33a044` | local Windows, Node 24.15, PGlite; branch `integration/ppms-phase1`, tree clean | full `npm test` | 707 | 0 | 0 | `%TEMP%\gate_suite.log` (temporary); duration 136 s |
| 2026-11-29 | `f33a044` | local, same tree | `tsc --noEmit` clean; `eslint .` 0 errors / 2 warnings; `npm run build` OK (dashboard, patients, settings routes present); `npm run test:network` 11/11 official sources resolved (live internet) | - | 0 | 0 | console output (not saved) |
| 2026-11-29 | `f33a044+` | local | `docs:audit`, `docs:validate` (OK: 12 documents, 29 features, 11 decisions, 8 test runs, 7 migrations), `docs:report` | - | 0 | 0 | console output |
| 2026-11-29 | `f33a044` | local: PostgreSQL 18.6 (disposable `ppms_local_gov`), `next dev`, built-in browser, local mail sink | manual live run 2 (see below) | 9 | 0 | 0 | console/browser output (not saved) |
| 2026-11-30 | `6f70b2d` | local Windows, Node 24, PGlite; branch `integration/ppms-phase1`, tree clean | M14 S2 targeted: `availability-admin.test.ts` (authorization matrix, cross-psychologist isolation, validation and boundaries, audit and slot effects, conflict revalidation and staleness, booking-versus-closure race, audit-failure rollback, appointment-type integrity, structural guarantees) | 17 | 0 | 0 | console output (not saved) |
| 2026-11-30 | `6f70b2d` | local, PGlite | regression subset: all `src/lib/appointments/*.test.ts` (except `*.pg.test`), `src/lib/identity/*.test.ts`, `src/lib/notifications/*.test.ts`, `src/lib/practice/*.test.ts`; `tsc --noEmit` clean; ESLint clean on the new files | 567 | 0 | 0 | console output (not saved); not the full suite |
| 2026-11-30 | `ddb912b` | local Windows, Node 24, PGlite; branch `integration/ppms-phase1`, tree clean | M14 S1 targeted: `availability-migration.test.ts` (6) + `schema-verification.test.ts` (25) | 31 | 0 | 0 | console output (not saved) |
| 2026-11-30 | `ddb912b` | local, PGlite | regression: all `src/lib/appointments/*.test.ts` (except `*.pg.test`), `src/lib/identity/*.test.ts`, `src/lib/notifications/*.test.ts`, `src/lib/practice/*.test.ts` | 550 | 0 | 0 | console output (not saved); this is a subset, not the full suite |
| 2026-11-30 | `ddb912b` | local PostgreSQL 18.6, disposable `ppms_local_m14s1`; run on the working tree that was committed unchanged as `ddb912b` immediately afterwards | M14 S1 on real PostgreSQL: `migrate-local` (SCHEMA PASS); verification probe fails closed for 4 injected defects (dropped index, non-unique/non-partial index, dropped constraint, NOT VALID constraint) and passes when restored; down/up/up with data preserved; destructive `schema.pg.test.ts` | 9 | 0 | 0 | console output (not saved) |
| 2026-11-29 | `62169a2` | local: PostgreSQL 18.6 (disposable `ppms_local_final`), `next dev`, built-in browser, local mail sink | manual live checks (not automated) | 12 | 0 | 2 | console/browser output (not saved); steps in section below |

## M14 S2 mutation checks (manual, on a temporary copy of the source, restored afterwards; not an automated test)
- Accepting any acknowledgement token instead of the exact one: caught by 2 tests (conflict revalidation, stale acknowledgement).
- Removing the calendar lock call: caught by the structural test (a functional lock test needs real concurrent connections: stage S5).
- Writing the audit row outside the transaction: deadlocked PGlite's single connection (a hang, not a clean assertion failure), so the audit-rollback test is shown to pass with the correct code and a static assertion pins `db: tx`; a clean mutation demonstration needs real PostgreSQL (S5).
- A scoping mutation was not demonstrated cleanly (my edit of the source was not a faithful mutation); scoping is covered by the cross-psychologist tests passing and by every query in the service filtering on the caller's id.

## Manual live local run 2, 2026-11-29, commit `f33a044` (synthetic accounts, loopback only, cleaned up)
Passed (9): (1) booking by patient001 (`APT-...`, 2026-12-02 10:15); (2) the owner's HTML and RSC responses contain the appointment markers (baseline proving the probe works); (3) unauthenticated requests for the reference (HTML and RSC) redirect to login; (4) as patient002, the reference returns the denial page with zero markers (patient name/email, appointment type, time, date) in the HTML, a plain RSC fetch, a prefetch fetch and an RSC fetch with a router-state tree; (5) the denied RSC payload has exactly the same length as the payload for a nonexistent reference (no existence oracle); (6) the page title is the static layout title (no per-appointment metadata exists); (7) patient002's list and history do not contain the reference; (8) consumed-code reuse: a recovery code used to reset the psychologist password was rejected ("not valid") when re-submitted in a new recovery flow; (9) the new code in that flow was accepted. Database state after: first code CONSUMED (1 attempt), second CONSUMED (2 attempts).
Not run: a mutating Server Action called directly by the wrong user over HTTP (action ids are build-generated); covered at function level by `patient-isolation.test.ts` (15 operations).

## Manual live local run 1, 2026-11-29, commit `62169a2` (synthetic accounts, loopback only, all cleaned up)
Passed (12): psychologist recovery code delivered by real SMTP to the sink (6 digits, no link); expired code rejected; superseded code rejected; new code accepted and password reset;
confirmation email received without the password; psychologist login with the reset password; `/psychologist/practice`, `/patients`, `/settings` render with the correct data (1 pending, 1 patient);
nine failed logins → "Please wait" on attempt 9; patient with no practice cookie redirected from all 7 practice paths; patient booking created (`APT-…`); another patient denied the same reference (identical to a nonexistent reference); patient logout invalidates `/patient/account` and appointment pages.
Skipped (2): re-submitting an already-consumed code (now verified live in run 2); a **patient** session placed in the practice cookie (covered only by the 2026-11-21 acceptance run and unit tests).
Earlier: `docs/ppms/STAGING_ACCEPTANCE_REPORT.md` (2026-11-21, local PostgreSQL 18.6 + Mailpit).

## Coverage inventory (what test files exist, not results)
Test files: 62 under `src` (via `npm run docs:audit`). Areas with tests: identity and sessions, password hashing, OTP and recovery, MFA policy, rate limiting and Upstash, SMTP classification, edge middleware,
appointment booking/lifecycle/availability/concurrency/patient portal, notifications, staging seed, local guards, dev-tooling guard, practice overview, appointment form, Ask AI knowledge.
Not covered: browser end-to-end automation, HTTP-level API tests, cross-origin CSRF tests, load tests, accessibility audit, production HTTPS.

## Gates last observed
| Check | Last observed result | Commit |
|---|---|---|
| TypeScript | clean | `f33a044` |
| Lint | 0 errors, 2 warnings (project-wide) | `f33a044` |
| Production build | succeeded; PPMS routes present | `f33a044` |
| `npm run docs:validate` | OK (consistency only) | `f33a044` |
| `npm run test:network` | 11/11 sources resolved | `f33a044` |
