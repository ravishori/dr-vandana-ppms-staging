# API status

PPMS deliberately uses **Next.js Server Actions** (POST, same-origin, framework Origin/Host check) instead of REST routes. The only HTTP `route.ts` handlers
in the repository are from the existing website. Inventory taken from `src/app/**/route.ts` and the `"use server"` action files (`npm run docs:audit` lists routes).

## HTTP route handlers
| Endpoint | Method | Purpose | Auth | Validation / rate limiting | DB | Test status |
|---|---|---|---|---|---|---|
| `/api/ai/ask` (`src/app/api/ai/ask/route.ts`) | POST | Ask Dr. Vandana AI (existing production feature) | none (public) | NOT_AUDITED in this session | none known | NOT_AUDITED (AI knowledge tests exist under `src/data`; two source-URL tests need external network) |
| `/api/internal/errors` (`src/app/api/internal/errors/route.ts`) | POST | Internal error reporting | NOT_AUDITED | NOT_AUDITED | none | NOT_AUDITED |

## Server Actions (PPMS) – all enforce authorization on the server, never only in the UI
| Action file | Operations | Authentication / authorization | Rate limiting | Test status |
|---|---|---|---|---|
| `src/app/practice-auth/actions.ts` | psychologist login, logout, MFA verify/enrol, change password | credentials; role PSYCHOLOGIST; password-only marker session | per-IP and per-account (in-memory outside production, Upstash in production) | TESTED_LOCAL (unit + live local 2026-11-29) |
| `src/app/patient/actions.ts` | patient register, verify email/phone, login, logout | credentials; role PATIENT; registration off by default | same | TESTED_LOCAL |
| `src/app/account-recovery/actions.ts` | request OTP, verify OTP, reset password (both roles) | none until OTP proven; generic responses | request cooldown 60 s plus rate limits; 5 attempts per code | TESTED_LOCAL |
| `src/app/patient/account/actions.ts` | patient account operations | patient session | session based | TESTED_LOCAL (unit) |
| `src/app/patient/appointments/actions.ts` | request, cancel, reschedule appointments | patient session; ownership derived from the session, client ids ignored | idempotency key + limits | TESTED_LOCAL (unit; booking exercised live 2026-11-29) |
| `src/app/psychologist/practice/appointments/actions.ts` | list, detail, confirm, reject, reschedule, complete, no-show | full practice session (MFA state, forced password change, role, `MANAGE_APPOINTMENT_SETTINGS`) | session based | TESTED_LOCAL (unit; list/detail exercised live) |

## Server-rendered PPMS pages with their own authorization gate
`/psychologist/practice` (dashboard), `/patients`, `/settings`, `/appointments[/id]` call `requireAuthorizedPracticeSession()`; `/patient/*` pages validate the patient session.
Edge middleware (`src/middleware.ts`) only checks cookie presence and redirects to login; it is not the authorization layer.

## Service layer added by M14 S2 (no HTTP endpoint or Server Action yet; those arrive in S3)
`src/lib/appointments/availability-admin.ts`: `getAvailabilityConfig`, `saveWeeklyHours`, `addAvailabilityException`, `removeAvailabilityException`, `saveBookingRules`, `saveAppointmentType`, `setAppointmentTypeActive`, `previewAvailabilityImpact`. Authorization: psychologist session principal required (authorized inside the service). Validation: zod (`availability-admin-schemas.ts`). Status: TESTED_LOCAL (17 tests).

## Gaps
No OpenAPI/contract document, no API-level (HTTP) integration test suite; behaviour is verified through action-level unit tests and a manual local run.
Response/validation details per action are summarized from code reading and tests, not generated; update this file when actions change.
