# QA-FOUNDATION-01 – audit report and implementation plan (APPROVED 2026-11-30, DEC-013; the PostgreSQL guard is done, `a4d93a2`; Q1-Q6 not started)

Baseline: branch `integration/ppms-phase1`, commit `e71dba7` (M14 S4 code exists in the working tree but is uncommitted and not part of this audit's baseline).
Scope of this document: read-only audit plus a plan. **No framework, script, dependency, test or production file was created or changed.** No credentials appear below.
Method: repository inspection with `grep`/`find`, reading the named files, and one read-only probe of Node's built-in coverage flag. Test counts below come from counting `it(` calls and are approximate (the runner's own totals are in `TESTING_QA_STATUS.md`).

## 1. Audit findings by item (EXISTS / PARTIAL / MISSING)

| # | Item | Status | Evidence and notes |
|---|---|---|---|
| 1 | Synthetic psychologist accounts | PARTIAL | In-memory worlds create one primary psychologist (`createBookingTestWorld`, `src/lib/appointments/test-support.ts`). A **second** psychologist is created by an `otherPsychologist` helper that is **copy-pasted** into at least 3 test files (`lifecycle.test.ts`, `availability-admin.test.ts`, `availability-admin-form.test.ts`, similar inline code in others). An **inactive** psychologist exists only as an inline `status: "SUSPENDED"` update in 2 files. Manual accounts: `psychologist001@example.invalid` from `scripts/seed-local-acceptance.ts` and `scripts/seed-staging.ts`. |
| 2 | Synthetic patient accounts | PARTIAL | `patientA` / `patientB` in `BookingTestWorld`; `patient001`, `patient002` from the two seed scripts. Helpers: `registerUnverifiedPatient` (used by 1 test file), `activateTestPatient` (4 files). No named personas for: multiple appointments, none, cancelled, pending reschedule, completed, unverified, inactive: each test builds these inline through lifecycle calls. |
| 3 | Seed scripts and fixture factories | EXISTS (fragmented) | `seedTestPracticeConfiguration` + `fixtures.ts` (hours, type, rules), `createIdentityTestWorld` (`src/lib/identity/test-harness.ts`), `createAvailabilityTestWorld`, `createBookingTestWorld`, `insertTestAppointment`, `insertTestException`, `updateTestBookingWindow`; scripts `seed-local-acceptance.ts`, `seed-staging.ts`, `provision-identity-user.ts`; library `provision-synthetic-patient.ts`. |
| 4 | Login credentials / auth helpers | PARTIAL | Automated tests create sessions programmatically (`createSession` + `readSession` + `loadPrincipal`; repeated inline). Manual QA passwords come from environment variables at seed time (good). **Plaintext literal password `correct-horse-battery` is committed in 18 test files** (synthetic, only ever used against in-memory databases, but it contradicts "no plaintext passwords in Git"). |
| 5 | Database reset and cleanup | PARTIAL | Strong for automated tests: every world is a fresh in-process PGlite database. The 4 `*.pg.test.ts` files run `DROP SCHEMA public CASCADE` on whatever `APPOINTMENT_PG_URL` points to (**no guard that it is a disposable database**). Manual QA: `migrate-local.ts` and the seed scripts are not re-runnable on a used database, and there is **no reset command**; the throwaway-cluster recipe is only in `docs/ppms/ZERO_COST_DEVELOPMENT.md`. |
| 6 | Unit tests and coverage | PARTIAL | About 63 test files, roughly 680 `it()` calls (identity 26 files/283, appointments 20/196, ai 10/104, notifications 5/34, data 2/28, lib 2/23, practice 1/7; latest full run 707 passing at `f33a044`). **Coverage has never been measured.** Node 24's built-in `--experimental-test-coverage` works here at zero cost (probed on one small file only; that file's percentages are not a project figure). |
| 7 | Integration and PostgreSQL infrastructure | PARTIAL | PGlite worlds serve as integration tests. 4 PostgreSQL files (10 tests: `booking.pg` 2, `lifecycle.pg` 4, `schema.pg` 2, `dispatcher.pg` 2) run only in the CI job `appointment-pg-concurrency` (postgres:16) or manually against a local database. **Run without the environment variable they report `tests 0, skipped 0`: they are invisible in local totals**, so "707 passed, 0 skipped" never includes them. |
| 8 | Browser and E2E | MISSING | No Playwright/Cypress/Selenium, no runner config, no E2E directory. Browser verification so far was manual, through the built-in browser pane (evidence in `docs/project-control/evidence/`). `scripts/smoke-*.ts` target the legacy enquiry form and rate-limit smoke tests, not PPMS flows. |
| 9 | Authorization, privacy and security tests | EXISTS | About 24 files (e.g. `appointment-access-safeguards`, `patient-isolation`, `patient-auth-safeguards`, `psychologist-auth-safeguards`, `phase1-safeguards`, `edge-protection`, `rate-limit-*`, `upstash-hardening`, `mfa-*`, `notification-safeguards`, `dev-tooling-guard`, target guards). Not grouped, so they cannot be run as "the security suite". |
| 10 | Reports and traceability | PARTIAL | `TESTING_QA_STATUS.md` records runs (date, SHA, counts); the feature register cites evidence files. **No test IDs, no test-case catalogue, no feature-to-test mapping, no requirement IDs.** The checklist `docs/ppms/STAGING_ACCEPTANCE_CHECKLIST.md` mentions `scripts/provision-synthetic-patient.ts`, which **does not exist** (only the library and its test do). |

## 2. Risks found
1. Literal password committed in 18 files (synthetic but contrary to policy).
2. `*.pg.test.ts` are destructive and unguarded; running them against a non-disposable database would drop its schema.
3. PostgreSQL tests are invisible in local totals; coverage unknown; no E2E.
4. Persona set is ad hoc and duplicated; isolation tests rebuild the same second psychologist each time.
5. A documented script that does not exist (`provision-synthetic-patient.ts`).
6. No manual-QA reset path, so manual accounts drift.

## 3. Reuse list (do not duplicate)
`createIdentityTestWorld`, `createBookingTestWorld`, `seedTestPracticeConfiguration`, `fixtures.ts`, `insertTestAppointment`/`insertTestException`, `provisionPrivilegedUser`, the registration and verification flow used by `seed-local-acceptance.ts`, `provision-synthetic-patient.ts`, `assertLocalDisposableTarget` and `migrate-local.ts`, `scripts/docs-governance.mjs` (extend its validator), Node's built-in test runner and coverage, PGlite, the existing CI jobs, `TESTING_QA_STATUS.md` and the feature register.

## 4. Proposed design

### 4.1 Personas (`src/lib/testing/`, deterministic, in-memory by default)
Psychologists: `primary` (active, full config), `second` (active, own config and clients), `inactive` (status suspended), `recovery` (for password-reset scenarios), `mfa` (account used with `PSYCHOLOGIST_MFA_MODE=required` tests).
Patients (each owned by a named psychologist; deterministic addresses on the reserved `.invalid` domain): `standard`, `multiple` (pending, confirmed and future appointments), `none`, `cancelled`, `pendingReschedule`, `completed` (completed and no-show history), `unverified`, `inactive`.
Factories: `createQaWorld({ personas })` composes the existing world builders; `createPsychologistPersona`, `createPatientPersona`, `loginAs(world, persona)` (programmatic principal, no password), plus assertion helper `assertNoLeak(results, otherPersonas)` for isolation tests. Clock stays deterministic (`advanceMs`).

### 4.2 Credentials
- Automated tests: passwords generated per run (`randomBytes`), kept only in memory; the committed literal is removed from the 18 files except where a test deliberately needs a weak or known value (named and commented as such).
- Manual QA (local only): `npm run qa:seed`, `qa:reset`, `qa:credentials`, guarded like `seed-local-acceptance.ts` (loopback, non-5432, `ppms_local_*`, `APP_ENVIRONMENT=local`). Passwords are generated at seed time and written **only** to a git-ignored local file (never printed, never committed); `qa:credentials` prints persona, role and email and says where the password file is. Roles stay separate (psychologist personas cannot sign in on the patient portal and vice versa; already enforced by the app).
- No real address, no production credential, no shared password across roles.

### 4.3 Reset and cleanup
Automated: unchanged (fresh PGlite). PostgreSQL tests: add a guard that refuses any URL that is not a `ppms_local_*`/CI throwaway database before `DROP SCHEMA`. Manual: `qa:reset` drops and recreates the disposable database, migrates and reseeds, and refuses everything else.

### 4.4 Test-case catalogue and traceability (`docs/qa/`)
- Layout: `docs/qa/README.md` (how to use), `docs/qa/test-cases/<module>.md` (one table per module), `docs/qa/personas.md`, `docs/qa/traceability.md` (generated), `docs/qa/runs/` (dated run reports), `docs/qa/test-groups.json` (maps test files to groups).
- Case fields: ID `TC-<MODULE>-<NNN>`, feature ID (from the register), scenario and objective, preconditions, persona, steps, expected result, actual result, type (unit, integration, server action, functional, E2E, security, regression, database/migration, concurrency, performance, accessibility), automation status (`AUTOMATED`, `MANUAL`, `PLANNED`), evidence reference, last execution SHA and date.
- Automated cases are tied to code by putting the ID in the test title (`it("[TC-AVAIL-012] ...")`, a title change only, no behaviour change). The validator checks the ID exists in a test file, that IDs are unique, that features exist, and that SHAs exist in git.
- Traceability: requirement -> feature (register ID) -> test case -> test file/name -> last run. Rule added to `docs:validate`: any feature with a `TESTED_LOCAL` or higher TEST status needs at least one catalogue case with a recorded execution. Requirement IDs need an owner-confirmed source; `docs/BRD-extract.txt` exists but was **not reviewed** in this audit.
- Initial content: script-generated skeleton from existing test names (marked AUTOMATED, not-yet-executed-by-catalogue) plus hand-written MANUAL/E2E cases for the M14 S3/S4 flows already verified in the browser. Nothing is marked executed unless an actual run recorded it.

### 4.5 Commands and quality gates (no new dependency)
`test:unit`, `test:integration` (PGlite worlds), `test:security`, `test:pg` (needs a disposable PostgreSQL; guarded), `test:regression` (full suite plus a visible count of PostgreSQL tests that were not run), `test:coverage` (Node built-in coverage with the lcov reporter, output git-ignored, measured figures recorded with date and SHA, never estimated), `test:e2e` (see decision 2). Groups come from `docs/qa/test-groups.json`. The JUnit/spec reporters built into Node feed the run reports.
Performance: Node micro-benchmarks for slot generation and the next-available-days scan (timings and query counts recorded, no load tool). Accessibility: the programmatic audit used during S3 saved as a reusable script run in the browser pane; axe-core is optional (free but a new dependency; decision 2).

### 4.6 Coordination with the existing documents
`docs/qa/` holds cases, personas and run reports only. `PROJECT_FEATURE_REGISTER.md` keeps feature status and cites catalogue IDs in Evidence; `TESTING_QA_STATUS.md` keeps the dated run log and links the generated run reports. No status is duplicated.

## 5. Stages (each ends with targeted tests, documentation update and a local commit; push only to `staging`)
| Stage | Work | Exit evidence |
|---|---|---|
| Q1 | `src/lib/testing/` personas and factories reusing existing builders; tests for the factories; duplicated helpers moved there (separate commit, no behaviour change) | factory tests, full regression unchanged |
| Q2 | Credentials: generated per-run passwords replace the literal; `qa:seed`, `qa:reset`, `qa:credentials`; `.gitignore` entry; guard on `*.pg.test.ts`; fix the missing-script documentation | guard tests, `gitleaks` clean, live local seed/reset on a disposable cluster |
| Q3 | Catalogue, traceability, validator extension, initial skeleton import | `docs:validate` rules demonstrated failing on injected defects |
| Q4 | Test groups, commands, coverage run (measured), PostgreSQL visibility | recorded command outputs with SHA |
| Q5 | E2E, accessibility and performance starter set (per decision 2) | recorded runs and evidence |
| Q6 | `docs/qa/` finalised, register and `TESTING_QA_STATUS.md` integration, CI wiring, full quality gates | gate results with exact SHA |

## 6. Decisions requested
1. Credentials for manual QA: git-ignored local file generated at seed time (recommended) or a developer-supplied environment variable.
2. E2E tooling: keep browser-pane scripted checklists (zero new dependency, not runnable in CI) or add Playwright (free, but a dependency plus a browser download that needs your approval); same question for axe-core.
3. Allow test-ID prefixes in the titles of existing tests.
4. Allow moving the duplicated `otherPsychologist`/setup helpers into shared test support.
5. Allow adding the disposable-database guard to the existing `*.pg.test.ts` files.
6. Allow CI to run the grouped commands and publish coverage output as a build artifact.
7. Confirm the source of requirement IDs (the BRD extract, or the feature register only).
8. Sequencing of M14 S4 (see below).

## 7. M14 S4 coordination
S4 code is written and passes its own tests (16 new tests; build succeeds) but is **uncommitted**, and its browser, keyboard and accessibility checks are still to do. Recommendation: finish and commit S4 with the existing accounts and scripts first (it does not depend on the framework), then build Q1-Q6 and import S1-S4 cases into the catalogue retroactively, all before S5/S6. Alternative: hold S4 uncommitted until Q2 gives better manual accounts.
