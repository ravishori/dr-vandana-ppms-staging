# PPMS Stage 1 owner decision pack: governance, security, privacy and operational readiness

| Field | Value |
|---|---|
| Document version | 1.0 (for owner review; nothing here is approved until the owner signs) |
| Date | 2026-11-30 |
| Repository | `ravishori/dr-vandana-ppms-staging` (private) |
| Source commit | `0d82802` on `fix/enquiry-stage1-conditional-remediation` (verified before writing: clean tree, HEAD matches) |
| This document's branch | `docs/ppms-stage1-owner-decision-pack` |
| Nature | Analysis and documentation only. No code, SQL, migration, database connection, key, flag or deployment was touched. `ENQUIRY_STORAGE_ENABLED` stays `false`; Module C stays deferred; Modules A and B must not store real enquiries. |
| Decision IDs | `DEC-1` to `DEC-7` are local to this pack. They are not the project's `DEC-001` to `DEC-014` in `DECISION_REGISTER.md`; on approval they should be recorded there under new numbers. |

**Evidence read for this pack:** the original audit (`STAGE1_INDEPENDENT_SECURITY_AUDIT.md`), the first remediation report, the independent verification (`STAGE1_INDEPENDENT_REMEDIATION_VERIFICATION.md`), the conditional remediation report, `docs/ppms/ENQUIRY_SCHEMA_VERIFICATION_RUNBOOK.md`, `ENQUIRY_MODULES_AB_TECHNICAL_DESIGN.md` and `ENQUIRY_ENCRYPTION_ARCHITECTURE.md`, and the implementation itself: `drizzle/0009_enquiry_core.sql` (transition function, guard and redaction functions, grants), `src/lib/enquiry/{config,crypto,runtime,schema-verification}.ts`, `src/lib/identity/db.ts`, `src/config/runtime-environment.ts`, `src/lib/identity/catalog.ts`. Statements about the code were checked against those files, not copied from the earlier reports.

## 1. Executive summary
Stage 1 built the encrypted storage foundation (four tables, field encryption, blind indexes, guard triggers, verification tooling). It is technically sound and CI-green on PostgreSQL 16.16 and 18.6, but it is **only a foundation**: no form, portal page, notification, retention job, audit writer or re-index job exists, and storage is off. Seven decisions are needed from you before the later stages can be designed safely. None of them is a coding task; each fixes a policy the code must then enforce.

| ID | Decision | My recommendation (short) | Blocks Stage 2 | Blocks real enquiry data | Blocks production |
|---|---|---|---|---|---|
| DEC-1 | Appointment-request status transitions and confirmation history | Approve the matrix in section 3, keep RESCHEDULED to AVAILABILITY_DISCUSSION blocked, and require a separate append-only confirmation-history table before any re-confirmation is allowed | Yes (the request workflow design depends on it) | Yes | Yes |
| DEC-2 | Database identity and administrative accountability | Shared least-privilege application role for runtime; a very small set of named database login roles for retention and maintenance; attribute end-user actions through application audit rows labelled "application-asserted" | Partly (only for retention work) | Yes | Yes |
| DEC-3 | Retention and deletion approach | Redaction first, then controlled physical deletion; cryptographic erasure only at key-version level; holds respected; periods set by you and a privacy/legal adviser | Approach: yes. Periods: no | Yes (periods and approach) | Yes |
| DEC-4 | Key custody and rotation | Two named custodians per key family, separate custodians for data keys and blind-index keys, sealed offline copies, a restore drill, and a rotation rule you choose | No | Yes | Yes |
| DEC-5 | Blind-index re-index job | Build it as its own small stage (re-index plus re-encrypt, dry-run, resumable, audited) | No | Yes (so an emergency rotation is possible) | Yes |
| DEC-6 | Application role and grants | Approve the role model in section 5 (non-owner runtime role, migration-owner role, retention role) | Yes for the first stage that writes data | Yes | Yes |
| DEC-7 | Historical exposure of the earlier migration 0009 | Run the read-only runbook against every database you or anyone else migrated; approve a repair plan only if something is found | No | Yes | Yes |

**Overall recommendation: B, ready with outstanding questions** (section 10). Section 7 lists what blocks Stage 2, real data and production.

## 2. How to read this pack
Each decision lists: what is needed, why it matters, the options with their trade-offs, my recommendation and its technical reasons, what depends on it and what happens if it is postponed, and an approval block. Recommendations are technical advice. Where a period, a legal duty or a professional obligation is involved I have **not** invented one: those are marked **[OWNER/LEGAL]** and need you and an appropriate privacy or legal adviser.

---

## 3. DEC-1: Appointment-request status transitions and confirmation history

**Decision required.** Approve (or change) which status moves are allowed, who may make them, what must be recorded, and how earlier confirmations are preserved.

**Why it matters.** The implementation lets a request be confirmed, rescheduled and confirmed again. A re-confirmation **overwrites** `confirmed_by_user_id` and `confirmed_at` on the same row. Nothing yet writes the audit trail that would preserve the earlier confirmation (the notification, audit and history code belongs to later stages), and `audit_logs` itself has no append-only protection (only `appointment_history` and `enquiry_activities` do). Today, therefore, a second confirmation silently erases the evidence of the first. That conflicts with the requirement not to erase evidence of a previous confirmation.

**What is implemented (`enquiry_transition_allowed`, `0009_enquiry_core.sql`).** Verified from the file:

| From \ To | RECEIVED | UNDER_REVIEW | CONTACT_PENDING | AVAIL_DISCUSSION | CONFIRMED | RESCHEDULED | CANCELLED | CLOSED |
|---|---|---|---|---|---|---|---|---|
| REQUEST_RECEIVED | - | permitted | permitted | permitted | permitted | prohibited | permitted | permitted |
| UNDER_REVIEW | permitted | - | permitted | permitted | permitted | prohibited | permitted | permitted |
| CONTACT_PENDING | permitted | permitted | - | permitted | permitted | prohibited | permitted | permitted |
| AVAILABILITY_DISCUSSION | permitted | permitted | permitted | - | permitted | prohibited | permitted | permitted |
| CONFIRMED | prohibited | prohibited | prohibited | prohibited | - | permitted | permitted | permitted |
| RESCHEDULED | prohibited | prohibited | prohibited | **prohibited (blocked, undecided)** | permitted | - | permitted | permitted |
| CANCELLED | prohibited | prohibited | prohibited | prohibited | prohibited | prohibited | - | prohibited |
| CLOSED | prohibited | prohibited | prohibited | prohibited | prohibited | prohibited | prohibited | - |

Enquiries (separate, simpler): NEW to CONTACT_PENDING, CONTACTED or CLOSED; CONTACT_PENDING to CONTACTED or CLOSED; CONTACTED to CONTACT_PENDING or CLOSED; CLOSED is final.

**Per-transition requirements (recommended policy; the database enforces only the items marked DB).**

| Transition group | Authorised role | Required fields | Required audit event (to be built) | Confirmation-history behaviour | Reversal |
|---|---|---|---|---|---|
| Pre-confirmation moves among RECEIVED, UNDER_REVIEW, CONTACT_PENDING, AVAILABILITY_DISCUSSION | STAFF, PSYCHOLOGIST, SUPER_ADMIN (application-enforced; not DB) | new status, `status_changed_at`; confirmation fields must stay empty (DB) | `STATUS_CHANGED` with from/to, no personal data | none exists yet | Allowed among these four (reviewing, contacting and discussing can repeat) |
| Any pre-confirmation state to CONFIRMED | PSYCHOLOGIST or SUPER_ADMIN, active (DB-enforced for the confirmer) | confirmer, confirmation time, status | `REQUEST_CONFIRMED` | first confirmation recorded in the history table | Not reversible to a pre-confirmation state |
| CONFIRMED to RESCHEDULED | PSYCHOLOGIST or SUPER_ADMIN (recommended) | new status, reason code (no free personal text) | `STATUS_CHANGED` | the existing confirmation stays on the row **and** in history | Only to CONFIRMED again, CANCELLED or CLOSED |
| RESCHEDULED to CONFIRMED (re-confirmation) | PSYCHOLOGIST or SUPER_ADMIN (DB-enforced) | new confirmer and time | `REQUEST_CONFIRMED` (second event) | **the previous confirmation must be written to the history table before it is overwritten** (not built) | n/a |
| CONFIRMED or RESCHEDULED to CANCELLED or CLOSED; pre-confirmation states to CANCELLED or CLOSED | PSYCHOLOGIST or SUPER_ADMIN (recommended; STAFF closing unconfirmed requests is an option) | status, `closed_at` set exactly when CLOSED (DB) | `STATUS_CHANGED` | confirmation retained on the row | None: CANCELLED and CLOSED are final |
| **RESCHEDULED to AVAILABILITY_DISCUSSION** | undecided | would need the confirmation fields cleared | - | would erase the confirmation evidence | **Prohibited until you decide** |

**Options for the disputed rules.**
1. *Keep it blocked (current).* Safest; the workflow cannot return a rescheduled request to discussion.
2. *Allow it with a separate confirmation-history table* (append-only, one row per confirmation, written by the same transaction before any change to the confirmation fields). The row's own confirmation fields may then be cleared on returning to discussion, because the evidence lives in history. Costs a new table and migration (a later stage).
3. *Allow it by keeping the confirmation fields while in AVAILABILITY_DISCUSSION* (relax the CHECK that forbids it). Simple, but the row then claims a confirmation in a state that means "not confirmed", which invites mistakes and is misleading in reports.
4. *Allow clearing the fields without history.* **Not recommended**: it destroys evidence.

**Recommendation.** Approve the matrix above as the policy; keep RESCHEDULED to AVAILABILITY_DISCUSSION blocked now; choose option 2 as the future design if you want the move; and make a confirmation-history table (and an immutability trigger on `audit_logs`, see section 8) part of the first request-workflow stage so that no re-confirmation is possible before history exists. Technical reason: the single-row overwrite is the only place in Stage 1 where evidence can disappear, and the table is cheap to add before any data exists and hard to retrofit afterwards.

**Dependencies and postponement.** Stage 2's request handling, audit events and notifications all hang on this matrix. If postponed, Stage 2 cannot define the transition-related audit events or the confirmation notification; real data must not be stored with an unapproved lifecycle. **Blocks:** Stage 2 yes; real data yes; production yes.

**Owner approval.** ☐ Approve recommended ☐ Approve with changes (list) ☐ Defer ☐ Reject. Specific questions: (a) approve the matrix; (b) may RESCHEDULED return to AVAILABILITY_DISCUSSION, and via which option; (c) which roles may make non-confirming moves (may STAFF close or cancel?); (d) may CANCELLED or CLOSED ever reopen (recommended: no). Owner name / date / signature: __________

---

## 4. DEC-2: Database identity and administrative accountability

**Decision required.** Choose how database-level identities map to people and services, and how administrative actions are attributed.

**Why it matters.** The redaction function and every future retention or maintenance action need an accountable identity. PostgreSQL can authenticate only one kind of principal: the **login role** that opened the connection.

**What each term means here (and what PostgreSQL knows).**
| Term | Meaning | Does PostgreSQL authenticate it? |
|---|---|---|
| Authenticated application user | A person signed in to PPMS (password and, for some roles, a second factor) | **No.** The database never sees this login. |
| Application-asserted user identity | The user id the application passes to the database (for example the `requested_by` argument of the redaction function) | **No.** It is a claim made by whoever holds the connection. The function checks that the id is an active SUPER_ADMIN, which proves the id exists, not that this person acted. |
| Database login role | The role in the connection string (`session_user`) | **Yes**, through the server's authentication (password or certificate). |
| Database owner | The role that owns the tables and functions (here the migration role) | Yes as a login, but it can change anything it owns, including disabling triggers. |
| Superuser | A role that bypasses privilege checks | Yes as a login; it can do anything, including `SET SESSION AUTHORIZATION`. |
PostgreSQL cannot independently authenticate an application user who is behind a shared connection pool or shared database login. Any design that says otherwise would be wrong.

**Options.**
- **A: one shared application database role** for everything the application does. Simple, works with connection pooling, least privilege is easy to state. Attribution to a person depends entirely on application audit rows, which are only as trustworthy as the application and whoever can write them.
- **B: an individual database login role per administrative user.** The database authenticates the person for actions done through their own connection, and `session_user` names them. Costs: role management for every person, no pooling for those users, provider-specific limits (not verified for any provider), and it only covers actions performed through direct database sessions, not the portal.
- **C (hybrid, recommended): A for the running application; a small number of named, individually accountable login roles (or one retention role held by named people under change control) for retention, redaction and maintenance; application audit rows for end-user actions labelled as application-asserted.**

**Recommendation: C.** Reasons: (1) the portal's users act through the application, so database roles per portal user would add cost without adding assurance; (2) the actions that most need database-level accountability (redaction, deletion, repair) are rare and done by few people, so named roles are affordable and the audit row then records an authenticated `session_user`; (3) the implemented design already records `db_role` and `identity_source: application_asserted` in the redaction audit row, so attribution is honest about what was verified.

**SECURITY DEFINER trust boundary.** The redaction function runs with its owner's rights. Anyone who holds EXECUTE on it can cause that change; the function limits what it can do (only note content, only active SUPER_ADMIN as requester, audited), and the migration grants EXECUTE to nobody. The boundary is therefore: *who the owner grants EXECUTE to* (an owner decision), and *who can alter the function or owner role* (the owner role and superusers). Administrative actions should be attributed as: database action = `session_user` (authenticated); person behind it = the application-asserted user, recorded as such, plus the change ticket or approval reference if you adopt one.

**Dependencies and postponement.** Stage 2 retention groundwork needs to know who runs redaction. Without a decision, the redaction function stays unusable (safe default). **Blocks:** Stage 2 only for retention work; real data yes (the redaction and deletion path must be accountable before data exists); production yes.

**Owner approval.** ☐ Approve C ☐ Approve A only (redaction stays unusable) ☐ Approve B ☐ Defer. Questions: who are the named holders of the retention role; do you want individual database roles for them; is a change ticket or second approver required for each redaction? Owner name / date / signature: __________

---

## 5. DEC-3: Retention and deletion policy framework

**Decision required.** Approve the mechanism for each data class and, with a privacy or legal adviser, the periods. **No period, legal duty or compliance claim is made in this pack.** All `delete_after` values remain unset until approved; nothing in the code sets one.

**What exists.** Columns `archived_at`, `delete_after` (CHECK: later than creation), `retention_hold`, and the audited note redaction. **What does not exist:** any retention job, any deletion path (activities are append-only; parents with activities cannot be deleted by design), any enforcement of holds, a notification outbox (migration 0010), an audit writer, per-record keys.

**Mechanisms compared.**
| Mechanism | What it does | Strengths | Weaknesses |
|---|---|---|---|
| Physical deletion | Remove rows | Clear, final | Needs a controlled delete path the database currently forbids; deletes evidence; backups still hold copies until they expire |
| Cryptographic erasure | Destroy the key so ciphertext is unreadable | Reaches backups | The implemented keys are shared per key version, not per record, so erasing one record's data by key destruction is **not possible**; it only works for an entire key version after all its rows are re-encrypted or deleted and backups expire |
| Redaction | Null the sensitive content, keep the shell | Keeps a minimal audit shell (type, status, time, actor) | Implemented only for activity notes; record-level redaction (names, contact data, free text) is not built |
| Retention hold | Suspends deletion for a record | Needed for disputes or investigations | Column exists; no job honours it yet; who may set or release a hold is undecided |

**Framework by data class (mechanism recommended; period always [OWNER/LEGAL]).**
| Data class | Recommended mechanism | Period | Questions to put to the adviser |
|---|---|---|---|
| General enquiries | Redact personal content first, then delete the row | [OWNER/LEGAL] | Different clock for unanswered enquiries? Any duty to keep? |
| Appointment requests, never confirmed | Same | [OWNER/LEGAL] | Same |
| Appointment requests that led to a confirmed appointment | Archive; link to later client records decided with Module C | [OWNER/LEGAL] | Professional record-keeping duties |
| Enquiry activities and notes | Redact note content; keep the shell as audit; delete shell with the parent only through a controlled path (to be designed) | [OWNER/LEGAL] | Whether notes may be kept at all |
| Notification outbox | Delete after send plus a technical window | Technical value [OWNER] | None legal expected, owner confirms |
| Audit records | Separate shorter or longer clock, contain no personal data by design | [OWNER/LEGAL] | Security-investigation need versus minimisation |
| Encrypted backups | Expire by the backup schedule; destroy retired keys afterwards; decide whether deletions must propagate | Bound by the hosting service's backup retention [OWNER/LEGAL] | Whether deleted data may remain in backups for a stated time |

**Recommendation.** Approve the *approach* now (redaction-first, controlled physical deletion by a dry-run-by-default job, holds respected, crypto-erasure only at key-version level), and leave every *period* unset until your adviser reviews it. Technical reason: the approach determines schema and job design (deletion path, hold enforcement, record-level redaction) and is needed before Stage 2 retention groundwork; the periods are data and can be configured later without code changes.

**Dependencies and postponement.** If the approach is postponed, Stage 2 can build the outbox and notifications but must not start retention groundwork. If periods are postponed, real data must not be stored. **Blocks:** Stage 2 (approach only, for retention work); real data yes (approach and periods and a privacy notice); production yes.

**Owner approval.** ☐ Approve the approach ☐ Approve with changes ☐ Defer. Periods (fill in only after adviser review): enquiries ____ requests (unconfirmed) ____ requests (confirmed) ____ notes ____ outbox ____ audit ____ backups ____. Who may set or release a retention hold: ______. Owner name / date / signature: __________

---

## 6. DEC-4: Encryption key custody and rotation

**Decision required.** Name who holds, stores, backs up, rotates and retires the keys, and what happens after a compromise.

**What exists (checked in `config.ts`, `crypto.ts`, `runtime.ts`).** Two key families, both supplied by environment variables and never stored in the database: *data keys* (`ENQUIRY_DATA_KEYS`, versioned, AES-256-GCM, current version via `ENQUIRY_DATA_KEY_CURRENT`) and *blind-index keys* (`ENQUIRY_BLIND_INDEX_KEY` or the versioned `ENQUIRY_BLIND_INDEX_KEYS`, HMAC-SHA-256). The loader refuses weak, duplicate or reused keys (including the MFA key) and fails closed when enabled storage is misconfigured. No code generates, rotates, backs up or retires a key; `data_key_registry` holds bookkeeping only and nothing writes to it.

**Why the two families differ.** A lost **data** key makes the data permanently unreadable; a leaked data key plus a database copy exposes the content. A leaked **blind-index** key does not reveal content directly but lets an attacker with a database copy test guesses: a mobile number has only about four billion possibilities, so the whole set could be enumerated offline. They need separate custodians and separate storage so one mistake or one compromised person cannot expose both.

**Recommendations (no keys were generated, replaced or rotated for this pack).**
| Area | Recommendation |
|---|---|
| Named custodians | Two named people per family (primary and deputy); one person must not be the sole holder of both families; the database administrator should not hold the data keys. Names: [OWNER] |
| Storage and access | Environment secrets in the hosting provider's sensitive-variable store (or another store you approve); never in Git, the database, tickets, chat or logs; read access only by the deployment identity; changes need a second person |
| Separation of duties | Key custodian (holds keys) differs from database administrator (holds the backups) and from the person who reads enquiries in the portal |
| Backup and recovery | A sealed offline copy of every active and still-needed retired key, kept **apart from database backups**; a restore drill on synthetic data proves backup plus keys decrypt; repeat after any key change |
| Rotation frequency | **Your decision.** Options: a fixed calendar interval; event-driven only (custodian change, suspected exposure); both. I do not propose a number: no legal or technical source in this project fixes one. A technical limit also applies: random-IV AES-GCM should not be used for an unbounded number of encryptions under one key, so a rotation rule must exist even if event-driven |
| Emergency compromise response | Stop writes (disable storage), rotate the affected family, re-encrypt (data) or re-index (blind), verify, retire the old key, assess notification duties with the adviser, keep evidence. Needs the re-index and re-encrypt jobs (DEC-5) |
| Key version management | New version added alongside the old; current version switched; old version kept until no row and no backup that needs it remains; retire in `data_key_registry` and destroy copies |
| Old-key retirement | Only after verification counts show no row uses it and every backup that contains rows encrypted with it has expired or been re-created |

**Controls required before any confidential enquiry information is stored:** named custodians and deputies; keys generated by the custodians (not by the assistant) on a trusted machine; stored in the approved secret store; sealed offline copy made; restore drill passed; rotation rule and compromise runbook written and tested on synthetic data; encrypted database backups stored apart from keys; storage flag enabled only by an owner-approved change.

**Postponement.** Safe to defer while storage stays off. **Blocks:** Stage 2 no; real data yes; production yes.

**Owner approval.** ☐ Approve ☐ Approve with changes ☐ Defer. Data-key custodians: primary ______ deputy ______. Blind-index custodians: primary ______ deputy ______. Secret store: ______. Rotation rule chosen: ______. Owner name / date / signature: __________

---

## 7. DEC-5: Blind-index re-indexing

**Decision required.** Decide whether to build a dedicated re-index job and when.

**Why rotation can force re-indexing.** A blind index is an HMAC under a key. Change the key and every stored index no longer matches what the application computes, so lookups and duplicate detection miss existing rows. The implementation stores `bidx_key_version` per row, looks up under every configured version during a transition, refuses to relabel a row without regenerated indexes, and classifies rows indexed under a retired key as unmatchable (`blindIndexVersionStatus`). It does **not** contain the job that rewrites old rows.

**Risks of missing or incomplete re-indexing.** Duplicates are not detected across rows still on an old version once that key is retired; a retired key cannot be retired safely while any row uses it; an emergency rotation after a compromise would leave old rows indexed under the compromised key, which defeats the purpose; partial runs without verification leave an unknown mix.

**Duplicate detection across versions.** Works during the transition only because every configured version is queried (`blindIndexLookup`) and old keys stay configured. After retirement, unmatched old rows are detectable but cannot be matched. Tested on PGlite; the helpers are not yet called by any request path.

**Migration and rollback considerations.** Re-indexing needs the plaintext mobile and email (so it must decrypt), so it must run where the data key is available and be re-runnable (batch, checkpoint, idempotent). Rollback is possible only while the old key is still configured: the old index values can be regenerated. Ordering: introduce the new key, switch the current version, re-index in batches, verify counts per version, retire the old key last. Re-encryption of data keys is independent of re-indexing (different version columns) but both are usually done in the same maintenance window.

**Verification and audit requirements.** Dry-run mode; per-batch counts only (no personal data); a verification query that shows zero rows on the old version; an audit entry per run and per batch; a stop/resume record; a final report kept with the change record.

**Recommendation.** Build it, as a separate small stage that also covers re-encryption, **before any real data is stored**, and not as part of Stage 2's notification work. Technical reason: it is what makes emergency rotation possible; without it the compromise response in DEC-4 cannot be carried out.

**Blocks:** Stage 2 **no** (Stage 2 does not rotate keys); real enquiry storage **yes** (an incident could not be handled); production yes. Postponing is safe while storage is off. **Not implemented in this task.**

**Owner approval.** ☐ Build before real data ☐ Build later (storage stays off until then) ☐ Do not build (not recommended). Owner name / date / signature: __________

---

## 8. DEC-6: Database application role and grants

**Decision required.** Approve the role model and grants. No GRANT, REVOKE, ALTER ROLE or migration was run for this pack.

**What exists.** `verifyEnquiryApplicationRole` (read-only) checks that the application role is not a superuser, not BYPASSRLS, not an owner of any enquiry object, not a member of the owner role, has no DELETE, TRUNCATE, REFERENCES or TRIGGER privilege on the enquiry tables, no UPDATE on activities and no EXECUTE on the redaction function. `0009` revokes TRUNCATE and the redaction EXECUTE from PUBLIC and grants nothing to any named role. The three guard functions are SECURITY DEFINER with a fixed search path so the application role needs no identity-table privilege. Whether the **existing** PPMS tables (users, appointments, audit_logs, and so on) are accessed by a least-privilege role in any real deployment is **not reviewed or verified**; no deployment exists.

**Recommended role model.**
| Role | Purpose | Owns | Login | Privileges |
|---|---|---|---|---|
| `ppms_migrator` (owner) | Runs migrations only | all schema objects | Yes, from a controlled machine or CI job; not used by the running app | everything it owns |
| `ppms_app` (runtime) | The running application | nothing | Yes | `enquiries`, `appointment_requests`, `data_key_registry`: SELECT, INSERT, UPDATE. `enquiry_activities`: SELECT, INSERT only. No DELETE, TRUNCATE, TRIGGER, REFERENCES. No EXECUTE on the redaction function. USAGE on the schema. Equivalent least-privilege grants on the existing PPMS tables need their own review |
| `ppms_retention` | Redaction and (later) the retention job | nothing | Yes, named holders under change control | EXECUTE on `enquiry_activity_redact_note`; no table privileges |
| optional read-only reporting role | Counts and verification | nothing | Yes | SELECT where needed |
Function EXECUTE: redaction only to the retention role; guard helper not to PUBLIC (already so); trigger functions cannot be called directly. Triggers: only the owner can create, disable or drop them, which is why the application must not be the owner. Migration and runtime use **separate connection strings** (`DATABASE_URL` for runtime; a separate migration URL used only by the runner).

**Why the application role must not own sensitive tables or hold extra privilege.** An owner can disable triggers, drop constraints, truncate, change grants and replace the guard functions, so one SQL-injection or application bug would remove every database protection built in Stage 1. Extra privileges (UPDATE on activities, DELETE, TRUNCATE) turn the append-only and audit protections into promises the database no longer keeps.

**Verification.** Owner-run, read-only: `ENQUIRY_APP_DB_ROLE=<role> npm run enquiry:verify-schema`; the output lists every check as PASS or FAIL and the owner keeps it with the change record.

**Postponement.** If the role model is unapproved, no stage that writes enquiry data may be deployed, because the protections depend on it. **Blocks:** Stage 2 for any stage that writes data (design needs the model; code that only reads or prepares does not); real data yes; production yes.

**Owner approval.** ☐ Approve the model ☐ Approve with changes ☐ Defer. Role names and holders: runtime ______ migrator ______ retention ______. Owner name / date / signature: __________

---

## 9. DEC-7: Historical exposure of the earlier migration 0009

**Decision required.** Approve the verification you or a delegate will run, and pre-approve (or not) the categories of repair.

**Method.** Repository, CI metadata and documents only. No database was contacted or inspected.

**Classification.**
1. **Confirmed disposable.** GitHub Actions `postgres:16` service containers, one per run (earlier feature-branch runs applied the earlier 0009 through the identity schema test; the containers are destroyed with the runner). PGlite in-memory databases in every test run. Local PostgreSQL 18.6 test clusters created and deleted during the work (their names appear in the task reports).
2. **Confirmed persistent.** **None.** `DEPLOYMENT_STATUS.md` and `DATABASE_STATUS.md` record no hosted staging database, no Neon project and no PPMS production database. The public website's production database is outside PPMS and has never been a migration target in this repository.
3. **Unknown or undocumented.** Any database someone may have migrated by running `db:migrate` or `db:migrate:local` with Stage 1 code before the runner change (a Neon branch, a laptop database, a copy or restore). The repository keeps no migration history table and no run log, so **an environment is not assumed safe merely because the repository has no evidence about it.** The migration guard names a Neon staging target (`ppms_staging`); whether it exists is not established by the repository.

**Owner-operated read-only procedure** (full text: `docs/ppms/ENQUIRY_SCHEMA_VERIFICATION_RUNBOOK.md`). In summary: do not migrate or roll back anything; check whether the four tables exist; record who ran the migration, when and where, from your own records and the host's activity log; run `DATABASE_URL=<database> npm run enquiry:verify-schema` (SELECT statements only, read-only connection); a database with the earlier version fails the `column:`, `column-no-default:`, constraint, trigger, function and owner checks, while the corrected version passes all; compare the 0009 hash pinned in `src/lib/enquiry/migration-hashes.json` where you have the original file; record the result without pasting connection strings.

**If the earlier 0009 is detected.** Stop; do not repair on your own. Escalate for a separate, explicit approval of a repair plan. The plan depends on what the database holds: (a) empty tables or synthetic data only: roll back with the down file and apply the corrected migration, after a backup; (b) tables with rows: write and review a forward-only repair script (never the down file), back up first, test the script on a restored copy, then apply; (c) real client data in those tables would contradict the owner decision that no real enquiry data may be stored yet and must be treated as an incident (assess, contain, involve the adviser). Every repair requires explicit approval and a restore point.

**Recommendation.** Approve the procedure now; ask each person who could have migrated a database to run it and report the output; keep repair unapproved until a database is actually found. **Blocks:** Stage 2 no; real data yes (verify first); production yes.

**Owner approval.** ☐ Approve the procedure ☐ Approve with changes. Environments to verify and who runs it: ______. Owner name / date / signature: __________

---

## 10. Additional security and operational review

Statuses: **Verified fixed** (a test or run I could inspect proves it), **Partially fixed**, **Outstanding**, **Not independently verified**, **Owner decision required**. I did not accept a previous report's word alone.

| Item | Status | Evidence and remaining gap |
|---|---|---|
| Redaction identity attribution | Partially fixed; Owner decision required (DEC-2) | The claimed-identity route is closed (real-PostgreSQL adversarial test, CI green on 16.16). The requested administrator remains application-asserted by design; the audit row says so. |
| SECURITY DEFINER function permissions | Verified fixed | Redaction function executable by nobody by default; guard functions definer with fixed search path; helper not PUBLIC; verification checks these (`schema-verification.ts`, tests). Residual: the owner decides who gets EXECUTE. |
| Blind-index rotation readiness | Partially fixed; Owner decision (DEC-5) | Versioning, lookup across versions and relabel guard exist and are tested; the re-index job does not exist. |
| Idempotency integration into request paths | Outstanding | `evaluateIdempotentReplay` and the fingerprint column exist and are unit-tested, but **no code outside tests calls them** (no request path exists). Must be wired and tested end to end in the submission stage; the first-write race (two simultaneous identical requests) relies on the unique `idempotency_hash` index and needs a concurrency test then. |
| Startup validation and application-wide failure impact | Verified as designed; Owner decision required | With storage enabled and invalid configuration the whole application returns HTTP 500 at startup (observed on the built app, including pages unrelated to enquiries). Acceptable only if you prefer fail-closed over partial availability; alternative is a separate enquiry-only failure mode (more code, more ways to run unsafely). Recommend keeping fail-closed. |
| Actor and assignee role changes after assignment | Outstanding (low) | Roles are checked when assigned or recorded, not re-checked when a role is later removed. Compensating control: re-check at action time in the application and a periodic report; a trigger on role changes is possible but heavier. |
| PostgreSQL owner and superuser trust boundary | Not fixable by design; Owner decision (DEC-2, DEC-6) | Owner and superusers can disable triggers or change privileges. Compensating checks: owner role kept out of the application, verification commands, change control. |
| Default test-run reliability | Verified fixed locally; Not independently verified elsewhere | Default `npm test` passed 901/901 twice with a memory-bounded default; `npm run test:unlimited` still fails from out-of-memory (kept as opt-in). The heuristic depends on free memory at start; other machines are untested. |
| PostgreSQL 16 and 18 compatibility | Verified for the enquiry and existing PostgreSQL suites | Local 18.6 and CI 16.16, 26 tests each, same per-file counts. **Not verified:** PostgreSQL 17, any managed provider (including Neon), connection poolers. |
| CI test coverage and historical SHA validation | Verified | CI run on `0d82802` green (901 tests; 26 PostgreSQL tests; `qa:validate` with full history). Limit: the validator proves a recorded commit exists, not that the recorded test result is true; results are recorded by the author. |
| MFA for portal roles (DEC-014 mandates MFA for every portal role before real enquiry data) | **Outstanding** | `isMfaRequiredForRole` returns true only for SUPER_ADMIN, and for PSYCHOLOGIST only when the mode is `required`; **STAFF is not required to use MFA**, and STAFF has no portal login path or permissions at all yet. Must be closed before real data. |
| Audit integrity | **Outstanding** | `audit_logs` has no append-only trigger (only `appointment_history` and `enquiry_activities` do), and no code writes enquiry audit rows yet. Recommend an immutability trigger on `audit_logs` and write-only privilege for the application, decided with DEC-1/DEC-6. |
| Key and notification security | Outstanding (later stages) | No notification code exists; design requires minimal-content emails. |

## 11. Stage 2 readiness matrix
Stage 2 (as described in the audit: migration 0010, transactional notification outbox, processing, retention groundwork) is **not authorised by this pack**.

| Gate | Current status | Evidence | Required action | Blocks Stage 2? | Blocks real data? |
|---|---|---|---|---|---|
| Database schema integrity | Strong for the four tables | CI green on PG 16.16 and local 18.6; verification tooling; 0001-0008 hash-pinned | Run runbook on any persistent database (DEC-7) | No | Yes (until DEC-7 done) |
| Encryption and key custody | Utility ready; custody undefined | `crypto.ts`, `config.ts`; no custodians, store or drill | DEC-4 | No | **Yes** |
| Blind-index readiness | Versioning only | tests; no re-index job | DEC-5 | No | **Yes** |
| Authentication and MFA | Partial | MFA required for SUPER_ADMIN and conditionally PSYCHOLOGIST; STAFF not required and no login path | Define STAFF login and mandatory MFA for every portal role (DEC-014) | No (Stage 2 builds no portal) | **Yes** |
| Role-based access control | Database layer only | guard triggers and role checks; no portal authorization code | Build and test portal authorization in the portal stage | Partly (outbox needs none) | **Yes** |
| Database least privilege | Verification exists; roles undecided and unconfigured | `verifyEnquiryApplicationRole` | DEC-6 | Yes for any data-writing stage | **Yes** |
| Audit integrity | Incomplete | `audit_logs` mutable; no enquiry audit writer | Immutability trigger, writer, DEC-1 events | Yes (Stage 2 retention and outbox events need it) | **Yes** |
| Appointment lifecycle policy | Proposed, unapproved | matrix in DEC-1; history table not built | DEC-1 | **Yes** | **Yes** |
| Retention and deletion | Not built; approach unapproved; no periods | `delete_after` unset; no job, no deletion path | DEC-3 | Yes for retention groundwork | **Yes** |
| Notification security | Design only | design section 7; no code | Build minimal-content outbox in Stage 2 under review; confirm mailbox disclosure in privacy notice | n/a (it is Stage 2) | **Yes** |
| Backup and recovery | Not started | `DEPLOYMENT_STATUS.md`: no hosted database, no backups | Choose hosting, encrypted backups, restore drill with keys held separately | No | **Yes** |
| Migration verification | Good | manifest, scope gating, read-only verify command, CI | Run verify on every persistent database | No | Yes |
| Privacy/legal review | Not started | design lists items for adviser | Adviser review of notices, retention, lawful basis, disclosure of Gmail use; no claim made here | No | **Yes** |
| Incident response | Outline only | design section 13 outline | Written, tested procedure with named contacts; needs DEC-4/DEC-5 | No | **Yes** |
| Operational monitoring | Not started | none; startup validator logs configuration errors only | Alerts for failed notifications, repeated failures, schema-verification drift | No | **Yes** |

No row claims production readiness. Production additionally depends on the existing project blockers (hosting decision, HTTPS and cookie verification, rate limiting store, and so on in `PROJECT_STATUS.md`).

## 12. Recommendations by priority
**Approve immediately (low cost, unblocks design):** DEC-1 (matrix approved, disputed move stays blocked, history table planned), DEC-6 (role model), DEC-7 (procedure), the *approach* part of DEC-3.
**Can safely stay deferred while storage is off:** key rotation interval (DEC-4), retention periods (DEC-3), per-person database roles (DEC-2 option B detail), the re-index job build date (DEC-5, must precede real data).
**Block Stage 2:** DEC-1, the DEC-3 approach (for retention groundwork), DEC-6 (for any data-writing work), and the audit-integrity design.
**Block real enquiry storage:** all of DEC-1 to DEC-7, STAFF MFA and portal authorization, backups and restore drill, privacy/legal review, incident response, monitoring, and the build of the audit writer and re-index job.
**Block production:** everything above plus the project-level blockers (hosting, HTTPS verification, rate limiting, legal and privacy sign-off).

| Priority | Item |
|---|---|
| Critical | Real data must not be stored until DEC-4, DEC-5, DEC-6, DEC-3 and the privacy/legal review are complete. Any database found with the earlier 0009 must be escalated before use. |
| High | DEC-1 (confirmation-history), `audit_logs` immutability, STAFF MFA and portal authorization, idempotency wiring, backups and restore drill |
| Medium | DEC-2 role attribution detail, actor-role-change re-checks, monitoring, startup failure policy |
| Low | Test-run heuristic on other machines, PostgreSQL 17 and provider compatibility checks, free-text notes in `data_key_registry` |

## 13. Unresolved questions for the owner
1. Approve the DEC-1 matrix; may RESCHEDULED return to discussion (and via history table)? May STAFF close or cancel requests?
2. Who are the named holders for the retention role and the key custodians and deputies?
3. Do you want individual database roles for the few people who run retention, or one controlled role?
4. Which secret store and which backup location will you approve (no vendor is assumed or purchased here)?
5. Which rotation rule (calendar, event, both) and which compromise-notification process, with your adviser?
6. Retention periods per data class, and whether notes may be kept at all [OWNER/LEGAL].
7. Which databases may have been migrated with Stage 1 code, and who will run the runbook?
8. Do you accept fail-closed application-wide startup failure when enabled storage is misconfigured?
9. Should portal MFA be required for every role including STAFF (DEC-014 says yes) and when does STAFF get a login?

## 14. Final recommendation
**B: ready with outstanding questions.** The technical foundation is verified and CI-green; what remains is policy that only you can set (sections 3 to 9) plus later-stage engineering (confirmation history, audit writer and immutability, idempotency wiring, re-index job, portal authorization and MFA, backups). This pack does not authorise Stage 2, does not enable storage and does not claim production readiness. Implementation stops until you give explicit instructions.

### Approval record
| Decision | Approved option | Conditions | Owner signature | Date |
|---|---|---|---|---|
| DEC-1 | | | | |
| DEC-2 | | | | |
| DEC-3 | | | | |
| DEC-4 | | | | |
| DEC-5 | | | | |
| DEC-6 | | | | |
| DEC-7 | | | | |
