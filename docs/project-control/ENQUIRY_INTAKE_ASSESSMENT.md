# Enquiry, appointment-request and client-intake system (spec v1.0) – assessment and proposed architecture

Status: **Owner decisions recorded 2026-11-30 (DEC-014); detailed design for Modules A and B is in `ENQUIRY_MODULES_AB_TECHNICAL_DESIGN.md`; still design-only, no implementation authorized.** Baseline: `integration/ppms-phase1` at `447dc0e` (historical baseline when written; Stage 1 was implemented from `8bf508f`). This document is read-only analysis: **no code, schema, dependency, deployment or production change was made.** Method: reading the enquiry, email, contact, privacy, identity and appointment code and data files, plus project-control documents.

## 0. Owner decisions (recorded 2026-11-30, supersedes the questions in section 5)
1. Build inside the existing PPMS application; DEC-010 stays; a separate, explicitly approved production-promotion strategy is prepared (design doc section 12).
2. Hosting and infrastructure spending is deferred to the production-readiness phase; verified options and costs are researched and presented before any approval is requested.
3. Administrator MFA is mandatory before any real enquiry information is stored.
4. Module C (confidential client intake) is deferred to the separate Phase 2 clinical gate.
5. Local development of Modules A and B on synthetic data only is approved. Production persistence needs an approved privacy policy, retention schedule and legal review.
6. Tagline: "Heal Your Mind,Body & Soul". The existing verified full website address is retained.
7. `/book-appointment` becomes the Appointment Request form; General Enquiry is a separate new form.
8. STAFF permissions are limited to administrative enquiry and appointment-request handling; no clinical intake or confidential client records.
9. No retention periods are invented; a proposed schedule structure is prepared for owner and legal review (design doc section 8).
10. The patient self-booking portal stays separate and optional and is not integrated into the public enquiry workflow.
11. Canonical practice email `Dr.VandanaPsychologist@gmail.com`. Administrator notifications contain minimal information and secure dashboard links, no sensitive client details (stricter than the specification: reference, kind, time and a login link only).
12. M14 S5/S6 and QA-Foundation Q1-Q3 are completed before dependent implementation; dependencies verified (design doc section 1).
Additional mandatory safeguards, all designed in the design document: key management and rotation (4), encrypted backup and restoration (9), strict free-text limits and sensitive-information warnings (6), incident response procedure (13), data lifecycle, archival and deletion (8).

## 1. What exists today (verified in the repository)

| Area | Current implementation |
|---|---|
| Public form | One "Appointment enquiry" form at `/book-appointment` (`src/app/book-appointment/*`, `src/lib/appointment-schema.ts`, `src/data/appointment-enquiry.ts`). Fields: full name, age group (6 options), consultation mode (all three options **disabled**), contact method (only WhatsApp enabled) plus one contact value, preferred weekday, preferred time, brief reason, privacy acknowledgement, hidden honeypot. |
| Persistence | **None, by design.** The action header says it "does not persist or log submitted values". The only output is one SMTP email through `nodemailer` (`src/lib/email/appointment-enquiry.ts`). There is no enquiry reference ID (only an error correlation ID on failures). |
| Spam and abuse | Honeypot, per-IP rate limit (`src/lib/appointment-abuse.ts`; Upstash store required in production), server-side zod validation, framework CSRF defaults. |
| Notification | SMTP via `SMTP_*` and `APPOINTMENT_TO_EMAIL`; Gmail path is untested live. |
| Contact page | Links only (WhatsApp, phone, email, maps, an external Bitly "book instantly" link). `src/lib/contact-actions.ts` builds links; there is no contact form. |
| Database | PPMS identity and appointment tables (27 tables, migrations 0001–0008, executed only locally). **No enquiry, request, client, intake or consent table exists.** Whether the live site's `DATABASE_URL` holds any tables is unknown (NOT_AUDITED). |
| Administration | The PPMS practice portal (psychologist login, dashboard, appointments, patients, availability). Roles exist in the catalogue: `SUPER_ADMIN`, `PSYCHOLOGIST`, `STAFF` ("reserved, no permissions"), `PATIENT`. Audit tables `audit_logs` and `security_events` exist. MFA (TOTP, recovery codes) is implemented but **dormant** (`PSYCHOLOGIST_MFA_MODE=password_only`, DEC-004). |
| Reusable security parts | `generateOpaqueToken`, `hashWithSecret` (token storage pattern used by email verification and reset), `encryptSecret`/`decryptSecret` (AES, today keyed for MFA secrets), rate-limit store with fail-closed production mode, idempotency-key pattern (`booking_idempotency`), audit writer. |
| Trackers | No analytics or advertising script references found in `src`. |
| Privacy policy | `src/data/legal.ts` has a section "Appointment enquiry information" but **no** retention, deletion, sharing/processors, user-rights, withdrawal-of-consent or grievance content, and no mention of Indian data-protection law. |

## 2. Conflicts and gaps between the specification and the repository

1. **Persistence reverses a current privacy posture.** Today nothing is stored; the spec requires a stored enquiry system with an admin dashboard. The privacy policy, retention policy and legal review (which the spec itself requires) must change first.
2. **Production database and hosting.** Storing enquiries on the public website needs a production database with tested backups and production-grade hosting. Nothing like that exists, and **DEC-003 (zero paid services; Vercel Hobby is non-commercial) conflicts** with the spec's production requirements (backups, restoration test, MFA, rate limiting on Upstash). Costs were never verified.
3. **Release path.** PPMS code must never go to the public repository (DEC-010), yet Modules A and B are public-website features. A separate, approved promotion plan is needed.
4. **MFA.** The spec requires MFA for administrative accounts; the approved decision DEC-004 keeps MFA dormant. The code to enable it exists (`PSYCHOLOGIST_MFA_MODE=required`, tested locally).
5. **Clinical-adjacent data.** Module C (confidential intake, consent, psychologist access to client background) falls under the PPMS rule that clinical features wait for the Phase 2 gate (DEC-007; `CLINICAL_ACCESS_ENABLED` must stay false).
6. **Automated booking is out of scope in the spec, yet PPMS already has a patient self-booking portal** (authenticated, request-only, psychologist-confirmed, registration off by default). It needs an explicit statement that it stays a separate optional portal.
7. **Canonical content differs.** Site tagline is "Your Mental Well-being Matters." (three files); the spec says "Heal Your Mind,Body & Soul" (no space after the comma; zero occurrences in the site). Spec address is a shortened form; the site holds a more detailed verified address (flat 201, landmark, pincode 400067, DIGIPIN). Phone and email match the single number and address already used; "Over 6 years" is consistent with "6 years".
8. **Field and option differences.** Age groups: 6 existing options versus 7 in the spec; spec adds enquiring-for, nature of enquiry, WhatsApp-enabled, optional email, guardian fields, counselling type, previous experience, referral source; the existing consultation-mode options (disabled) already match the spec's "do not show online or in-person as confirmed".
9. **Statuses.** The spec's 8 request statuses differ from the PPMS appointment states, which are bound to slots and patient accounts.
10. **Contact data in email.** The spec asks for name and contact details in the admin notification: personal data in a Gmail inbox. Acceptable only if you confirm it and the privacy policy says so.

## 3. Proposed architecture

**Where:** the existing Next.js application and PostgreSQL stack (no new framework, database engine or paid service in development). New logical tables via reversible migrations `0009+`, each with a down file and schema-verification entries:
- `enquiries` (reference `ENQ-XXXXXXXX`, category, preferred contact method and time, status, timestamps) and `appointment_requests` (reference `REQ-XXXXXXXX`, counselling type, preferred date/time, conditional guardian fields, the 8-state workflow). These are **separate from** the `appointments` table (a request has no slot and no account).
- Contact details (mobile, email) stored with **field-level encryption** under a new, separate, versioned data key (not the MFA key), plus a keyed blind index for duplicate detection; free-text fields encrypted; no clinical narrative accepted (guidance text and length limits).
- `follow_up_activities`, `internal_notes` (encrypted), audit entries in the existing `audit_logs`; all changes recorded.
- Later, only after the Phase 2 gate: `clients` (linked to existing identity records to avoid duplicates), `client_intake`, `consent_records` (versioned), `intake_links` (stores a keyed hash of a cryptographically random token, expiry, revocation, single use), reusing the existing token pattern.

**Public forms:** two separate actions (General Enquiry, Appointment Request) as Server Actions with zod, honeypot, rate limit (fail-closed in production), idempotency key (safe duplicate handling), reference ID, fixed safe messages, no analytics. The existing `/book-appointment` becomes the Appointment Request (field changes per spec); General Enquiry is a new form.

**Administration:** new "Enquiries" and "Appointment requests" sections inside the existing practice portal (same session gate, navigation and audit), with search by reference, date/category/status filters, status updates, internal notes, follow-up log. Roles map to existing ones: Administrator = `SUPER_ADMIN`, Practice staff = `STAFF` (permissions to be defined; no access to intake), Psychologist = `PSYCHOLOGIST`. If Dr. Vandana is the only administrator, one account is enough (already supported).

**Notifications:** reuse the SMTP path with new templates: administrator email with reference, name, contact, category and a dashboard link (no narrative); client confirmation by email only when an email was given, otherwise the on-screen message (no WhatsApp automation).

**Security:** all items in spec section 6 map to existing mechanisms except two new pieces: field-level encryption with key management, and the intake-link service (Module C). Verification uses the approved QA-Foundation (personas, test-case catalogue, Playwright, axe-core). Backup and restoration testing cannot be done without a production-grade database (see conflict 2).

## 4. Phasing (recommended)
| Phase | Work | Gate |
|---|---|---|
| 0 | Owner decisions in section 5; privacy and retention wording; legal review arranged | Owner approval |
| 1 | Persistence design review: migrations, encryption design, key management, retention (design and tests only) | Reviewed design |
| 2 | Modules A and B: schema, forms, reference IDs, local tests with synthetic data | Local verification |
| 3 | Admin management in the practice portal (statuses, notes, follow-up, audit) | Local verification |
| 4 | Notifications | Local sink verification, real SMTP only on request |
| 5 | **Module C: only after the Phase 2 gate**, legal review and key management are approved | Separate approval |
| 6 | Security and QA run, staging approval | Owner approval |
| 7 | Production release (needs hosting, database, backups, legal sign-off; separate approval) | Release gates in spec section 10 |
Everything until phase 7 is local, synthetic and zero cost.

## 5. Decisions requested (resolved: see section 0)
1. Build it in the existing PPMS application, and confirm how it will later be promoted to the public website without breaking DEC-010 (recommended: separate approved promotion plan at phase 7).
2. Revisit DEC-003 for the production phase: production hosting, database with tested backups and Upstash will probably need paid or verified-free resources; I will research and quote exact terms before any spend (recommended: decide only at phase 7).
3. Require `PSYCHOLOGIST_MFA_MODE=required` for administrators before real enquiry data is stored (recommended: yes).
4. Module C: defer behind the Phase 2 gate (recommended) or build now with the legal review first.
5. Approve the change from "stores nothing" to "stores enquiries", with a rewritten privacy policy and a legal review before launch (the review is owner-arranged).
6. Canonical content: keep the site's verified address; decide the tagline (the spec's wording has no space after the comma).
7. `/book-appointment` becomes Appointment Request; General Enquiry is a new form.
8. STAFF permissions (recommended: enquiry and request list/update only; no intake).
9. Retention periods for enquiries, requests, notes and intake (needs owner and legal input; I will not invent them).
10. Confirm that the PPMS patient self-booking portal remains a separate optional feature outside the public journey.
11. Confirm contact details in the administrator notification email, and the confirmation-email rule.
12. Sequencing against M14 S5/S6 and QA-Foundation Q1–Q6 (recommended: finish S5/S6 and Q1–Q3 first, because this system reuses their personas, catalogue and E2E tooling).

## 6. Risks
Storing personal data about people seeking psychological help is sensitive even without clinical detail; production hosting and backups are unresolved; legal review and Indian data-protection compliance are not done; MFA is dormant; the privacy policy is incomplete; scope is large (three modules, new roles, encryption).
