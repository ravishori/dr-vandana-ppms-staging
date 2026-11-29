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
| 2026-11-29 | `62169a2` | local Windows, Node, PGlite, machine under load | full `npm test` (run 1) | 678 | 4 | 0 | `%TEMP%\suite.log` (temporary). Failures: 2 external-URL tests (nimh.nih.gov unreachable from Node `fetch`) and `staging-seed.test.ts` failed as a whole file under load (it passes in isolation: 48/48). 682 tests counted because that file's tests were not counted. |
| 2026-11-29 | `62169a2` | local Windows, Node, PGlite | full `npm test` (run 2, before `dev-tooling-guard.test.ts` existed) | 694 | 3 | 0 | `%TEMP%\suite2.log` (temporary). All 3 failures are the external-URL tests (network), not PPMS code. |
| 2026-11-29 | `62169a2` | local Windows, Node, PGlite | `dev-tooling-guard.test.ts` in isolation (new, uncommitted at the time) | 5 | 0 | 0 | console output (not saved) |
| 2026-11-29 | `cca232b` | local Windows, Node, PGlite | `practice-overview.test.ts` in isolation | 3 | 0 | 0 | console output (not saved) |
| 2026-11-29 | `62169a2+` | local Windows, Node | final gates on the tree that became the documentation commit: `tsc --noEmit` clean; `eslint .` 0 errors / 2 warnings; `npm run build` OK with `/psychologist/practice`, `/patients`, `/settings`; `dev-tooling-guard.test.ts` + `practice-overview.test.ts` | 8 | 0 | 0 | console output (not saved) |
| 2026-11-29 | `62169a2` | local: PostgreSQL 18.6 (disposable `ppms_local_final`), `next dev`, built-in browser, local mail sink | manual live checks (not automated) | 12 | 0 | 2 | console/browser output (not saved); steps in section below |

## Manual live local run, 2026-11-29 (synthetic accounts, loopback only, all cleaned up)
Passed (12): psychologist recovery code delivered by real SMTP to the sink (6 digits, no link); expired code rejected; superseded code rejected; new code accepted and password reset;
confirmation email received without the password; psychologist login with the reset password; `/psychologist/practice`, `/patients`, `/settings` render with the correct data (1 pending, 1 patient);
nine failed logins → "Please wait" on attempt 9; patient with no practice cookie redirected from all 7 practice paths; patient booking created (`APT-…`); another patient denied the same reference (identical to a nonexistent reference); patient logout invalidates `/patient/account` and appointment pages.
Skipped (2): re-submitting an already-consumed code (only the database state `CONSUMED` and unit tests cover it); a **patient** session placed in the practice cookie (covered only by the 2026-11-21 acceptance run and unit tests).
Earlier: `docs/ppms/STAGING_ACCEPTANCE_REPORT.md` (2026-11-21, local PostgreSQL 18.6 + Mailpit).

## Coverage inventory (what test files exist, not results)
Test files: 61 under `src` (via `npm run docs:audit`). Areas with tests: identity and sessions, password hashing, OTP and recovery, MFA policy, rate limiting and Upstash, SMTP classification, edge middleware,
appointment booking/lifecycle/availability/concurrency/patient portal, notifications, staging seed, local guards, dev-tooling guard, practice overview, appointment form, Ask AI knowledge.
Not covered: browser end-to-end automation, HTTP-level API tests, cross-origin CSRF tests, load tests, accessibility audit, production HTTPS.

## Gates last observed
| Check | Last observed result | Commit |
|---|---|---|
| TypeScript | clean | `62169a2+` |
| Lint | 0 errors, 2 warnings (project-wide) | `62169a2+` |
| Production build | succeeded; PPMS routes present | `62169a2+` |
| `npm run docs:validate` | see the latest entry in `CHANGELOG.md` | – |
