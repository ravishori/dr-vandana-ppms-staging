# Stage 1 security remediation and verification report

Scope: remediation of `STAGE1_INDEPENDENT_SECURITY_AUDIT.md` (not modified) and the listed pre-real-data findings. Security remediation, regression tests, migration safety, CI coverage and documentation only. **Stage 2 was not started; no enquiry functionality was added; enquiry storage stays disabled by default.** The audit mentions a "subsequent source-level review" that was not supplied; this report covers only the findings in the audit report and the task text.

## 1. Starting point and final state
| Item | Value |
|---|---|
| Starting branch / commit | `feature/enquiry-stage1-db-foundation` at `ee8da71` (clean apart from the untracked audit report) |
| Remediation branch | `fix/enquiry-stage1-security-remediation` (private; pushed to the `staging` remote only) |
| First commit on the branch | `94a2342` adds the audit report byte-for-byte unchanged |
| Code commits | `44aae8d` (remediation), `bc23ad9` (fix found by an existing safeguard test, plus documentation) |
| Commit the gates ran on | `bc23ad9` |
| Final commit | stated in the final response (documentation and evidence commit on top of `bc23ad9`) |

## 2. Remediation matrix
Status words: RESOLVED (fixed and covered by a passing test), PARTIALLY RESOLVED (mechanism done, remainder named), BLOCKED - OWNER DECISION REQUIRED, NOT CHANGED (reason given).

| ID | Precise risk | Affected code and objects | Correction | Regression test (catalogue) | Status and residual risk |
|---|---|---|---|---|---|
| S1-01 | A note could be swapped with another activity of the same parent undetected | `crypto.ts` `aad()`, `FieldBinding`, `test-support.ts` | AAD now includes the row's own UUID (required for `enquiry_activities`, forbidden elsewhere) and table names are validated | `crypto.test.ts` TC-ENQ-058 (enquiry and request activities, cross-parent, cross-table, invalid ids) | RESOLVED. Residual: replay of an older valid ciphertext of the same record and column (no revision in AAD); the application must create the activity UUID before encrypting |
| S1-02 | Keyring exposed raw key bytes to `JSON.stringify`/`inspect` | `config.ts` | `EnquiryKeyring` class with private fields and `KeyObject`s; fixed-label `toJSON`/`toString`/`inspect` | `config.test.ts` TC-ENQ-059 (10 serialisation forms, hex/base64/byte-array/Buffer-JSON, errors) | RESOLVED. Residual: in-process code can still use a key via the ring; heap dumps |
| S1-03 | MFA separation relied on an optional argument nobody passed and ignored base64 | `config.ts`, `identity/crypto.ts` (`tryDecodeMfaKey` export only) | Loader reads `MFA_ENCRYPTION_KEY` from the same environment and decodes it with the MFA cipher's own rules; key decoder accepts hex and canonical standard/URL-safe base64 | `config.test.ts` TC-ENQ-060 (hex and standard-base64 MFA key against data, blind and versioned blind keys) | RESOLVED. Residual: other secrets (for example the session secret) are not compared. MFA format and key untouched (a test asserts the `v1.` format) |
| S1-04 | No central or startup validation | new `runtime.ts`; `validate-server-config.ts` | Cached fail-closed `validateEnquiryConfigAtStartup()` called from the real startup validator; `openEnquiryStorage()` requires valid config and the enquiry schema | `runtime.test.ts` TC-ENQ-061 | RESOLVED at code level. Residual: no feature code calls `openEnquiryStorage` yet; the schema check is cached per process |
| S1-05 | `TRUNCATE` bypassed append-only; no controlled retention path | 0009 triggers `*_no_truncate`, `enquiry_activities_immutable`, `enquiry_activity_redact_note`, privileges | Statement-level TRUNCATE triggers on the three record tables, `REVOKE TRUNCATE FROM PUBLIC`, one audited redaction exception (active SUPER_ADMIN, note content only, audit row written by the trigger), redaction function SECURITY DEFINER with fixed search path and no PUBLIC execute | PGlite TC-ENQ-062; real PostgreSQL TC-ENQ-063 (UPDATE, DELETE, TRUNCATE incl. CASCADE, restricted application role, redaction) | RESOLVED for TRUNCATE and UPDATE/DELETE. BLOCKED - OWNER DECISION REQUIRED: retention periods, whether redaction or physical deletion, who may run redaction, the retention role. Residual: table owner or superuser can still disable triggers or change privileges (verification detects it); a direct session that sets the redaction setting can only null note content and is audited |
| S1-06 | Trigger re-checked the confirmer on every update; blocked later writes | 0009 `appointment_requests_confirmation_guard` | Authorises when a request becomes CONFIRMED or the confirmer or time changes (also when set on a closed row), not on unrelated updates; rows locked `FOR SHARE` | `schema.test.ts` TC-ENQ-064; `schema.pg.test.ts` (real PostgreSQL) | RESOLVED. A bug in my first correction (confirmer change on a CLOSED row was unchecked) was found by my own test and fixed |
| S1-07 | Assignees and actors could be any user | 0009 `enquiry_record_guard`, `enquiry_activities_actor_guard` | Active STAFF, SUPER_ADMIN or PSYCHOLOGIST required when assigned or recorded; existing assignments do not block unrelated updates | TC-ENQ-065 | RESOLVED. Residual: later role removal is not re-checked |
| S1-08 | Single unversioned blind key; no rotation mechanism | `config.ts`, `crypto.ts`, 0009 `bidx_key_version` | `ENQUIRY_BLIND_INDEX_KEYS` + `_CURRENT` (or the single key as version 1), per-row version, dual-version lookup helpers | `crypto.test.ts` TC-ENQ-066; `config.test.ts` | PARTIALLY RESOLVED. The re-index job is not built (later stage). BLOCKED - OWNER DECISION REQUIRED: custody of the blind key; a leaked key allows offline enumeration of mobile numbers |
| S1-09 | PostgreSQL tests not in CI; silent skips | `scripts/run-pg-tests.mjs`, `scripts/lib/pg-test-runner.mjs`, `ci.yml`, `package.json` | `npm run test:pg` discovers every `*.pg.test.ts`, runs serially, fails on missing URL, no files, zero tests, skips or failures; CI runs it and runs `npm test` with `TEST_CONCURRENCY=4`; `qa:validate` added to CI | `pg-runner.test.ts` TC-ENQ-073; `test:pg` run: 6 files, 23 tests | RESOLVED in the repository. NOT VERIFIED on GitHub Actions (no CI run was performed). The service container is PostgreSQL 16; local runs used 18.6 |
| S1-10 | Non-canonical base64url accepted | `crypto.ts` `canonical()` | Parts must re-encode to the identical string | TC-ENQ-067 (every alternative last character of tag, IV and ciphertext) | RESOLVED |
| S1-11 | `key_version` column not tied to ciphertext | 0009 `*_key_version_match_check`, `*_required_key_version_check` | CHECKs equate every envelope's version with the row version (activities: version present exactly with a note) | TC-ENQ-068 | RESOLVED |
| S1-12 | No transition rules or timestamp consistency | 0009 `enquiry_transition_allowed`, `enquiry_record_guard`, timestamp CHECKs | Immutable identifiers, transition rules, monotonic timestamps, `closed_at` exactly when CLOSED, confirmation fields only after confirmation states | TC-ENQ-069 | RESOLVED as implemented. BLOCKED - OWNER DECISION REQUIRED: the transition rules are my proposal (enquiry CLOSED terminal; confirmed request only to RESCHEDULED, CANCELLED, CLOSED; CANCELLED and CLOSED terminal) and need the owner's confirmation |
| S1-13 | Runner applied every migration; down file risk; flag semantics | `db.ts` manifest and `runnerOwners`, `migrate-identity.ts`, `migrate-local.ts`, 0009 down | Explicit manifest with owners; runners apply identity and appointments only, enquiry only with `MIGRATE_ENQUIRY=true`, then verified; guards unchanged; no script runs a down file; down file keeps its warning | `migration-manifest.test.ts` TC-ENQ-070; real PostgreSQL runner-scope test | RESOLVED. Behaviour change to note: a default `db:migrate` no longer creates the enquiry tables. 0009 was corrected in place because it had only been applied to disposable databases (see section 5) |
| S1-14 | Default parallel run runs out of memory | none | Not changed (out of scope); CI now caps concurrency | - | NOT CHANGED. Reported honestly in section 6 |
| S1-15 | Idempotency replay could reveal another submitter's reference | `crypto.ts`, 0009 `request_fingerprint` | Stored fingerprint (HMAC under the blind key, distinct label); `evaluateIdempotentReplay` returns NEW, REPLAY or CONFLICT | TC-ENQ-071 | RESOLVED as a helper and column. Residual: no caller yet; reuses the blind-index key under a distinct label rather than a separate key |
| S1-16 | Email normalisation limits | `normalize.ts` | Documented only | - | NOT CHANGED (informational) |
| S1-17 | Invalid flag value silently disabled storage | `config.ts` | Only `true`, `false` or unset accepted; anything else throws and stops startup | `config.test.ts`, `runtime.test.ts` TC-ENQ-061 | RESOLVED |
| S1-18 | Trigger bypass, privileges, races | `schema-verification.ts` (new, enquiry), 0009 | Verification checks trigger definitions, enabled state, functions (including SECURITY DEFINER and search path) and PUBLIC privileges; user rows locked `FOR SHARE` | TC-ENQ-072; real PostgreSQL | PARTIALLY RESOLVED. A role that owns the tables or is a superuser can still disable triggers or change privileges; the application must not connect as the owner (deployment decision) |
| S1-19 | Allow-list and hash file governance | `.gitleaksignore`, `migration-hashes.json` | Hash file now also pins 0009 | TC-ENQ-057 | NOT CHANGED beyond pinning. The unrelated public branch on `origin` was not touched |
| S1-20 | Key custody deferred | - | - | - | BLOCKED - OWNER DECISION REQUIRED (see section 11) |

## 3. Files changed (`ee8da71..bc23ad9`; 34 files, +2399/-609; the evidence commit adds this report and register updates)
Added: `STAGE1_INDEPENDENT_SECURITY_AUDIT.md` (unchanged content), `scripts/lib/pg-test-runner.mjs`, `scripts/run-pg-tests.mjs`, `src/lib/enquiry/{config.test,runtime,runtime.test,schema-verification}.ts`, `src/lib/identity/migration-manifest.test.ts`, `src/lib/testing/pg-runner.test.ts`.
Modified: `.env.example`, `.github/workflows/ci.yml`, `package.json`, `docs/project-control/{DATABASE_STATUS,ENQUIRY_ENCRYPTION_ARCHITECTURE,ENQUIRY_INTAKE_ASSESSMENT,ENQUIRY_MODULES_AB_TECHNICAL_DESIGN}.md`, `docs/qa/README.md`, `docs/qa/test-cases/enquiry.md`, `drizzle/0009_enquiry_core.sql` and `.down.sql`, `scripts/{migrate-identity,migrate-local,verify-production-schema}.ts`, `src/config/validate-server-config.ts`, `src/lib/enquiry/{config,crypto,crypto.test,migration-hashes.json,schema.pg.test,schema.test,test-support}`, `src/lib/identity/crypto.ts` (adds the read-only `tryDecodeMfaKey`; cipher unchanged), `src/lib/identity/db.ts` (manifest, owners), `src/lib/identity/schema-verification.ts` (returned to its pre-Stage-1 content; enquiry verification moved to the enquiry module).

## 4. Tests added and executed
New or rewritten suites: `crypto.test.ts`, `config.test.ts`, `runtime.test.ts`, `schema.test.ts` (23), `schema.pg.test.ts` (10), `migration-manifest.test.ts` (4), `pg-runner.test.ts` (4). Catalogue: `TC-ENQ-058` to `TC-ENQ-073` added; `TC-ENQ-044..057` re-executed; 37 executed, 43 planned (the original acceptance cases `TC-ENQ-001..043` stay PLANNED).

Commands run on `bc23ad9` (exit codes):
| Command | Exit | Result |
|---|---|---|
| `npm run typecheck` | 0 | clean |
| `npm run lint` | 0 | 0 errors, 2 pre-existing warnings |
| `npm run build` | 0 | succeeded |
| `npm run docs:audit`, `docs:validate`, `qa:validate` | 0 each | OK; `qa:validate` 80 cases |
| `npm run test:network` | 0 | 11/11 sources |
| `TEST_CONCURRENCY=4 npm test` ×2 | 0, 0 | 881/881 each, 0 skipped, no out-of-memory crash |
| `TEST_CONCURRENCY=1 npm test` | 0 | 881/881 |
| `npm run test:pg` (disposable PostgreSQL 18.6) | 0 | 6 files, 23 tests, 0 skipped, 0 failed |
| default parallel `npm test` (reported separately) | **1** | 652 passed, 27 failed of 679; 36 out-of-memory messages; known flake, not fixed |
| secret scan (gitleaks) on `ee8da71..HEAD` | - | no leaks; whole-history scan reports 16 pre-existing fixture/placeholder findings in older files, none new |

A first full run at `44aae8d` failed one existing safeguard test (a source file other than a guarded `*.pg.test.ts` read `process.env.APPOINTMENT_PG_URL`); the new runner script was corrected and the whole matrix above was re-run on `bc23ad9`. The PostgreSQL files passed at `44aae8d` as well.

## 5. Migration and PostgreSQL evidence
- PostgreSQL 18.6, local disposable cluster (port 18919), database `ppms_local_remediation`, created for this task and dropped afterwards. Tests executed (all passing): `availability-admin.pg.test.ts` 7, `booking.pg.test.ts` 1, `lifecycle.pg.test.ts` 3, `enquiry/schema.pg.test.ts` 10, `identity/schema.pg.test.ts` 1, `dispatcher.pg.test.ts` 1.
- The enquiry PostgreSQL test applies all migrations, runs base and enquiry schema verification (PASS, no `NOT VALID` constraint, 8 enabled triggers), exercises constraints and guards, attempts UPDATE, DELETE and TRUNCATE (also `CASCADE`), exercises audited redaction, uses a restricted role to show `permission denied` for TRUNCATE and redaction while ordinary inserts work and append-only still binds, checks that verification catches a disabled trigger and a PUBLIC TRUNCATE grant, rolls back (existing tables, functions and the 4 user rows intact, pre-0009 schema still verifies), re-applies twice (idempotent), and applies the runner scope on a fresh schema (no enquiry objects; enquiry verification fails as it should).
- Cleanliness: after that test ran alone, the public schema had 0 tables and the test role did not exist; the database was then dropped (`DROP DATABASE`) and the cluster was stopped and deleted.
- Migrations 0001-0008 are unchanged (content hashes pinned, test passes); no migration 0010 exists. Decision: 0009 was **corrected in place** instead of adding a corrective migration because it had only ever been applied to disposable local databases and the numbering 0010 is reserved for the outbox; the hash file now pins the corrected 0009 so later edits are detected. A database that holds the earlier version must be rolled back with the down file or recreated.
- Evidence limits: PostgreSQL 16 (the CI service) was not run locally; GitHub Actions was not run.

## 6. Known quality-gate caveats (unchanged and not concealed)
The default parallel `npm test` still fails intermittently from V8 out-of-memory crashes (it did here: 27 failures with 36 crash messages). `TEST_CONCURRENCY=4` and `=1` passed 881/881. Two pre-existing lint warnings remain. PostgreSQL tests are now in the CI workflow but that workflow has not been run on GitHub.

## 7. CI workflow changes
`npm test` runs with `TEST_CONCURRENCY: "4"`; `npm run qa:validate` was added; the PostgreSQL job runs `npm run test:pg` instead of a hand-maintained four-file command.

## 8. Security scan results
gitleaks: no findings in the commits since `ee8da71`; 16 pre-existing, previously reviewed placeholder or fixture findings remain in older files. No secret value appears in any file added here; all test keys are generated per run.

## 9. Documentation alignment
`ENQUIRY_ENCRYPTION_ARCHITECTURE.md` rewritten (baselines, registry ownership in 0009, activity binding, runner scope, CI coverage, decisions). `DATABASE_STATUS.md` rewritten for the corrected 0009. The two design documents carry notes on the historical baselines and the registry. `.env.example` and `docs/qa/README.md` updated. The register, status, changelog, security and QA status documents are updated in the evidence commit.

## 10. Items not done and why
No re-encryption or re-index job, no outbox, no retention job, no forms or portal (all later stages). No owner or legal decision was made on my own.

## 11. Remaining risks and owner decisions (BLOCKED - OWNER DECISION REQUIRED)
Key custody (holders, store, backup location, restore drill), rotation interval, compromise response; blind-index key handling; retention periods and the choice between redaction and physical deletion; who may run redaction and which database role does; confirmation of the proposed status-transition rules; whether non-Indian mobile numbers are accepted; deployment decision that the application connects as a non-owner role; and legal review before any real data.

## 12. Confirmation
No production or shared database was connected to or changed; nothing was deployed; no real client data was used (synthetic data and per-run test keys only); no paid service or new dependency was added; enquiry storage remains disabled by default (`ENQUIRY_STORAGE_ENABLED=false` in `.env.example`, off when unset); the independent audit report was not modified; the branch is private and was not merged.
