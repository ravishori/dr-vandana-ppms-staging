# QA test catalogue and test-ID conventions

The catalogue lists test cases by stable ID. It is the single place to see what is planned, what is automated and what was
actually run, with the exact commit SHA of every executed result. `npm run qa:validate` checks it.

## IDs
`TC-<AREA>-<nnn>` (three digits, never reused, never renumbered).

| Area | Meaning | File |
|---|---|---|
| `AVL` | M14 availability management | `test-cases/availability.md` |
| `PAT` | Patient management | `test-cases/patients.md` |
| `APT` | Practice appointment operations | `test-cases/appointments.md` |
| `NTF` | Appointment notifications and communication | `test-cases/notifications.md` |
| `OBS` | Error management and observability | `test-cases/observability.md` |
| `ENQ` | Enquiry and appointment-request modules A and B (design `ENQUIRY_MODULES_AB_TECHNICAL_DESIGN.md` section 10) | `test-cases/enquiry.md` |

Automated tests carry their ID at the start of the test title, for example `it("[TC-AVL-001] a booking racing ...")`.
A catalogue row marked `AUTOMATED` must name a test file that contains its ID.

## Row columns
`ID | Feature | Scenario | Persona | Type | Automation | Test file | Status | Result | SHA | Date`

- **Type**: FUNCTIONAL, AUTHORIZATION, MFA, DATA_PROTECTION, LIFECYCLE, INPUT_SAFETY, NOTIFICATION, DATABASE, CONCURRENCY, BROWSER, BACKUP, RELEASE.
- **Automation**: `AUTOMATED` (test exists), `PLANNED` (automation intended, nothing written), `MANUAL`.
- **Status**: `PLANNED` (nothing has been run), `EXECUTED` (run on a recorded commit).
- **Result / SHA / Date**: `-` while `PLANNED`. Once `EXECUTED`: `PASS` or `FAIL`, an existing commit SHA and an ISO date.

## Rules
1. A `PLANNED` case never shows a result, SHA or date. A planned case is not a passing case.
2. `TC-ENQ-*` cases describe functionality that does **not exist yet**. They stay `PLANNED` until the enquiry modules are
   implemented and the case has really been executed; the validator refuses `EXECUTED` for an ENQ case whose automation is not `AUTOMATED`.
3. Personas come from `src/lib/testing/personas.ts` (psychologist, staff, administrator, patient, anonymous submitter).
   Test credentials are generated per run (`src/lib/testing/credentials.ts`); none is committed.
4. Existing IDs are never changed. New cases take the next free number in their area.
5. Skipped tests are never recorded as executed. PostgreSQL-dependent cases are executed only with `APPOINTMENT_PG_URL` set to a
   disposable `ppms_local_*` database.

## PostgreSQL prerequisites for destructive tests
Files named `*.pg.test.ts` run only when `APPOINTMENT_PG_URL` points to a local disposable PostgreSQL (loopback host,
non-5432 port, database `ppms_local_<suffix>`) or to the exact GitHub Actions service container. Otherwise they report zero
tests, which is not a pass. See `src/lib/identity/destructive-test-guard.ts`.

## Local QA accounts
`npm run qa:seed`, `qa:credentials` and `qa:reset` manage synthetic accounts in a local disposable database. The generated password
is written only to the git-ignored `.qa-credentials.local.json` and is never printed.

## Real-PostgreSQL tests in CI
`npm run test:pg` (`scripts/run-pg-tests.mjs`) discovers every `*.pg.test.ts` under `src`, runs the files serially and fails when `APPOINTMENT_PG_URL` is unset, when no file is found, or when any file reports zero tests, a skip or a failure. The runner starts each file with an explicit TAP reporter and refuses output whose summary it cannot read. The CI job `appointment-pg-concurrency` runs it against the postgres:16 service container; the unit-test job runs `npm test` with `TEST_CONCURRENCY=4`, and its checkout fetches full history so `qa:validate` can verify recorded commit SHAs (a shallow clone fails loudly).

## Choosing how the unit tests run
`npm test` bounds parallel test files by free memory and CPUs (at most 4). `npm run test:serial` runs one file at a time; `TEST_CONCURRENCY=N npm test` (or `npm test -- --concurrency=N`) sets an exact number; `npm run test:unlimited` is Node's own default, which can exhaust memory on a busy machine (out-of-memory crashes are environmental, a real failure still fails the run).
