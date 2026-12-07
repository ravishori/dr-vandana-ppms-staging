# API endpoint registry

Evidence date: 2026-12-07. Inventory taken from `src/app/**/route.ts` and every `"use server"` actions file (verified with a directory listing). PPMS has **no REST API and no OpenAPI document**; its callable surface is two route handlers and Server Actions. Server Actions are same-origin POSTs protected by the framework's Origin/Host check; every action below re-checks the session and authorisation on the server regardless of the UI. Test references are file names under `src/` (see `docs/qa/test-cases` for case IDs). "Impl." = implementation status vocabulary of `README.md`.

## 1. HTTP route handlers
| Endpoint | Method | Purpose | Authentication | Validation and limits | Impl. | Tests |
|---|---|---|---|---|---|---|
| `/api/ai/ask` | POST | Ask Dr. Vandana AI (existing public feature) | none (public) | length limits, per-IP rate limit | IMPLEMENTED (NOT_AUDITED here) | `src/lib/ai/**` suites |
| `/api/internal/errors` | POST | browser error reports (runtime error, unhandled rejection, error boundary) | none (public by necessity); throttled | zod strict schema, 4 KB body cap, per-IP rate limit (fails closed), client text never stored, `x-correlation-id` accepted only in a safe shape | IMPLEMENTED, TESTED_LOCAL (unit; live check with curl and browser) | `src/lib/observability/observability.test.ts`, `src/lib/identity/edge-protection.test.ts` |
| `/api/internal/errors` | GET | none | – | answers 405 | IMPLEMENTED | – |

## 2. Server Actions (PPMS)
| File | Actions | Authentication / permission | Validation | Impl. | Tests |
|---|---|---|---|---|---|
| `src/app/practice-auth/actions.ts` | `practiceLoginAction`, `practiceLogoutAction`, `startMfaEnrollmentAction`, `confirmMfaEnrollmentAction`, `verifyMfaAction`, `practiceChangePasswordAction` | credentials; role PSYCHOLOGIST | zod; rate limits per IP and account | IMPLEMENTED | `src/lib/identity/*.test.ts` |
| `src/app/patient/actions.ts` | `registerPatientAction`, `verifyEmailAction`, `resendEmailAction`, `sendPhoneOtpAction`, `verifyPhoneAction`, `patientLoginAction`, `patientLogoutAction`, `logIdentityPageError` | public until proven; registration off by default | zod; OTP limits | IMPLEMENTED | `identity.test.ts`, `staging-acceptance.test.ts` |
| `src/app/account-recovery/actions.ts` | `requestRecoveryOtpAction`, `verifyRecoveryOtpAction`, `completeRecoveryAction` | none until OTP proven | generic responses, cooldown, attempt limits | IMPLEMENTED | `auth-simplification.test.ts` |
| `src/app/patient/account/actions.ts` | `updateWhatsAppConsentAction` | patient session | zod | IMPLEMENTED (feature disabled) | patient tests |
| `src/app/patient/appointments/actions.ts` | `loadBookingSlotsAction`, `loadNextAvailableDaysAction`, `requestAppointmentAction`, `loadPatientAppointmentsPage`, `loadPatientAppointmentPage`, `cancelPatientAppointmentAction`, `requestPatientRescheduleAction`, `loadPatientRescheduleSlotsAction` | patient session; ownership from the session | idempotency key, availability and notice rules | IMPLEMENTED | `src/lib/appointments/*.test.ts`, `*.pg.test.ts` |
| `src/app/book-appointment/actions.ts` | public enquiry submission | none (public form) | abuse controls, honeypot, rate limits | IMPLEMENTED (existing production feature) | `src/lib/appointment-form.test.ts` |
| `src/app/psychologist/practice/appointments/actions.ts` | confirm, reject (decline), cancel, complete, no-show, reschedule, accept/decline reschedule, load slots, load list/detail/calendar | practice session + `MANAGE_APPOINTMENT_SETTINGS`; ownership | version check; **reason mandatory for cancel and reschedule** | IMPLEMENTED | `practice-operations.test.ts`, `practice-operations.pg.test.ts`, `lifecycle*.test.ts` |
| `src/app/psychologist/practice/availability/actions.ts` | hours, exceptions, booking rules, appointment types | practice session | zod, stale-revision protection, impact preview | IMPLEMENTED | `availability-admin*.test.ts` |
| `src/app/psychologist/practice/patients/actions.ts` | `updatePatientProfileAction`, `changePatientStatusAction` | practice session; own patients only | zod, duplicate check, stale-edit protection | IMPLEMENTED | `src/lib/practice/patient-*.test.ts` |
| `src/app/psychologist/practice/notifications/actions.ts` | `runNotificationsNowAction` | practice session | none (no input) | IMPLEMENTED | `src/lib/notifications/appointment-communication*.test.ts` |
| `src/app/psychologist/practice/errors/actions.ts` | `updateErrorAction` | practice session + `VIEW_AUDIT_LOGS` | status enum, note sanitised to 500 characters | IMPLEMENTED | `observability.test.ts` |

| `src/app/internal-auth/actions.ts` | `internalLoginAction`, `internalLogoutAction`, `internalStartMfaEnrollmentAction`, `internalConfirmMfaEnrollmentAction`, `internalVerifyMfaAction`, `internalChangePasswordAction` | credentials; the **role comes from the portal argument**, never from the form; a session cookie per portal | zod-free typed inputs, shared rate limits, no remember-me | IMPLEMENTED | `internal-auth.test.ts`, `edge-protection.test.ts` |
| `src/app/internal-auth/manage-actions.ts` | `createAccountAction`, `setAccountStatusAction`, `resetAccountPasswordAction`, `updateErrorStatusAction`, `setRolePermissionAction`, `updateSettingAction` | internal portal session with completed MFA and the named permission (`MANAGE_ADMIN_ACCOUNTS` or `MANAGE_STAFF_ACCOUNTS`, `RESOLVE_ERRORS`, `MANAGE_ROLES`, `MANAGE_SYSTEM_SETTINGS`); the service re-checks authority over the target | role and key allow-lists, bounded integers, notes capped at 500 | IMPLEMENTED | `accounts.test.ts`, `rbac.test.ts`, `security-guards.test.ts` |

## 3. Pages that gate on the server
`/psychologist/practice/**` (dashboard, appointments + calendar, patients, availability, messages, errors, settings, change-password, MFA) call `requireAuthorizedPracticeSession()`; `/patient/**` validate the patient session. Edge middleware only checks that a session cookie exists.

Internal portals (every page body in `src/components/internal/pages.tsx` starts with `requireInternalSession(portal, permission)`; a refused account gets 404 or the login redirect):

| Portal | Pages | Permission |
|---|---|---|
| `/super-admin` | `/` dashboard, `/accounts`, `/roles`, `/settings`, `/errors`, `/errors/[id]`, `/security`, `/activity`, `/health` | `VIEW_SYSTEM_HEALTH`, `MANAGE_STAFF_ACCOUNTS`, `MANAGE_ROLES`, `MANAGE_SYSTEM_SETTINGS`, `VIEW_ERRORS`, `VIEW_SECURITY_LOGS`, `VIEW_ADMIN_ACTIVITY` |
| `/admin` | `/` dashboard, `/errors`, `/errors/[id]`, `/appointments`, `/messages`, `/reports`, `/accounts`, `/health` | `VIEW_SYSTEM_HEALTH`, `VIEW_ERRORS`, `VIEW_ALL_APPOINTMENTS`, `VIEW_MESSAGE_STATUS`, `VIEW_REPORTS`, `MANAGE_STAFF_ACCOUNTS` |
| `/staff` | `/` front-desk list | `VIEW_FRONTDESK_APPOINTMENTS` |
| each portal | `/login`, `/mfa`, `/change-password` | public login; MFA and password pages need that portal's own session |

## 4. Missing or planned
No health-check endpoint; no REST/OpenAPI; no administrator endpoints; no enquiry endpoints (Modules A and B, planned); no scheduler endpoint for notifications (deliberately: hosting of the worker is an open owner decision).
