# Development Task 0 – prerequisites completion and gate report

Date: 2026-11-30. Branch `integration/ppms-phase1`. Baseline `fe0b581` (see `PREREQUISITES_AUDIT_2026-11-30.md`). Code commits: `4e33ab0` (S5), `568d8c5` (runner), `735292b` (Q1/Q2), `50b77c1` (Q3); this report and the register updates follow in a documentation-only commit. No enquiry functionality, no migration, no production or staging change.

## Gate decision
S5, S6, Q1, Q2 and Q3 are implemented, verifiable and documented. **Modules A and B have not been started** and need explicit owner approval. Two caveats the owner should weigh are listed under "Open items".

## Task A – S5 (M14 real-PostgreSQL concurrency tests)
`src/lib/appointments/availability-admin.pg.test.ts`: 7 tests on two independent PostgreSQL connections (catalogue `TC-AVL-001..007`): booking racing a full-day closure (8 jittered rounds); two saves of the same hours revision (one wins, one stale); concurrent identical closures (one row); the calendar lock really held by another connection blocks both configuration writes and bookings but not another psychologist; a failed audit write rolls the change back (DB trigger); a stale preview refused at save time; settings revision advances. Each test builds its own psychologist, practice and patient, so there is no shared mutable state and no order dependence. The destructive-test guard refuses anything but a disposable local database. No schema change.
Result: 7/7 on three consecutive runs; all five `*.pg.test.ts` files together 13/13 (PostgreSQL 18.6, `ppms_local_s5`). Mutation checks: removing the lock, the stale-revision check, the audit call, or both duplicate checks each made tests fail; two equivalent mutants survived (explained in `TESTING_QA_STATUS.md`). Source was restored byte-identical after each mutation.

## Task B – S6 (quality gates, exact commands and results)
| Commit | Command | Exit | Result |
|---|---|---|---|
| `568d8c5` | `npm test` run 1 | 1 | 751/752; one file crashed (V8 out-of-memory) |
| `568d8c5` | `npm test` runs 2, 3 | 0, 0 | 782/782 each |
| `568d8c5` | `TEST_CONCURRENCY=4 npm test` ×2 | 0, 0 | 782/782 each |
| `50b77c1` | `npm test` (default) | **1** | 752 passed, **5 failed** of 757: five files lost to V8 out-of-memory crashes (known parallel-run flake; not a code failure but the gate did not pass) |
| `50b77c1` | `TEST_CONCURRENCY=4 npm test` ×2 | 0, 0 | 791/791 each (0 skipped) |
| `50b77c1` | `*.pg.test.ts` (5 files) serial on disposable PostgreSQL | 0 | 13/13, 0 skipped |
| `50b77c1` | `npm test` with `APPOINTMENT_PG_URL` set (parallel) | 1 | 6 failures: the PG files interfere when run in parallel against one shared database, plus OOM. PG files must be run serially |
| `50b77c1` | `npm run typecheck` | 0 | clean |
| `50b77c1` | `npm run lint` | 0 | 0 errors, 2 warnings (both pre-existing) |
| `50b77c1` | `npm run build` | 0 | succeeded |
| `50b77c1` | `npm run docs:audit`, `docs:validate`, `qa:validate`, `test:network` | 0 each | OK |

I did not weaken or skip any test. The default parallel runner is not reliably green on this machine; it is green with `TEST_CONCURRENCY=4`.

## Task C – Q1 (personas and factories)
`src/lib/testing/personas.ts` and `factories.ts`: psychologist (primary, second), `staff`, `administrator`, patients, and an anonymous public-submitter helper (`principal: null`, documentation-range IPs, empty honeypot, fresh idempotency keys); `createQaWorld()` composes the booking world plus staff and administrator. `src/lib/testing/personas.test.ts` (5 tests) encodes the real permission boundaries: STAFF has no permissions and is refused practice configuration; administrator (SUPER_ADMIN) has practice permissions but no clinical permission and is not a calendar owner; anonymous is refused; a second psychologist has an isolated practice. The three duplicated second-psychologist helpers now use the shared factory with unchanged behaviour (tests still pass).

## Task D – Q2 (generated credentials)
`src/lib/testing/credentials.ts` derives passwords with HMAC-SHA-256 from a per-process random seed (optionally `QA_TEST_SEED`, at least 32 characters), satisfying the real password policy. The retired literal was removed from 17 test files and `test-support.ts`; `no-committed-credentials.test.ts` fails if it reappears under `src` or `scripts`. Auth coverage is unchanged. New commands: `npm run qa:seed` (guarded local seeding with a freshly generated password), `qa:credentials` (shows accounts, never the password), `qa:reset` (removes the credentials file). The password goes only to the git-ignored `.qa-credentials.local.json` (owner-only permissions). Verified live against disposable database `ppms_local_q2`: seeded one psychologist and two patients, credentials file created and ignored by git, then removed. The doc reference to the non-existent `scripts/provision-synthetic-patient.ts` now points to `qa:seed`.

## Task E – Q3 (catalogue and IDs)
`docs/qa/README.md` defines `TC-<AREA>-<nnn>` IDs, columns, statuses and rules. `TC-AVL-001..007` are the executed S5 cases (SHA `4e33ab0`, 2026-11-30), tagged in the test titles. `TC-ENQ-001..043` cover every row of design section 10 and are all `PLANNED` with no result, SHA or date. `scripts/qa-catalogue.mjs` (`npm run qa:validate`) enforces unique IDs, valid enums, planned cases without results, executed cases with an existing commit SHA and ISO date, ENQ cases never executed without an automated test, and that an `AUTOMATED` case's test file contains its ID. Negative checks were run (executed ENQ case refused; planned case with a result refused).

## Changed-file inventory (`fe0b581..HEAD` before this documentation commit)
34 files, +1054/−84: new `src/lib/testing/*` (5), `availability-admin.pg.test.ts`, `scripts/qa.ts`, `scripts/qa-catalogue.mjs`, `docs/qa/*` (3), `PREREQUISITES_AUDIT`; modified runner, `test-support.ts`, 17 test files (credential literal), `package.json` (4 scripts), `.gitignore`, the staging checklist. Documentation commit adds this report and updates the register, status, changelog, roadmap and M14 plan.

## Migration inventory
None added. `drizzle/` still ends at `0008_availability_constraints`; `0009`/`0010` do not exist.

## Open items and recommendations
1. **Parallel-run reliability**: the default `npm test` hits out-of-memory crashes intermittently (one of three runs at `568d8c5`, once at `50b77c1`). Use `TEST_CONCURRENCY=4` for gates until QA-Foundation Q4 fixes it.
2. **PG tests are not in the default run and not in CI yet** (Q4/Q5); they must be run serially against a disposable database.
3. `qa:reset` does not clear data; recreate the disposable database to reset it.
4. Retention periods and legal review for Modules A and B remain owner and legal decisions in the design document.
5. The two lint warnings are pre-existing.

## Environment notes
Disposable PostgreSQL 18.6 cluster in the scratchpad (port 18919) and databases `ppms_local_s5`, `ppms_local_q2` are local and are stopped and deleted after this report.
