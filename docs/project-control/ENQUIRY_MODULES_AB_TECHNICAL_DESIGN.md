# Enquiry and Appointment-Request system – technical design for Modules A and B

Status: **DESIGN ONLY – awaiting owner approval of implementation.** Baseline `integration/ppms-phase1` at `47b4c5a` when written (historical; the implementation baseline for Stage 1 was `8bf508f`, see `PREREQUISITES_COMPLETION_2026-11-30.md`, and the remediation baseline `ee8da71`, see `STAGE1_SECURITY_REMEDIATION_REPORT.md`). This document authorizes nothing: no code, migration, dependency, deployment, real client-data collection or production change.
Inputs: the specification v1.0, `ENQUIRY_INTAKE_ASSESSMENT.md`, and the owner decisions of 2026-11-30 (recorded as DEC-014). Module C (confidential client intake) is **out of this design** (deferred to the Phase 2 clinical gate).
Rule used throughout: nothing below is a retention period, legal conclusion or cost. Where a value belongs to the owner or to legal advice it is marked **[OWNER/LEGAL]**.

## 1. Dependency verification (owner decision 12)
| Dependency | Finding | Consequence |
|---|---|---|
| M14 S5 (real-PostgreSQL concurrency tests) and S6 (quality gates) | Neither adds a migration or a schema change (plan rows S5, S6). Migration `0009` is therefore free. | No technical blocker; they finish first as instructed. |
| Shared files this work will extend | `schema-verification.ts` (`REQUIRED_TABLES`), `PracticeNav` links, rate-limit constants, audit-action names, email service, role/permission catalogue | Textual merge points only; no behavioural conflict with S5/S6. |
| QA-Foundation Q1 (personas, factories) | Needs two additions for this work: a `staff` persona and an `administrator` persona, plus an anonymous public-submitter helper | Add to Q1 scope before it starts. |
| Q2 (generated credentials) | Required so that new tests never reuse the committed literal password | Hard prerequisite. |
| Q3 (catalogue, test IDs) | Tests for this work should be born with `TC-ENQ-nnn` IDs and the catalogue should hold the acceptance cases in section 10 | Hard prerequisite. |
| Q4 (grouped commands, coverage, concurrency cap) and Q5 (Playwright, axe-core) | Not needed to start implementation, but needed for acceptance: browser and accessibility criteria (section 10) cannot be met without Q5; trustworthy full-suite evidence needs the Q4 concurrency fix | Required before the acceptance gate, not before phase 2 starts. |
| MFA (owner decision 3) | `mfaRequired` today returns true for `SUPER_ADMIN`, per mode for `PSYCHOLOGIST`; `STAFF` can be provisioned but has no practice login path and no MFA rule | Staff authentication and MFA policy must be designed, built and tested; MFA `required` becomes the production setting for every portal role. |

## 2. Architecture
```mermaid
flowchart LR
  V[Visitor browser] -->|HTTPS| P[Public pages: General Enquiry, Appointment Request]
  P --> A[Server Actions: validate, honeypot, rate limit, idempotency]
  A -->|one transaction| D[(PostgreSQL: enquiries, appointment_requests, activities, notification outbox, audit_logs)]
  A -->|field encryption| K[[Key store: env or secrets manager]]
  D --> O[Outbox dispatcher]
  O -->|minimal email| M[SMTP: Dr.VandanaPsychologist@gmail.com]
  M -->|link to login only| W[Staff / Psychologist / Administrator]
  W -->|MFA login| R[Practice portal: Enquiries, Requests]
  R -->|authorize, decrypt on demand, audit| D
  R --> K
  J[Retention job - dry-run by default] --> D
  B[Encrypted backups] -.-> D
```
Trust boundaries: (1) the public internet to the Server Actions (no identity; abuse controls only); (2) the application to the database (only ciphertext for personal fields); (3) the application to the key store (keys never reach the database, browser, logs or Git); (4) the portal session (MFA, role and permission checked server-side on every action). Appointments, patients and availability (PPMS) are not touched by this system, and the patient self-booking portal remains separate (decision 10).

## 3. Data model and migrations
**Implementation note (Stage 1 remediation):** 0009 also carries the activity-specific encryption binding, key-version and blind-index-version columns, request fingerprints, guard triggers and privilege rules described in `ENQUIRY_ENCRYPTION_ARCHITECTURE.md` and `DATABASE_STATUS.md`; where this design differs, those documents describe what is implemented. Migrations are additive and reversible, each with a `.down.sql`, constraints added `NOT VALID` then validated, idempotent guards like `0008`, and entries added to schema verification (tables, validated constraints, indexes). **Proposed numbering:** `0009_enquiry_core` (tables, constraints, indexes) and `0010_enquiry_outbox_and_retention` (outbox, retention columns, key registry). A down migration of a table holding data destroys it, so down files are for local and staging use only and carry that warning.

Common conventions: `id uuid` primary key; `public_id` like `ENQ-XXXXXXXX` / `REQ-XXXXXXXX` from the existing `generatePublicId` alphabet (random, not sequential; adding two prefixes); every personal or free-text field is stored as ciphertext in a column ending `_ct`; no plaintext name, phone, email or free text exists in any column; timestamps `timestamptz`; no IP address is stored.

| Table | Columns (type, notes) |
|---|---|
| `enquiries` | `id`, `public_id` (unique), `status` (check: NEW, CONTACT_PENDING, CONTACTED, CLOSED), `enquiring_for` (check: SELF, CHILD, FAMILY, SOMEONE_ELSE), `age_group` (nullable, check of the 7 spec values), `whatsapp_enabled` boolean, `preferred_contact_method` (check: WHATSAPP, PHONE, EMAIL), `nature_of_enquiry` (check: the 9 spec values), `preferred_contact_time` (nullable, check), `full_name_ct`, `mobile_ct`, `mobile_bidx`, `email_ct` nullable, `email_bidx` nullable, `message_ct` nullable, `privacy_notice_version`, `privacy_ack_at`, `key_version smallint`, `idempotency_hash` (unique), `assigned_to_user_id` nullable FK, `created_at`, `updated_at`, `status_changed_at`, `closed_at`, `archived_at`, `delete_after` (null until a schedule is approved), `retention_hold boolean default false`. Checks: `EMAIL` as preferred method requires `email_ct` not null; `closed_at` set when CLOSED. |
| `appointment_requests` | same identity, contact, consent and lifecycle columns as `enquiries` plus: `status` (check: REQUEST_RECEIVED, UNDER_REVIEW, CONTACT_PENDING, AVAILABILITY_DISCUSSION, CONFIRMED, RESCHEDULED, CANCELLED, CLOSED), `age_group` **not null**, `counselling_type` (check: INDIVIDUAL, COUPLES, FAMILY), `preferred_date` date nullable, `preferred_time` (not null, check), `guardian_name_ct` nullable, `relationship_ct` nullable, `occupation_education_ct` nullable, `reason_ct` nullable, `previous_counselling` (nullable, check: YES, NO, PREFER_NOT_TO_SAY), `previous_detail_ct` nullable, `referral_source` (nullable, check of the 8 spec values), `referral_detail_ct` nullable, `confirmed_at`, `confirmed_by_user_id` FK. Checks: **`status = CONFIRMED` requires `confirmed_by_user_id` and `confirmed_at`** (a request can never become confirmed without a named authorized user); guardian fields required when `age_group` is below 13 or 13–17 or `enquiring_for` is CHILD; `previous_detail_ct` only when `previous_counselling = YES`. |
| `enquiry_activities` | `id`, exactly one of `enquiry_id` / `appointment_request_id` (check), `activity_type` (check: NOTE, CALL_ATTEMPT, WHATSAPP_SENT, EMAIL_SENT, STATUS_CHANGE, REVEAL_CONTACT), `note_ct` nullable, `from_status`, `to_status`, `actor_user_id` FK not null, `created_at`. Append-only (a trigger like the existing history-no-update trigger forbids update and delete except by the retention job). |
| `enquiry_notification_outbox` | `id`, one subject reference, `template` (check: ADMIN_NEW_ENQUIRY, ADMIN_NEW_REQUEST, CLIENT_CONFIRMATION), `status` (PENDING, SENT, FAILED), `attempt_count`, `next_attempt_at`, `last_error_class` (fixed labels only), `created_at`, `sent_at`. No payload column: the email is rendered from the reference at send time. |
| `data_key_registry` | **(implemented in migration 0009 at the owner's Stage 1 instruction, with primary key (purpose, key_version))** `key_version smallint` primary key, `purpose` (DATA or BLIND_INDEX), `created_at`, `retired_at`, `notes` – no key material, only bookkeeping for rotation. |
| Existing, reused | `audit_logs` (new action names below), `users`, `roles`, `permissions`, `sessions`. |

Indexes: `(status, created_at)`, `(created_at)`, `mobile_bidx`, `email_bidx`, `delete_after` (partial, where not null), unique `public_id`, unique `idempotency_hash`. Duplicate handling: an identical idempotency key replays the original response; a second submission with the same `mobile_bidx` and category inside a short technical window (proposed 10 minutes, a spam-control parameter, not a retention value) returns the existing reference and creates neither a record nor a notification.

Audit actions added: `ENQUIRY_SUBMITTED` and `REQUEST_SUBMITTED` (no actor, metadata is the reference only), `ENQUIRY_VIEWED` (detail opened; list views are not logged), `CONTACT_REVEALED`, `STATUS_CHANGED`, `NOTE_ADDED`, `REQUEST_CONFIRMED`, `RECORD_ARCHIVED`, `RECORD_DELETED`, `KEY_ROTATED`, `ACCESS_DENIED`. No personal data in audit metadata.

## 4. Encryption and key management
- **Algorithm and format:** AES-256-GCM (the same primitive as the existing MFA helper), a fresh random 96-bit IV per field, and **authenticated additional data = table name, column name, `public_id`, key version**, so a ciphertext cannot be moved to another record or column. New envelope `v2.<keyVersion>.<iv>.<tag>.<ciphertext>`; the existing `v1` MFA format and `MFA_ENCRYPTION_KEY` are untouched.
- **Separate keys:** `ENQUIRY_DATA_KEYS` (versioned map of 32-byte keys), `ENQUIRY_DATA_KEY_CURRENT` (the version used for new writes) and `ENQUIRY_BLIND_INDEX_KEY` (a separate secret used for HMAC-SHA256 over the normalised mobile or email, to allow duplicate detection and lookup without storing plaintext). Keys are never derived from each other.
- **Where keys live:** environment secrets of the hosting provider or an approved secrets manager (marked sensitive); never in Git, the database, logs, error reports, the browser or analytics. Startup in a production-like build **fails closed** if a key is missing, malformed or the wrong length (same pattern as `PSYCHOLOGIST_MFA_MODE`).
- **Key custody and loss:** losing a key makes the data unreadable. The owner keeps a sealed offline copy of every active and still-needed retired key, stored separately from database backups. Procedure and holders **[OWNER]**.
- **Rotation:** (1) generate a new version and register it; (2) deploy with the new current version, so new writes use it while old rows remain readable; (3) run the re-encryption job `enquiry:rekey` (batched, resumable, idempotent, dry-run first, audited) until no row uses the old version; (4) verify by sampling and by a full count; (5) retire the old key only after every backup that contains it has expired or been re-created, then destroy it (this also makes expired backups unreadable). Blind-index rotation uses a dual-index window so lookups keep working. **Rotation interval [OWNER/LEGAL]**; rotation is also mandatory after any suspected exposure.
- **Use of plaintext:** decryption happens only server-side, inside an authorized, MFA-verified portal action; ciphertext and plaintext are never sent to the browser except the single value the user explicitly revealed; list screens show masked contact values; every reveal writes `CONTACT_REVEALED`. Error reporting and logs never receive field values.
- **Tests:** per-run generated keys in tests; tamper tests (changed AAD, changed record id, changed column, truncated payload); wrong-key and retired-key tests; rotation test including a resumed interrupted run.

## 5. Roles and permissions
All portal roles require MFA before any enquiry data is available; the production setting is `PSYCHOLOGIST_MFA_MODE=required`, and the policy is extended so `STAFF` and `SUPER_ADMIN` always require it. Clinical permissions stay denied for every role (unchanged).

| Operation | Anonymous | SUPER_ADMIN (administrator) | PSYCHOLOGIST | STAFF | PATIENT |
|---|---|---|---|---|---|
| Submit a general enquiry or an appointment request | yes (abuse-controlled) | – | – | – | – |
| List and open enquiries and requests (masked contact) | no | yes | yes | yes | no |
| Reveal contact details (audited) | no | yes | yes | yes | no |
| Change status of an enquiry | no | yes | yes | yes | no |
| Change request status up to AVAILABILITY_DISCUSSION, RESCHEDULED, CANCELLED, CLOSED | no | yes | yes | yes | no |
| **Mark a request CONFIRMED** | no | yes | yes | **no** | no |
| Add notes and follow-up activity | no | yes | yes | yes | no |
| View audit and access logs | no | yes | no | no | no |
| Archive or delete a record, run retention, rotate keys, manage users | no | yes (with recorded reason) | no | no | no |
| Anything about PPMS patients, appointments, availability, clinical or (future) intake records | no | per existing rules | per existing rules | **no** | own only (existing) |
Permission names: `ENQUIRY_VIEW`, `ENQUIRY_UPDATE`, `ENQUIRY_NOTE`, `ENQUIRY_REVEAL_CONTACT`, `REQUEST_CONFIRM`, `ENQUIRY_AUDIT_VIEW`, `ENQUIRY_ADMIN`. Where Dr. Vandana is the only user she holds `SUPER_ADMIN` and `PSYCHOLOGIST` on one account; no extra accounts are required.

## 6. Public forms and submission flow
- Two separate pages and actions: General Enquiry (spec module A fields) and Appointment Request (module B fields; `/book-appointment` converted). Consultation mode is not offered. Age-group, category and option lists come from server-side configuration (never from client flags), as the existing form does.
- Flow: honeypot, rate limit (per IP, fail-closed in production), idempotency key (hidden field generated per page load), zod validation (strict, length-limited, normalised), duplicate check, **one transaction** (record, activity, outbox rows, audit entry), then the response with the reference. A notification failure never fails the submission.
- Success message states that the form is not an appointment confirmation. An appointment request is created in `REQUEST_RECEIVED` and can only leave it through an authenticated portal action; no code path sets `CONFIRMED` outside the confirm action (enforced by a database check and tested).
- **Free-text limits (proposed):** brief message 300 characters, reason for counselling 300, previous-experience detail 200, referral detail 100, guardian name 80, relationship 60, occupation 80, internal note 1000. Control characters are stripped; text is Unicode-normalised; URLs are rejected; sequences that look like national ID, card or bank numbers are rejected with a fixed message. Mobile, email and name use format validation only. No keyword scanning or interpretation of content is performed (that would be clinical analysis, which is out of scope).
- **Sensitive-information warnings:** the privacy notice from the specification is shown next to every free-text field, with the emergency notice ("not for emergency assistance") and a note that minors' details must come from a parent or guardian. The notice version is stored with each submission.
- Accessibility and design follow the existing system: labelled fields, 44 px targets, progress indicator for the longer request form, announced errors, no third-party scripts or analytics on these pages.

## 7. Notification workflow
1. Submission commits the record and outbox rows together.
2. The dispatcher (reusing the existing SMTP service and its error classification) sends **admin email**: to the canonical practice address `Dr.VandanaPsychologist@gmail.com`, subject `New enquiry ENQ-XXXXXXXX` or `New appointment request REQ-XXXXXXXX`; body = reference, kind, received time and a link to the portal login page for that item. **No name, phone, email, category, date or message** (owner decision 11; this is stricter than the specification).
3. **Client confirmation** only when the visitor gave an email: the approved wording, the reference ID, and the statement that submission does not confirm an appointment. Without an email the on-screen message is the confirmation. No WhatsApp automation.
4. Failures retry with back-off; only a fixed error class is logged; after the limit the item shows "notification not sent" in the portal. The email provider sees only metadata; this and the use of a Gmail mailbox are disclosed in the privacy policy.
5. The link goes to the normal login (with MFA); it grants nothing by itself.

## 8. Data lifecycle, retention, archival and deletion (design only; **no period is set here**)
Lifecycle: ACTIVE (open or in progress) -> CLOSED (`closed_at`) -> ARCHIVED (read-only; free text and notes removed or sealed first, contact data kept encrypted only if still needed) -> DELETED (rows removed; keys and backups follow). `retention_hold` suspends every automatic step (legal or incident preservation).
Proposed schedule for owner and legal review – every period is a decision, not a proposal of mine:

| Data class | Trigger event | Period | Action | Open questions |
|---|---|---|---|---|
| General enquiry, never progressed | `closed_at` or last activity | **[OWNER/LEGAL]** | archive, then delete | Does an unanswered enquiry have a different clock? |
| Appointment request, never confirmed | `closed_at` | **[OWNER/LEGAL]** | archive, then delete | Same as above |
| Appointment request that led to a confirmed appointment | closure of the request | **[OWNER/LEGAL]** | archive; link to later client records is decided with Module C | Professional-body record-keeping duties |
| Free text, internal notes, follow-up notes | closure | **[OWNER/LEGAL]** | remove first (shorter than the record) | Whether notes may be kept at all |
| Activity and access audit logs | event date | **[OWNER/LEGAL]** | delete | Security-investigation needs versus minimisation |
| Notification outbox rows | send date | technical value **[OWNER]** | delete | – |
| Backups containing any of the above | backup date | bound by the backup retention that hosting allows **[OWNER/LEGAL]** | expire; destroy retired keys afterwards | Whether deletions must propagate to backups |
Mechanism: `delete_after` is computed from the approved schedule at closure; a scheduled retention job runs **dry-run by default**, processes in batches, skips held records, writes an audit entry per batch (counts only), and a verification query proves no expired row remains. Individual requests (access, correction, erasure) follow a documented manual procedure performed by `SUPER_ADMIN`, producing a single audited, single-record result; **no bulk export exists**.

## 9. Backups and restoration
Encrypted backup, stored separately from the keys; field-level encryption already keeps personal fields as ciphertext even in a plain dump, so backup encryption is a second layer. Backup frequency, recovery-point and recovery-time targets and the provider's guarantees **[OWNER, after the hosting research in section 12]**. Restoration is a tested procedure, not an assumption: restore to a throwaway database, verify row counts, constraints, a sample decryption with the retained key, and that retired keys are required for old backups; evidence recorded with the commit SHA. A local drill (dump and restore on a disposable cluster) is part of the acceptance tests.

## 10. Test and acceptance criteria (cases become `TC-ENQ-nnn` in the catalogue; every result records the exact commit SHA)
| Area | Criteria |
|---|---|
| Functional | Enquiry and request submit and return a reference; required, conditional (guardian) and option validation; invalid mobile/email rejected; duplicate and replayed submissions create one record and one notification; honeypot and rate limit refuse abuse; a request is never `CONFIRMED` at submission |
| Authorization | Anonymous, patient and unauthenticated access blocked on every portal route, Server Action and RSC payload; STAFF cannot confirm, view audit, delete, reach PPMS data; role matrix tested cell by cell; reference IDs cannot be enumerated or looked up publicly |
| MFA | With mode `required` no portal role reaches enquiry data without a verified second factor; STAFF and SUPER_ADMIN included; mode `password_only` is refused at startup in production-like builds when this feature is enabled |
| Data protection | No plaintext personal field in any table or dump (scan test); ciphertext bound to record and column (tamper tests); keys absent from logs, errors, responses and Git (gitleaks and log-capture tests); startup refuses missing or weak keys |
| Rotation and lifecycle | Rotation test including an interrupted and resumed re-encryption; retention dry-run and run on synthetic data; hold respected; deletion verified; audit entries present |
| Input safety | Stored-XSS payloads rendered inert; SQL-like input harmless; length limits; ID/card-number patterns rejected; URLs rejected |
| Notifications | Admin email contains only reference, kind, time and a login link; client email only when an email was given and contains no details; failure retry and portal flag; submission succeeds when email fails |
| Database | Migrations apply, verify, reverse and re-apply on PGlite and a disposable PostgreSQL; schema verification fails closed when a constraint or index is missing |
| Concurrency | Concurrent identical submissions create one record; concurrent status changes resolved by version or lock |
| Browser, accessibility, performance | Playwright flows on mobile and desktop; axe-core with no serious violations on both forms and the portal list; keyboard-only completion; submission and list timings recorded |
| Backup | Local backup-and-restore drill passes with decryption verified |
| Release | All gates of specification section 10; privacy policy approved; legal review recorded; owner approval of the final forms |

## 11. Threat model
| Threat | Asset | Mitigation | Residual risk | Test |
|---|---|---|---|---|
| Spam or bot floods | availability, mailbox | honeypot, per-IP rate limit (fail-closed in production), idempotency, duplicate window, size limits | distributed bots; add CAPTCHA only by owner decision | rate-limit and honeypot tests |
| Reference enumeration | privacy | random 8-character IDs, no public status lookup, detail pages need MFA login | none known | enumeration test |
| Broken access control (staff overreach, IDOR) | all records | server-side permission per action, STAFF limited, audit of denials | admin misuse | matrix tests |
| Stored XSS, injection | portal users | escaped rendering, strict zod, parameterised queries, CSP headers | CSP is moderate today | XSS payload tests |
| CSRF | state changes | Server Action origin check, SameSite cookies | framework defaults only (documented) | cross-origin POST test (planned) |
| Account takeover | portal | mandatory MFA, rate limits, session controls | phishing of the mailbox owner | MFA tests |
| Key theft or loss | all ciphertext | separate keys, secrets manager, fail-closed startup, offline escrow, rotation | compromise of the hosting account | rotation, tamper tests |
| Database or backup leak | ciphertext | field encryption, encrypted backups, keys stored elsewhere | metadata (dates, categories, status) visible | plaintext scan |
| Personal data in logs, errors, analytics, email | privacy | no logging of values, no trackers, minimal emails | provider-side metadata | log-capture tests |
| Phishing using the notification link | admin | link only to login on the real domain, MFA | spoofed lookalike emails | manual review |
| Insider or admin misuse | privacy | reveal and view audit, no bulk export, hold and deletion require reasons | trusted owner | audit tests |
| Over-collection and sensitive free text | privacy | limits, warnings, rejection patterns, minors via guardian | users still type sensitive text | limit tests |
| Retention drift | privacy | scheduled dry-run job, verification query | schedule not yet approved | lifecycle tests |
| Denial of service on the dashboard | availability | rate limits, pagination, indexes | provider limits | performance test |

## 12. Production promotion strategy (nothing here is decided or paid for)
1. **Stages:** local synthetic development, then the private staging repository, then (only on separate owner approval) production. No real client data before every gate below is met.
2. **Mandatory gates before any real enquiry data is stored:** approved privacy policy; approved retention schedule; legal review recorded (including Indian data-protection obligations, owner-arranged); MFA `required` verified for every portal role; key custody and rotation procedure in force; encrypted backup with a successful restoration drill; incident-response procedure agreed and rehearsed; Dr. Vandana's approval of the final forms; security and accessibility results.
3. **Hosting research (to present before asking for approval):** commercial-use terms of the hosting platform; a managed PostgreSQL offering with encryption at rest, point-in-time backups and a region acceptable for the data; a distributed rate-limit store for production; SMTP sending limits; monitoring. Verified terms and prices will be presented as options with sources; none is chosen or purchased now.
4. **Promotion mechanism (options for owner decision, DEC-010 stays in force until then):** (a) a reviewed pull request that brings only the approved Module A/B code into the public repository's production branch from a sanitised branch; or (b) deploy from the private repository to a new production project, with the public site unchanged. Either way the PPMS patient portal stays unreleased and feature-flagged off.
5. **Cut-over and rollback:** a feature flag `ENQUIRY_STORAGE_ENABLED`, default false, keeps today's email-only form as the fallback; release with the flag off, verify, then switch on; rollback is switching it off and reverting the deployment; no destructive migration at release (tables are additive).
6. **Environments:** separate development, staging and production configuration and keys; production keys never exist outside the production secrets store and the owner's sealed copy.
7. **After release:** monitor failures and notification flags, review audit logs on a schedule **[OWNER]**, rehearse restoration periodically, rehearse the incident procedure.

## 13. Security incident response procedure (outline for owner review)
Roles: incident lead (owner), technical responder, legal adviser **[OWNER to name]**. Steps: (1) detect and record the time and source; (2) contain – disable the feature flag, revoke sessions, rotate keys and credentials as needed; (3) assess – scope, data classes, number of records (audit logs and ciphertext help here); (4) preserve evidence and set `retention_hold`; (5) decide legal and notification obligations with the legal adviser (regulator and individuals, within the periods the applicable law requires, **to be confirmed by counsel**); (6) recover – restore from a verified backup if needed, re-key, re-enable; (7) review and record lessons, update the threat model. A short tabletop rehearsal is a release gate. Contact lists and thresholds are **[OWNER]**.

## 14. Items I need from the owner and legal advisers
Retention periods; backup targets; key custody holders and rotation interval; STAFF account holders (if any); wording of the privacy notice and policy; legal review; names for the incident roles; promotion option (4a or 4b) at the right time; hosting decisions after the research.
