# Stage 1 owner approval record

| Field | Value |
|---|---|
| Date of approval | 2026-11-30 |
| Approved by | The PPMS project owner (instruction received in the project conversation) |
| Source document | `docs/project-control/STAGE1_OWNER_DECISION_PACK.md`, version 1.0, branch `docs/ppms-stage1-owner-decision-pack`, commit `7939fe2` (preserved unchanged) |
| Conditional remediation baseline | `0d82802` |
| Recorded in | `DECISION_REGISTER.md` as DEC-015 to DEC-025 |
| Scope of the approval | Recording the decisions and preparing the next controlled phase. It does **not** authorise implementation, production deployment, persistent-database changes or real client-data storage. |

## 1. Decisions and project numbers
| Pack ID | Project ID | Subject | Owner outcome |
|---|---|---|---|
| DEC-1 | DEC-015 | Appointment-request transitions and confirmation history | APPROVED WITH CONDITIONS |
| DEC-2 | DEC-016 | Database identity and administrative accountability (Option C) | APPROVED |
| DEC-3 | DEC-017 | Retention and deletion approach | APPROVED WITH CONDITIONS (approach only; no periods) |
| DEC-4 | DEC-018 | Key custody and rotation | APPROVED WITH CONDITIONS |
| DEC-5 | DEC-019 | Re-indexing and re-encryption stage | APPROVED |
| DEC-6 | DEC-020 | Application roles and grants | APPROVED WITH CONDITIONS |
| DEC-7 | DEC-021 | Verification of the historical migration 0009 | APPROVED |
| - | DEC-022 | Mandatory MFA for every portal role (reaffirms DEC-014) | MANDATORY REQUIREMENT |
| - | DEC-023 | Audit-log integrity | MANDATORY REQUIREMENT |
| - | DEC-024 | End-to-end idempotency for public submissions | MANDATORY REQUIREMENT |
| - | DEC-025 | Startup configuration failure and isolation | PENDING OWNER INPUT (current fail-closed behaviour retained; investigation requested) |

## 2. Conditions the owner attached
**DEC-015.** (1) RESCHEDULED to AVAILABILITY_DISCUSSION stays prohibited. (2) CANCELLED and CLOSED stay final; reopening needs a separate owner-approved policy. (3) Only PSYCHOLOGIST and SUPER_ADMIN may confirm. (4) STAFF must not confirm. (5) Every confirmation, re-confirmation, rescheduling and cancellation needs an auditable history. (6) Earlier confirmation evidence is never silently overwritten or destroyed. (7) An append-only confirmation-history table is designed before re-confirmation is implemented. (8) STAFF permissions to close or cancel stay restricted until explicitly specified and approved. The database enforces critical lifecycle invariants wherever technically possible.
**DEC-016.** Shared least-privilege role at runtime; separate named administrative roles for sensitive maintenance and retention; application identity labelled `application_asserted` when the database cannot authenticate the person; `session_user` recorded for direct database operations; audit record plus change-control reference for sensitive administrative actions; never claim a shared connection authenticates individual portal users.
**DEC-017.** Redaction first; controlled physical deletion by an authorised process; holds respected; cryptographic erasure only at key-version level; audit records minimised and protected; backup retention considered separately. No period approved; every `delete_after` stays unset; no automatic deletion or retention job is activated; no legal compliance claimed.
**DEC-018.** Separate key families; two custodians per family with separate custody; secure storage; sealed offline copies; restoration tests with synthetic data; separation from database administration; compromise procedure; version-controlled rotation. Do not generate or rotate real keys, invent custodian names, choose or buy a paid secret service, or invent a rotation interval. Real data stays prohibited until custody, backup and restoration are operationally verified.
**DEC-019.** Separate stage with dry-run, batches, checkpoint and resume, idempotence, verification counts, audit events and safe rollback while old keys remain available; complete before real data; not combined unnecessarily with notification or workflow work.
**DEC-020.** Roles `ppms_migrator`, `ppms_app`, `ppms_retention` and an optional reporting role; runtime owns nothing sensitive, is neither superuser nor BYPASSRLS and has no unnecessary DELETE, TRUNCATE, REFERENCES or TRIGGER; activity records protected; redaction EXECUTE only for the retention role; separate migration credentials; the owner approves actual holders and grants before any persistent database changes. No GRANT, REVOKE, ALTER ROLE or migration against any existing database.
**DEC-021.** Read-only inspection only; no migration or rollback; no automatic repair; no exposure of connection strings or credentials; if the earlier 0009 is found, stop and prepare a repair proposal that needs separate explicit approval.
**DEC-022 to DEC-024.** As stated in the register: MFA for SUPER_ADMIN, PSYCHOLOGIST and STAFF with no exemption and STAFF design before access; append-only `audit_logs`, restricted privileges and auditable lifecycle events as a prerequisite for real storage; real request paths (not helpers alone) with fingerprint validation, duplicate protection, concurrent tests and safe replay.
**DEC-025.** Fail-closed retained; alternatives presented in the roadmap; no change without a separate recommendation and approval.

## 3. Deferred and pending owner input (nothing here is decided)
Custodian names and the secret store; the rotation interval; retention periods, hold authority and the privacy/legal review; named holders of `ppms_retention`, `ppms_migrator` and the runtime role, and the actual grants; the change-control reference format; STAFF permissions (including any closing or cancelling); a reopening policy for CANCELLED and CLOSED; the list of databases to verify under DEC-021; the response to the startup-isolation alternatives; the hosting, backup location and incident contacts; the privacy and legal review. Module C (Confidential Client Intake) stays deferred.

## 4. What this approval does not do
It does not enable `ENQUIRY_STORAGE_ENABLED`, notifications, public forms or portal pages; does not authorise any database, role, key, SQL or deployment change; does not approve any retention period or key-rotation interval; and does not permit real client or patient data. Each implementation stage in `STAGE2_APPROVED_IMPLEMENTATION_ROADMAP.md` needs its own owner go-ahead and an independent audit gate.

## 5. Owner confirmation
Recorded from the owner's written instruction dated 2026-11-30. Signature or initials, if the owner wants a wet or electronic record in addition: ____________ Date: __________
