# Stage 2 approved implementation roadmap

Status: **plan only; nothing in it has been started.** Source: owner decisions DEC-015 to DEC-025 (`DECISION_REGISTER.md`, `STAGE1_OWNER_APPROVAL_RECORD.md`) on top of the verified Stage 1 foundation (`0d82802`). Date: 2026-11-30.

Naming note: this roadmap replaces the earlier idea of a single "Stage 2" (migration 0010, outbox, retention). That content is now the last stage here (S2-H). Stages are numbered S2-A to S2-H and **must be built, audited and approved one at a time**: no stage starts without the owner's explicit go-ahead, and none may be combined with another unless the owner agrees in writing.

## 1. Approved scope
Engineering foundations that must exist before Modules A and B can store a real enquiry: audit integrity and confirmation history; least-privilege database roles; key re-indexing and re-encryption; MFA and portal authorization for every role; end-to-end idempotency; then the two modules with synthetic data only; then retention and notification workflows. Real data stays prohibited throughout; `ENQUIRY_STORAGE_ENABLED=false`; Module C stays deferred.

## 2. Explicit exclusions (all stages)
Production or persistent-database changes; deployments or merges to production; real keys (generation, replacement, rotation); real client or patient data; purchases or paid services; automatic deletion or any retention job with periods; WhatsApp automation; patient self-service integration; Module C; STAFF permissions beyond what the owner specifies; public release of PPMS code; changes to existing appointment, patient, availability or clinical behaviour unless a stage states and the owner approves it.

## 3. Common rules for every stage
- Branch per stage from the last audited commit; synthetic data only; private `staging` remote only.
- Tests first for every security property, adversarial cases included; PostgreSQL tests run on real PostgreSQL 16 (CI) and the local 18.x; PGlite alone is never evidence for a database security claim.
- Gates before closure: typecheck, lint, build, unit tests (bounded default and serial), `npm run test:pg` with parsed counts, `qa:validate` with full history, `docs:validate`, secret scan, CI green on the final commit.
- **Independent audit gate** at the end of each stage: a separate review (as done for Stage 1) that challenges the implementation and reproduces tests; the owner then approves the next stage. A stage is not closed by its own report.
- Documentation, catalogue (`TC-ENQ-nnn`) and decision register updated in the same stage.
- Migration numbers are assigned when each stage starts (the design's old 0010 outbox plan is superseded; see each stage).

## 4. Implementation sequence and dependencies
```
S2-A audit integrity + confirmation history (design, then migration)
  -> S2-B least-privilege roles (plan, owner-run scripts, verification)
      -> S2-C re-index + re-encrypt jobs
          -> S2-D MFA + portal authorization (all roles)
              -> S2-E idempotency integration
                  -> S2-F Module A (general enquiry)
                      -> S2-G Module B (appointment request)
                          -> S2-H retention + notification workflows
```
Reasons for the order: S2-A fixes the evidence model every later stage writes to; S2-B must precede any code that writes through a real role; S2-C needs S2-A (audit events) and S2-B (retention role) and must precede real data; S2-D must exist before any portal view of enquiries; S2-E must exist before any public submission; B depends on A's patterns; S2-H needs the approved retention periods (not yet approved) and the audit writer. Stages S2-C and S2-D are independent in code and could in principle swap places; they stay sequential by owner instruction not to combine work unnecessarily.

## 5. Stages

### S2-A Audit integrity and confirmation-history design
- **Scope.** Design first, then implement after owner review: append-only protection for `audit_logs` (immutability trigger, TRUNCATE guard, no UPDATE or DELETE for the application role); an enquiry/request audit-event catalogue (submitted, viewed, status changed, confirmed, re-confirmed, rescheduled, cancelled, closed, contact revealed, note added, redacted, access denied) with actor, actor-identity source (`application_asserted` or database login), timestamp and reference id, no personal data; an append-only `appointment_request_confirmations` history table that receives the previous confirmation before any change to the confirmation fields; database-enforced lifecycle invariants (no confirmation field change without a history row; history rows immutable; STAFF cannot confirm).
- **Database and migration dependencies.** One new migration (number assigned at start; the previous 0010 outbox plan moves to S2-H). Touches `audit_logs` (existing, in migration 0001) by trigger only, no data rewrite. Must remain idempotent and have a down file; migrations 0001-0009 byte-stable except where the owner approves a corrective change.
- **Security controls.** Role-checked writers; `session_user` recorded for direct operations; no key material or personal data in audit rows; privileges per DEC-020.
- **Tests.** Adversarial role tests on real PostgreSQL (UPDATE, DELETE, TRUNCATE, trigger tampering by a non-owner); history-before-overwrite test (the old confirmation is always retrievable); re-confirmation, reschedule and cancellation sequences; concurrency on simultaneous confirmations; verification-tool checks for the new triggers.
- **Audit gate.** Independent review of the trigger and history design; owner approves the audit-event list.
- **Acceptance.** `audit_logs` cannot be altered by the runtime role; no path changes confirmation fields without writing history; all tests pass on PostgreSQL 16 and 18; no existing PPMS workflow changes.
- **Deferred.** STAFF closing/cancelling rights; reopening policy; audit retention period.

### S2-B Database least-privilege role implementation plan
- **Scope.** Documents and verification, not execution: owner-run SQL templates (kept as documentation, not as a migration that runs) for `ppms_migrator`, `ppms_app`, `ppms_retention` and the optional reporting role with the DEC-020 grants; separation of migration and runtime credentials; extension of `verifyEnquiryApplicationRole` and the read-only verification to cover audit tables and the new S2-A objects; grants review for the **existing** PPMS tables; a role-holder worksheet for the owner.
- **Dependencies.** S2-A object list; owner names role holders and approves grants **before** any persistent database is touched.
- **Security controls.** Runtime role non-owner, not superuser, no BYPASSRLS, no DELETE/TRUNCATE/REFERENCES/TRIGGER, SELECT+INSERT only on activities and audit tables; redaction EXECUTE only for `ppms_retention`; separate connection strings.
- **Tests.** Real-PostgreSQL tests create the roles in a disposable database, apply the templates, run the verification (pass), then deliberately over-grant (fail with named checks); migration runner uses the migrator credential only.
- **Audit gate.** Independent check that the templates, verification and tests agree, and that no script can run against a non-disposable target without the existing guards.
- **Acceptance.** Verification passes on a disposable database built from the templates; nothing executed on any persistent database.
- **Deferred.** Actual role holders, hosting-specific role limits (not verified for any provider).

### S2-C Blind-index re-indexing and data-key re-encryption
- **Scope.** Jobs with dry-run (default), batch processing, checkpoint and resume, idempotent steps, verification counts per version, audit events, and rollback while the previous keys stay configured; re-index sets `bidx_key_version` and indexes together (existing trigger forbids a relabel alone); re-encryption writes all ciphertext columns of a row with one new `key_version` in one statement (existing CHECKs); a verification query proving zero rows on a retiring version.
- **Dependencies.** S2-A (audit events), S2-B (job runs under a defined role), the existing versioned key loader. No real keys: tests use per-run synthetic keys.
- **Security controls.** Decrypts only in memory; counts-only logging; refuses to run without both old and new keys configured; refuses to retire a key with rows still using it.
- **Tests.** Interrupted-and-resumed runs, concurrent writers during a run, wrong or missing key, partial failure rollback, dry-run changes nothing, duplicate detection across versions before, during and after, 100-row and larger synthetic sets on PostgreSQL 16 and 18.
- **Audit gate.** Independent reproduction of the rotation rehearsal on synthetic data.
- **Acceptance.** A full synthetic rotation of both key families completes with verification counts at zero old-version rows and no data loss; rollback rehearsal passes.
- **Deferred.** The rotation interval and compromise-response schedule (owner), custodians (owner).

### S2-D MFA and portal authorization
- **Scope.** MFA required for SUPER_ADMIN, PSYCHOLOGIST and STAFF with no exemption (DEC-022); STAFF login path, permissions and tests designed before any enquiry access; server-side authorization on every portal action and RSC payload using the permission matrix; no enquiry data without a completed MFA session.
- **Dependencies.** S2-A events; existing MFA implementation (`isMfaRequiredForRole` currently returns true only for SUPER_ADMIN and conditionally PSYCHOLOGIST: this changes); owner specifies STAFF permissions.
- **Security controls.** Deny by default; session MFA flag checked per action; `ACCESS_DENIED` audited; rate limits.
- **Tests.** Role matrix cell by cell; MFA-missing sessions refused on every route and action; STAFF cannot confirm, view audit or reach PPMS data; regression of existing psychologist/patient flows.
- **Audit gate.** Independent authorization review including bypass attempts (direct action calls, stale sessions).
- **Acceptance.** Matrix tests green; no portal path reaches enquiry data without MFA for any role.
- **Deferred.** STAFF permission set (owner), password and session policy changes.

### S2-E Idempotency integration
- **Scope.** A shared submission service used by both modules: validate, normalise, build fingerprint and indexes with `buildRecordBlindIndexes`, claim the `idempotency_hash` atomically, replay with `evaluateIdempotentReplay`; replies reveal only the reference id for a matching replay and a generic message otherwise.
- **Dependencies.** S2-A (audit), S2-B (role), S2-C (version handling).
- **Security controls.** No confidential data in duplicate responses; conflict responses reveal nothing; rate limits and honeypot hooks.
- **Tests.** Concurrent identical submissions (real PostgreSQL, many connections) create exactly one record; same key with different content conflicts; replay returns the same reference; duplicate within the technical window; failure mid-transaction leaves no half record.
- **Audit gate.** Independent concurrency review.
- **Acceptance.** Real request path (not helpers) proven under concurrency on PostgreSQL 16 and 18.
- **Deferred.** The duplicate-detection window length (technical value, owner confirms).

### S2-F Module A: General Enquiry
- **Scope.** Public form, Server Action, validation, encrypted storage via the runtime gate, reference id, abuse controls, accessible mobile-first UI; storage still disabled outside tests; synthetic data only.
- **Dependencies.** S2-A to S2-E complete and audited.
- **Security controls.** Field limits and free-text warnings, inert rendering, no IP stored, runtime gate refuses without valid keys and schema.
- **Tests.** Functional, validation, abuse, XSS and SQL-like input, accessibility (axe) and keyboard tests, duplicate and replay, no plaintext in tables or dumps (scan test).
- **Audit gate.** Independent review, including a plaintext-leak scan.
- **Acceptance.** Submissions with synthetic data succeed only with storage enabled in a disposable environment; with storage disabled the form never persists anything.
- **Deferred.** Final form wording and privacy notice (owner and adviser).

### S2-G Module B: Appointment Request
- **Scope.** Appointment-request form (guardian rules, conditional fields), the request workflow per DEC-015 with history, confirmation by PSYCHOLOGIST or SUPER_ADMIN only, status changes audited; a request never becomes CONFIRMED at submission; no automatic booking.
- **Dependencies.** S2-F patterns; DEC-015 history table; STAFF permissions only as the owner specifies.
- **Tests.** Full lifecycle including re-confirmation, reschedule, cancel, close; confirmation by STAFF refused at database and application; history completeness; concurrent status changes.
- **Audit gate.** Independent lifecycle and evidence review.
- **Acceptance.** Every confirmation event is retrievable from history; no overwrite without history.
- **Deferred.** Reopening policy; STAFF close/cancel rights.

### S2-H Retention and notification workflows
- **Scope.** Migration for the notification outbox (and retention columns as needed); minimal-content administrator email and optional client confirmation; retry and failure flags; retention job **built but inactive**, dry-run by default, honouring holds and redaction-first; no period configured.
- **Dependencies.** S2-A to S2-G; approved periods and privacy/legal review before activation (not before building).
- **Security controls.** No personal data in email beyond the reference and a login link; Gmail mailbox disclosure in the privacy notice (adviser); no automatic deletion.
- **Tests.** Outbox transactionality, failure and retry, submission succeeds when email fails, retention dry-run on synthetic data, holds, redaction, deletion path authorised and audited.
- **Audit gate.** Independent review of notification content and the retention job's safeguards.
- **Acceptance.** Notifications contain no confidential content; the retention job cannot run without approved periods and an explicit enable.
- **Deferred.** All retention periods; backup propagation; notification provider changes.

## 6. Real-data release gate (applies after S2-H and is separate from every stage)
Real enquiry storage needs all of: S2-A to S2-H audited; custody, sealed offline copies and a restore drill verified (DEC-018); roles approved and applied by the owner (DEC-020); retention periods approved after privacy/legal review (DEC-017); runbook run on every possibly migrated database (DEC-021); MFA for every portal role verified (DEC-022); backups and a tested restore; incident-response procedure and monitoring; a privacy notice; and an explicit owner decision to enable `ENQUIRY_STORAGE_ENABLED`. Production additionally needs the project-level blockers (hosting, HTTPS and cookie verification, rate-limiting store).

## 7. DEC-025: startup-failure isolation, alternatives and trade-offs (no change made)
Today, with storage enabled and an invalid configuration, the whole application returns HTTP 500 at startup (observed on the built application).
| Option | How it works | Advantages | Disadvantages |
|---|---|---|---|
| 1. Keep global fail-closed (current) | Startup validation throws | Simplest; impossible to run enquiry features misconfigured; failure is loud | A configuration error in an optional module disables unrelated PPMS pages |
| 2. Route-level isolation | Startup logs the error and marks enquiry "failed"; every enquiry route and action calls the runtime gate and returns 503; the rest of PPMS stays up | Limits blast radius | Failure becomes quiet unless alerting exists; relies on every enquiry path using the gate (one missed path would be unsafe); needs tests for each path |
| 3. Environment-dependent | Fail-closed in staging and production, isolated in development | Developer convenience, strict where it matters | Behaviour differs between environments; harder to reason about |
| 4. Deploy-time gate plus isolation | A pre-deploy check (`verify` commands and a configuration check) must pass before release; runtime isolates as in option 2 | Misconfiguration is caught before users see it; blast radius limited | Needs release tooling and discipline |
**Technical recommendation (for a separate owner approval, not applied):** keep option 1 until an enquiry route exists, then decide between 1 and 4 with alerting in place. Isolation without a deploy-time gate and monitoring (option 2 alone) is the weakest choice for a feature that handles confidential data.

## 8. Deferred owner decisions that stages depend on
Custodians and secret store (S2-C rehearsal, real-data gate); rotation interval; role holders and grants (S2-B); STAFF permissions (S2-D, S2-G); reopening policy (S2-G); audit retention (S2-A, S2-H); retention periods (S2-H activation); privacy/legal review; startup isolation (DEC-025); change-control reference format (DEC-016).
