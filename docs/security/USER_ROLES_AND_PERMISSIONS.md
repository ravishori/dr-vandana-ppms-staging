# User roles and permissions

Source of truth: `src/lib/identity/constants.ts` (roles, permissions), `src/lib/identity/catalog.ts` (which role holds which permission), `src/lib/identity/authorization.ts` (decisions), `src/lib/practice/session.ts` and `src/lib/appointments/lifecycle.ts` (the practice gate), `src/middleware.ts` (edge redirects), the Server Actions under `src/app`. Status date: 2026-12-07 (administrative RBAC added on branch `feature/ppms-rbac-admin-portals`, decision DEC-026). If this document and the code disagree, the code is right: fix the document.

Status words in this file: **Implemented** (enforced in code and covered by tests), **Partial** (enforced in some places only), **Planned** (approved design, not built), **Missing** (nothing exists).

## 1. Roles that exist

| Role | User type | Created how | Signs in with | Dashboard | Status |
|---|---|---|---|---|---|
| `PSYCHOLOGIST` | the practitioner (Dr. Vandana) | Provisioned by a script by the owner (`npm run db:provision` locally; no hosted provisioning is approved). Not self-service. | email + password; TOTP 2-step verification exists but is **dormant** (`PSYCHOLOGIST_MFA_MODE=password_only` by default; owner decision DEC-022 makes it mandatory later) | `/psychologist/practice` (dashboard, appointments with list and calendar, patients, availability, messages, errors, settings) | Implemented (local only; nothing deployed) |
| `PATIENT` | a client of the practice | Self-registration (`/patient/register`), **disabled by default** (`PATIENT_REGISTRATION_ENABLED=false`); then email verification and a phone OTP | email or mobile + password | `/patient/appointments`, `/patient/account` | Implemented (local only) |
| `SUPER_ADMIN` | platform owner / system administrator | Provisioned by script only (`npm run db:provision`); **never** through any screen | email + password + mandatory TOTP | `/super-admin` (system dashboard, administrator and staff accounts, roles and permissions, system configuration, full error monitoring, security audit logs, administrative activity, system health) | Implemented (local only; nothing deployed) |
| `ADMIN` | operational administrator | Created by a SUPER_ADMIN in `/super-admin/accounts` (one-time temporary password, forced change at first sign-in) | email + password + mandatory TOTP | `/admin` (operations dashboard, errors without technical details, appointments overview, message delivery, reports, staff accounts, health) | Implemented (local only) |
| `STAFF` | front-desk staff | Created by an ADMIN or SUPER_ADMIN (same procedure) | email + password + mandatory TOTP (DEC-022: no MFA exemption) | `/staff` (today and the next seven days: time, patient name, type, status) | Implemented (local only) |
| Anonymous visitor | website visitor | none | none | public pages, `/book-appointment` public enquiry form, Ask Dr. Vandana AI | Implemented (website features, not part of PPMS) |

Statuses of a user account (`users.status`): `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `DISABLED`. Only `ACTIVE` accounts can sign in. A psychologist can suspend or archive a patient they treat (Patients page); that blocks sign-in and ends the patient's sessions.

## 2. Permissions and who holds them

Ten practice permissions, twelve administrative permissions (added by migration 0014) and five clinical permissions exist. Clinical permissions are **never granted** and are additionally locked by code (`CLINICAL_ACCESS_ENABLED=false`; clinical access needs mandatory MFA even if enabled). Grants are data (`role_permissions`) loaded per request; a SUPER_ADMIN can change only the cells marked **editable** (section 2.2).

### 2.1 Role-permission matrix (default grants; "E" = a SUPER_ADMIN can toggle it, "S" = SUPER_ADMIN-only and fixed)

| Permission | SUPER_ADMIN | ADMIN | STAFF | PSYCHOLOGIST | PATIENT | Enforced where |
|---|---|---|---|---|---|---|
| `VIEW_SYSTEM_HEALTH` | granted | granted (E) | – | – | – | dashboard and health pages and service |
| `VIEW_ERRORS` | granted | granted (E) | – | – | – | error list and detail |
| `VIEW_ERROR_TECHNICAL_DETAILS` | granted | – (E) | – | – | – | stack frames, raw metadata and exception type are removed server-side without it |
| `RESOLVE_ERRORS` | granted | granted (E) | – | – | – | error status and note (audited) |
| `VIEW_REPORTS` | granted | granted (E) | – | – | – | operational report |
| `VIEW_ALL_APPOINTMENTS` | granted | granted (E) | – | – | – | appointment overview: identifiers, time, type, status only |
| `VIEW_MESSAGE_STATUS` | granted | granted (E) | granted (E) | – | – | message delivery counts |
| `MANAGE_STAFF_ACCOUNTS` | granted | granted (E) | – | – | – | create, suspend, reactivate, reset STAFF |
| `MANAGE_ADMIN_ACCOUNTS` | granted (S) | – (S) | – | – | – | create, suspend, reactivate, reset ADMIN |
| `VIEW_SECURITY_LOGS` | granted (S) | – (S) | – | – | – | audit log and security events |
| `VIEW_ADMIN_ACTIVITY` | granted (S) | – (S) | – | – | – | actions by internal accounts |
| `VIEW_FRONTDESK_APPOINTMENTS` | granted | – | granted | – | – | front-desk list |
| `MANAGE_ROLES` | granted (S) | – | – | – | – | roles page and grant changes |
| `MANAGE_SYSTEM_SETTINGS` | granted (S) | – | – | – | – | system configuration page |
| `MANAGE_APPOINTMENT_SETTINGS` | granted | – | – | granted | – | practice session gate (every practice page and action) |
| `VIEW_AUDIT_LOGS` | granted | – | – | granted | – | practice Errors page |
| `MANAGE_PRACTICE_SETTINGS`, `MANAGE_CONTACT_SETTINGS`, `MANAGE_LOCATION_SETTINGS`, `MANAGE_NOTIFICATION_SETTINGS` | granted | – | – | granted | – | not checked by any feature yet (KI-005) |
| `MANAGE_PUBLIC_SITE_SETTINGS`, `MANAGE_USERS` | granted | – | – | – | – | not checked by any feature yet |
| Clinical (5 permissions) | – | – | – | – | – | locked; no clinical feature exists |

PATIENT holds no permissions: patients are authorised by **ownership** (`ownsResource`, the appointment's `patient_user_id`), never by a permission.

### 2.2 What a SUPER_ADMIN can change (privilege-escalation protection)
`GRANTABLE_PERMISSIONS` in `src/lib/identity/constants.ts` is the whole list. ADMIN: the eight "(E)" permissions above. STAFF: `VIEW_FRONTDESK_APPOINTMENTS`, `VIEW_MESSAGE_STATUS`. No clinical, account-management, security-log, role or system-setting permission can be granted to ADMIN or STAFF through the screen; SUPER_ADMIN, PSYCHOLOGIST and PATIENT grants are read-only there. Every change and every refused attempt is written to the audit log (`ROLE_PERMISSION_GRANTED`, `ROLE_PERMISSION_REVOKED`, `ROLE_PERMISSION_CHANGE` with result `DENIED`).

### 2.3 Account-management rules (`src/lib/internal/accounts.ts`, tests TC-RBAC-002 to TC-RBAC-011)
- Nobody can create, change, suspend or reset a SUPER_ADMIN through the service; SUPER_ADMIN accounts come only from the provisioning script.
- Creating or changing an ADMIN needs `MANAGE_ADMIN_ACCOUNTS` (SUPER_ADMIN only). Creating or changing STAFF needs `MANAGE_STAFF_ACCOUNTS` (SUPER_ADMIN and ADMIN).
- Nobody can act on their own account. The target must hold exactly one managed role (ADMIN or STAFF).
- The actor's session must have completed MFA. Every attempt, allowed or refused, is audited; the temporary password never appears in an audit row.
- A new or reset account gets a random one-time temporary password (shown once to the creator), `must_change_password = true`, and must enrol an authenticator at first sign-in. Suspending or resetting revokes every live session of the target.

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

### SUPER_ADMIN (Implemented)
- **Can**: everything in the matrix: manage ADMIN and STAFF accounts, edit the grantable permissions of ADMIN and STAFF, change the two operational settings (error-log retention), read all errors with technical detail, read the audit log, security events and administrative activity, see system health.
- **Cannot**: create another SUPER_ADMIN or change a SUPER_ADMIN account through the application; grant clinical access; see patient contact details, appointment reasons or clinical content (none of the SUPER_ADMIN pages query them).

### ADMIN (Implemented)
- **Can**: investigate and resolve errors (technical details hidden), see the appointment overview (reference, time, type, status, patient ID; **no** name or contact), see message delivery outcomes and operational report counts, see system health, create, suspend, reactivate and reset STAFF accounts.
- **Cannot**: create or change ADMIN or SUPER_ADMIN accounts, touch roles or permissions, change system configuration, read security logs or administrative activity, read stack traces or raw metadata, read patient contact details, sign in to another portal.

### STAFF (Implemented, deliberately narrow)
- **Can**: see active appointments for the next seven days with the patient's **display name** (so the desk can greet them), time, type and status.
- **Cannot**: see contact details, notes, reasons or history; see errors, logs, reports or health; manage anything. Changing or confirming appointments is **not** offered: the lifecycle service requires the treating psychologist, and acting for them would corrupt the audit trail (decision DEC-026; confirming arrival is a future feature).

## 4. Role and permission matrix by feature

| Feature | Anonymous | PATIENT | PSYCHOLOGIST | STAFF | ADMIN | SUPER_ADMIN | Status |
|---|---|---|---|---|---|---|---|
| Public website pages, AI assistant, public enquiry form | yes | yes | yes | yes | yes | yes | Implemented (not PPMS) |
| Patient registration and verification | yes (when enabled) | – | – | – | – | – | Implemented, off by default |
| Patient portal: own appointments | – | own only | – | – | – | – | Implemented |
| Practice dashboard, appointments, patients, availability, messages | – | – | own patients only | no | no | no | Implemented |
| Practice Errors page | – | – | needs `VIEW_AUDIT_LOGS` | no | no | no | Implemented |
| Front-desk list (`/staff`) | – | – | – | yes | – | – | Implemented |
| Operations dashboard, health, reports, message delivery (`/admin`) | – | – | – | no | yes | yes | Implemented |
| Appointment overview (no names) | – | – | – | no | yes | – | Implemented |
| Error list and resolution | – | – | – | no | yes, details hidden | yes, full | Implemented |
| Staff accounts | – | – | – | no | yes | yes | Implemented |
| Administrator accounts | – | – | – | no | no | yes | Implemented |
| Roles and permissions | – | – | – | no | no | yes | Implemented |
| System configuration | – | – | – | no | no | yes | Implemented |
| Security audit logs, administrative activity | – | – | – | no | no | yes | Implemented |
| Enquiry and appointment-request management (Modules A, B, C) | – | – | – | – | – | – | Planned (Module C deferred) |
| Clinical notes and records | – | – | – | – | – | – | Planned, locked |
| Mandatory MFA | – | – | dormant by default (KI-007) | **enforced** | **enforced** | **enforced** | Implemented for internal roles (DEC-022) |

Sessions: every internal role gets the short SUPER_ADMIN policy (15 minutes idle, 4 hours absolute), no "remember me", one cookie per portal (`drv_superadmin_session`, `drv_admin_session`, `drv_staff_session`; a session of one portal is never accepted by another).

## 5. Local test accounts and how to create administrators

Local only; the scripts refuse any non-local database. No account exists on any hosted or production system, there is no default production credential, and no public administrator registration exists (there is no route for it; a static test, TC-RBAC-024, enforces that).

| Role | Email (reserved `.invalid` domain) | Created by | Password |
|---|---|---|---|
| SUPER_ADMIN | `superadmin001@example.invalid` | `npm run qa:seed` | its own generated value |
| ADMIN | `admin001@example.invalid` | `npm run qa:seed` | its own generated value |
| STAFF | `staff001@example.invalid` | `npm run qa:seed` | its own generated value |
| PSYCHOLOGIST | `psychologist001@example.invalid` | `npm run qa:seed` | generated per seed |
| PATIENT | `patient001@example.invalid`, `patient002@example.invalid` | `npm run qa:seed` | same generated value as the psychologist |

How it works (`scripts/qa.ts`, `scripts/seed-local-acceptance.ts`, `src/lib/testing/credentials.ts`):
1. `npm run qa:seed` generates a strong password per internal role (HMAC-derived, never reused between roles, never the production password), creates the accounts through the real provisioning code (so passwords are **hashed with scrypt** exactly as in production) and writes the passwords only to **`.qa-credentials.local.json`** (`password` for psychologist and patients, `internalPasswords` per internal role). The file is git-ignored, has owner-only permissions where the OS supports them, and nothing is printed.
2. `npm run qa:credentials` shows where the file is and which accounts exist (never a password). `.qa-credentials.example.json` is the template without passwords.
3. First sign-in of each internal account: open its login page, sign in, scan or type the shown key in an authenticator app, confirm a code, save the recovery codes, then sign in again with a fresh code. Local test accounts keep the password from the file; accounts created through the screens force a password change.
4. **Regenerate**: `npm run qa:reset` removes the file; recreate the disposable database (`docs/development/LOCAL_DEVELOPMENT_GUIDE.md`) and run `npm run qa:seed` again.

Creating accounts after setup (the supported procedures):
- **ADMIN**: sign in at `/super-admin/login`, open Administrators, choose role ADMIN, enter name and email, copy the one-time temporary password and pass it on through a secure channel.
- **STAFF**: the same page for a SUPER_ADMIN, or `/admin/accounts` for an ADMIN.
- **SUPER_ADMIN**: only by the owner, on the machine, with `IDENTITY_PROVISION_ENABLED=true` and `APP_ENVIRONMENT=local` using `npm run db:provision` (hosted provisioning is not approved and the code refuses it in production). The application never creates a SUPER_ADMIN.
- **Password reset**: a manager resets the account on the accounts page (new one-time password, sessions revoked, change forced at next sign-in). There is no email-based reset for internal roles.

## 6. Known gaps (also tracked in `docs/project-control/KNOWN_ISSUES.md`)
- Only `MANAGE_APPOINTMENT_SETTINGS` gates the practice portal; four other practice permissions and `MANAGE_USERS` and `MANAGE_PUBLIC_SITE_SETTINGS` are defined but no feature checks them (KI-005).
- ADMIN and STAFF cannot change appointments; STAFF cannot confirm arrival (KI-017).
- MFA is dormant for psychologists by default although mandatory (KI-007). It is enforced for SUPER_ADMIN, ADMIN and STAFF.
- No email-based or self-service password recovery for internal roles; a manager resets the account (KI-018).
- The database connection is not split into least-privilege roles (stage S2-B).
- Nothing has been run on hosted infrastructure; HTTPS cookie flags are unverified (KI-002).
