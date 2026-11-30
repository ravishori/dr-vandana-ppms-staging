# Changelog

Chronological, newest first. Dates are commit dates (IST). Hashes are on `integration/ppms-phase1`.

## 2026-11-30
- Enquiry Stage 1 conditional remediation (branch `fix/enquiry-stage1-conditional-remediation`, `a113628`): CI recovery (PostgreSQL test runner reads TAP and spec output and refuses unreadable summaries; full-history checkout for `qa:validate`, validator unchanged otherwise; GitHub Actions green on PostgreSQL 16.16); note redaction reachable only through a granted SECURITY DEFINER function (no claimed-identity route; audit records the database role); `bidx_key_version` has no default and is derived from the key used; `RESCHEDULED -> AVAILABILITY_DISCUSSION` blocked pending an owner decision; guard functions SECURITY DEFINER; read-only `npm run enquiry:verify-schema` and application-role verification; bounded default unit-test concurrency with serial and unlimited modes; migration-exposure assessment and owner runbook; catalogue `TC-ENQ-074..079`. Evidence: `STAGE1_CONDITIONAL_REMEDIATION_REPORT.md`.
- Enquiry Stage 1 security remediation (branch `fix/enquiry-stage1-security-remediation`, `44aae8d`, `bc23ad9`): activity-specific encryption binding; opaque keyring; MFA key separation inside the loader; cached fail-closed startup/runtime gate and strict feature flag; TRUNCATE guard and audited note redaction; narrowed confirmation trigger; role-checked assignees and actors; versioned blind-index keys; canonical base64url; key-version and timestamp consistency; status transitions; fingerprint-bound idempotency; trigger-definition and privilege verification; explicit migration manifest and runner scope (`MIGRATE_ENQUIRY=true`); `npm run test:pg` discovery-based serial PostgreSQL tests in CI; catalogue `TC-ENQ-058..073`. Migration 0009 corrected in place (never applied outside disposable databases); no migration 0010. Evidence: `STAGE1_SECURITY_REMEDIATION_REPORT.md`.
- Enquiry stage 1 (branch `feature/enquiry-stage1-db-foundation`, `315fbce`): migration `0009_enquiry_core` (+ down; four tables, ciphertext-format and invariant constraints, confirmation-authorization trigger, append-only activities), AES-256-GCM v2 field encryption with AAD binding, HMAC-SHA-256 blind indexes, `ENQUIRY_*` key configuration (storage disabled by default, fails closed), schema verification for 0009, 50+ new tests, catalogue `TC-ENQ-044..057`, `ENQUIRY_ENCRYPTION_ARCHITECTURE.md`. No form, action, portal, notification, retention job or migration 0010; no production resource or real data touched.
- Prerequisites for the enquiry modules (Development Task 0): `4e33ab0` M14 S5 (7 real-PostgreSQL concurrency tests of the availability service, 3 consecutive passes plus mutation checks, no schema change); `568d8c5` optional `TEST_CONCURRENCY` cap for the test runner; `735292b` Q1 shared personas and factories (staff, administrator, anonymous submitter) and Q2 generated test credentials (the committed password literal removed from 17 test files, guard test, local `qa:seed`/`qa:credentials`/`qa:reset`, stale doc reference fixed); `50b77c1` Q3 QA catalogue with `TC-` IDs, 43 planned `TC-ENQ` cases and a catalogue validator. S6 gates recorded in `TESTING_QA_STATUS.md`. No migration, no enquiry functionality, no production change.
- Docs: enquiry/appointment-request/client-intake assessment updated with the owner decisions (DEC-014) and the detailed technical design for Modules A and B (architecture, entities and migrations 0009-0010, encryption and key management, role matrix, retention structure, notification workflow, threat model, acceptance criteria, production promotion strategy, incident response); features ENQ-001..007 registered as `NOT_STARTED`. Design only: no code, migration, dependency or production change.
- `0cfc0de` / `dfd7818` M14 S4: patient booking experience (server-computed booking view, not-configured and empty states, date limits, next-available days, IST notice, accessible time list, fresh idempotency key after a refusal, double-submit guard, separate browse rate limit); 17 tests plus 14 browser/keyboard/accessibility checks; a regression in the patient-action session safeguard caught by the existing test and fixed in code.
- `a4d93a2` Safety: fail-closed disposable-database guard for every destructive PostgreSQL test (7 tests; verified live with refused targets and a canary table); first local run of the four PostgreSQL concurrency test files (6 passed).
- Docs: DEC-013 (QA-Foundation decisions), QA-Foundation plan marked approved.
- `aae6d8f` M14 S3: `/psychologist/practice/availability` (weekly hours and breaks, dates off and special hours, booking rules, appointment types), six Server Actions with independent session validation, `updated_at` revisions (stale two-tab and double-submit protection), duplicate-entry checks, per-user and per-IP rate limits, pending reschedule proposals in conflict detection, navigation link; 15 new form-layer tests, 14 browser checks with screenshots; documents updated.
- `6f70b2d` M14 S2: `availability-admin.ts` and `availability-admin-schemas.ts` (backend service, no UI): authorization and psychologist scoping on every operation; zod validation; single write path that takes the calendar lock first, recomputes conflicts in the locked transaction with a staleness-proof acknowledgement token, writes the audit row atomically, and never modifies appointments; appointment-type integrity checks; 17 tests, regression subset 567/567.
- `ddb912b` M14 S1: migration `0008_availability_constraints` (+ down): 5 CHECK constraints and one partial unique index, no new tables, idempotent and reversible; schema verification now requires the constraints validated and the index unique and partial (fails closed otherwise); 31 new/updated tests; real-PostgreSQL up/down evidence. Plan updated with owner safeguards A-C (conflict revalidation, transactional auditing, appointment-type integrity); DEC-012 recorded.

## 2026-11-29
- Docs: M14 availability-management technical plan (`M14_AVAILABILITY_PLAN.md`) and seven planned feature rows (AVAIL-001..007, all `NOT_STARTED`). No code or schema change.
- Governance verification sprint (commit `f33a044` plus documentation): source-URL tests made deterministic (`src/data/ai/knowledge/source-urls.ts`, injected fetch) with a separate live check `npm run test:network` (`scripts/check-source-urls.ts`, CI step); new `patient-isolation.test.ts` (15 operations); register Scope column and per-scope metrics; live OTP consumed-code reuse and HTML/RSC isolation verification; full gates 707/707.
- Docs: project-control documentation system and governance scripts (`docs:audit`, `docs:validate`, `docs:report`). *(this change)*
- Security/test: `dev-tooling-guard.test.ts` proves the local mail sink and in-memory limiter cannot be used in staging/production; sink message buffer bounded; hosted-staging plan rewritten for zero paid services.
- `62169a2` Docs: zero-cost development architecture and local development SMTP sink (`scripts/dev-smtp-sink.mjs`).
- `cca232b` Feature: psychologist dashboard, patients list and settings pages (previously 404), each behind the server-side session gate; new `practice-overview` queries scoped to the signed-in psychologist; 3 tests.
- Process: private repository `dr-vandana-ppms-staging` created, history scanned with gitleaks (8 fixture findings, no real secrets), only `integration/ppms-phase1` pushed. Worktree metadata repaired with `git worktree repair` after the repository folder moved to `D:\ravishori\Dr-vandana`.
- Testing: manual live local verification of recovery, expiry, rate limiting, isolation and dashboards (see `TESTING_QA_STATUS.md`).

## 2026-11-21
- `aff7c14` Test fix: effective no-literal-credential check in the seed tests.
- `51202fd` Feature: independent credential per synthetic staging account (three variables, 12+ characters, mutually different).
- `2761f5b` Feature: guarded synthetic account seed for hosted staging (`npm run db:seed:staging`).
- `0995fc4` Security: Gmail SMTP error classification; bounded, private, fail-closed Upstash limiter.
- `409506d` Testing: local authentication acceptance; email-only OTP provider (`OTP_PROVIDER=smtp`); shared per-process rate limiter.
- `6ffae81` Safety: local-only migration and provisioning guards (`migrate-local`, `assertLocalDisposableTarget`).
- `40ef0e8` Fix: reject password-only psychologist sessions when MFA becomes required.
- `cb43807` Feature: authentication acceptance and staging readiness (session durations, MFA mode, fresh-password scope, checklist).
- `06d14b9` Feature: password-based authentication with dormant MFA; OTP recovery; Remember Me.
- `3297c0d` Feature: guarded `PSYCHOLOGIST_MFA_MODE`.
- `513a406` Feature: psychologist authentication UI.
- `c56c353` Feature: email notifications (migration `0005`).
- Earlier commits on the branch (identity foundation `0001`/`0002`, appointment engine `0003`/`0004`, patient portal, lifecycle, edge protection) are listed by `git log e5183d3..HEAD`.

## Database modifications
Migrations `0001`–`0007` (see `DATABASE_STATUS.md`). No migration has been executed against any hosted database.

## API changes
No HTTP API added. Server Actions added for PPMS (see `API_STATUS.md`).
