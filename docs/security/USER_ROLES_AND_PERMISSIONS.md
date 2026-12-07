# User roles and permissions

Source of truth: `src/lib/identity/constants.ts` (roles, permissions), `src/lib/identity/catalog.ts` (which role holds which permission), `src/lib/identity/authorization.ts` (decisions), `src/lib/practice/session.ts` and `src/lib/appointments/lifecycle.ts` (the practice gate), `src/middleware.ts` (edge redirects), the Server Actions under `src/app`. Status date: 2026-12-07. If this document and the code disagree, the code is right: fix the document.

Status words in this file: **Implemented** (enforced in code and covered by tests), **Partial** (enforced in some places only), **Planned** (approved design, not built), **Missing** (nothing exists).

## 1. Roles that exist

| Role | User type | Created how | Signs in with | Dashboard | Status |
|---|---|---|---|---|---|
| `PSYCHOLOGIST` | the practitioner (Dr. Vandana) | Provisioned by a script by the owner (`npm run db:provision` locally; no hosted provisioning is approved). Not self-service. | email + password; TOTP 2-step verification exists but is **dormant** (`PSYCHOLOGIST_MFA_MODE=password_only` by default; owner decision DEC-022 makes it mandatory later) | `/psychologist/practice` (dashboard, appointments with list and calendar, patients, availability, messages, errors, settings) | Implemented (local only; nothing deployed) |
| `PATIENT` | a client of the practice | Self-registration (`/patient/register`), **disabled by default** (`PATIENT_REGISTRATION_ENABLED=false`); then email verification and a phone OTP | email or mobile + password | `/patient/appointments`, `/patient/account` | Implemented (local only) |
| `SUPER_ADMIN` | platform / practice administrator | Provisioned by script only | email + password + mandatory TOTP (`isMfaRequiredForRole`) | **None.** `/super-admin/*` is disabled in the middleware and answers 404 until its purpose is approved | Partial: role, permissions and MFA rule exist; no login path or screens |
| `STAFF` | reserved operational role | Provisioned by script only (used in tests) | none: there is **no staff login path** | none | Planned: the role exists with **no permissions** (catalog comment: "Reserved operational role. No permissions in Phase 1"); STAFF permissions are an open owner decision |
| Anonymous visitor | website visitor | none | none | public pages, `/book-appointment` public enquiry form, Ask Dr. Vandana AI | Implemented (website features, not part of PPMS) |

Statuses of a user account (`users.status`): `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `DISABLED`. Only `ACTIVE` accounts can sign in. A psychologist can suspend or archive a patient they treat (Patients page); that blocks sign-in and ends the patient's sessions.

## 2. Permissions and who holds them

Ten practice permissions exist; five clinical permissions exist but are **never granted** and are additionally locked by code (`CLINICAL_ACCESS_ENABLED=false`, and clinical access needs mandatory MFA even if enabled).

| Permission | SUPER_ADMIN | PSYCHOLOGIST | STAFF | PATIENT | Used in code today |
|---|---|---|---|---|---|
| `MANAGE_PRACTICE_SETTINGS` | granted | granted | – | – | not checked by any feature (Planned) |
| `MANAGE_CONTACT_SETTINGS` | granted | granted | – | – | not checked (Planned) |
| `MANAGE_LOCATION_SETTINGS` | granted | granted | – | – | not checked (Planned) |
| `MANAGE_APPOINTMENT_SETTINGS` | granted | granted | – | – | **Implemented**: the practice session gate (`loadAuthorizedPracticeSession`, `authorizePracticePsychologist`) requires it for every practice page and action |
| `MANAGE_NOTIFICATION_SETTINGS` | granted | granted | – | – | not checked (Planned) |
| `MANAGE_PUBLIC_SITE_SETTINGS` | granted | – | – | – | not checked (Planned) |
| `MANAGE_USERS` | granted | – | – | – | not checked (Missing: no user-management screen) |
| `MANAGE_ROLES` | granted | – | – | – | used by the provisioning script only |
| `VIEW_AUDIT_LOGS` | granted | granted | – | – | **Implemented** for the Errors page (`error-admin.ts`); the audit log itself has no viewer (Missing) |
| `MANAGE_SYSTEM_SETTINGS` | granted | – | – | – | not checked (Planned) |
| Clinical (5 permissions) | – | – | – | – | locked; no clinical features exist |

PATIENT holds no permissions: patients are authorised by **ownership** (`ownsResource`, the appointment's `patient_user_id`), never by a permission.

## 3. What each role can and cannot do

### PSYCHOLOGIST (Implemented)
- **Can**: see and manage **only their own** appointments (confirm, decline, reschedule and cancel with a mandatory reason, complete, no-show, calendar day/week/month); see and edit **only patients who have booked with them** (profile fields, status), see the patient's contact details and appointment history with them; manage their availability, appointment types and booking rules; view message delivery status and send due messages; read and triage the error log.
- **Cannot**: see another psychologist's appointments or patients (answered as "not found"); read or change a patient's email or mobile (shown, not editable); see clinical notes (none exist); manage users, roles or system settings; change another user's password.
- **API / data boundary**: no REST API. Every Server Action re-checks the session, the practice permission and ownership on the server. Database access is through one application connection; the database does not yet distinguish roles (Planned: least-privilege database roles, S2-B).
- **Sensitive data**: patient name, email, mobile, date of birth, gender and emergency contact are visible to the treating psychologist only. Nothing clinical is stored.

### PATIENT (Implemented)
- **Can**: request, view, cancel and ask to reschedule **their own** appointments; update WhatsApp consent (feature disabled); change nothing about other users.
- **Cannot**: reach any `/psychologist/*` page (edge cookie check plus server-side role check); see other patients' data (tested for isolation at action, authorisation and query level); cancel inside the practice's minimum-notice window.
- **Data boundary**: own rows only, enforced by `patient_user_id` in every query.

### SUPER_ADMIN (Partial) and STAFF (Planned)
- SUPER_ADMIN holds all ten practice permissions but has **no screens and no sign-in path**. STAFF holds nothing. Both are exercised only in automated tests and cannot be used through the website. Enquiry-related STAFF behaviour (for example "STAFF must not confirm appointments") is enforced in the database only for the not-yet-built enquiry module.

## 4. Role and permission matrix by feature

| Feature | Anonymous | PATIENT | PSYCHOLOGIST | STAFF | SUPER_ADMIN | Status |
|---|---|---|---|---|---|---|
| Public website pages, AI assistant, public enquiry form | yes | yes | yes | yes | yes | Implemented (not PPMS) |
| Patient registration and verification | yes (when enabled) | – | – | – | – | Implemented, off by default |
| Patient portal: own appointments | – | own only | – | – | – | Implemented |
| Practice dashboard and appointments | – | – | own patients only | no | no screens | Implemented |
| Patients directory, profile, edit, status | – | – | own patients only | no | no screens | Implemented |
| Availability, booking rules, appointment types | – | – | own practice | no | no screens | Implemented |
| Messages (delivery status) | – | – | own appointments | no | no screens | Implemented |
| Error log (Errors page) | – | – | needs `VIEW_AUDIT_LOGS` | no | no screens | Implemented |
| User and role management | – | – | – | – | no screens | Missing |
| Audit log viewer | – | – | – | – | no screens | Missing |
| Enquiry and appointment-request management, intake (Modules A, B, C) | – | – | – | – | – | Planned (Module C deferred) |
| Clinical notes and records | – | – | – | – | – | Planned, locked |
| Mandatory MFA for PSYCHOLOGIST, SUPER_ADMIN and STAFF | – | – | dormant | not built | rule exists | Planned (DEC-022) |

## 5. Local test accounts

Local only; the scripts refuse any non-local database. No account exists on any hosted or production system.

| Role | Email (reserved `.invalid` domain) | Created by | Password |
|---|---|---|---|
| PSYCHOLOGIST | `psychologist001@example.invalid` | `npm run qa:seed` | generated per seed |
| PATIENT | `patient001@example.invalid` | `npm run qa:seed` | same generated value |
| PATIENT | `patient002@example.invalid` | `npm run qa:seed` | same generated value |
| SUPER_ADMIN, STAFF | none seeded for the portal | automated tests create `administrator@example.test` and `staff@example.test` in memory | generated per test run |

How it works (all in `scripts/qa.ts`, `scripts/seed-local-acceptance.ts`, `src/lib/testing/credentials.ts`):
1. `npm run qa:seed` generates a strong password (HMAC-derived, satisfies the real password policy), creates the accounts through the real registration and verification code (so the password is **hashed with scrypt** exactly as in production), and writes the password only to **`.qa-credentials.local.json`** in the repository root. That file is git-ignored (`.gitignore` line 51), has owner-only permissions where the OS supports them, and the password is never printed.
2. `npm run qa:credentials` shows where the file is and which accounts exist (never the password). The template without a password is `.qa-credentials.example.json`.
3. **Regenerate**: `npm run qa:reset` removes the file; recreate the disposable database (see `docs/development/LOCAL_DEVELOPMENT_GUIDE.md` section 6) and run `npm run qa:seed` again.
4. To provision an extra local psychologist or administrator: set `IDENTITY_PROVISION_ENABLED=true`, `APP_ENVIRONMENT=local`, and run `npm run db:provision` (local database only; credentials come from environment variables, never from files in Git).

Verified on 2026-12-07: seed, credentials listing, file exclusion by `git check-ignore`, and reset.

## 6. Known gaps (also tracked in `docs/project-control/KNOWN_ISSUES.md`)
- Only one permission (`MANAGE_APPOINTMENT_SETTINGS`) gates the practice portal; the other practice permissions are defined but not yet checked by any feature.
- No administrator interface, no STAFF login, no user or role management screens, no audit-log viewer.
- MFA is dormant for psychologists by default; mandatory MFA for all portal roles is approved (DEC-022) but not built.
- The database connection is not split into least-privilege roles (planned stage S2-B).
