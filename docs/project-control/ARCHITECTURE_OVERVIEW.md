# Architecture overview

Evidence date: 2026-12-07 (branch `feature/ppms-observability-and-docs`, built on `feature/ppms-appointment-notifications` `16ecc7c`). Source: the code. Status words follow `README.md` in this folder.

## 1. Shape of the application
One **Next.js 16.3 / React 19.2 / TypeScript 5** application (App Router, Server Components, Server Actions). There is no separate backend service, queue, cache or middleware server. Package versions of note: drizzle-orm 0.45, zod 4.4, postgres (postgres-js), PGlite for tests. Node 22+ (24.15 locally). Hosting: none approved (zero-cost decision DEC-003); the public marketing site is live separately and is not part of PPMS.

| Layer | Where | Notes |
|---|---|---|
| Edge middleware | `src/middleware.ts` | cookie-presence redirects for `/patient/*` and `/psychologist/*`; `/super-admin`, `/admin` and `/staff` each need their own session cookie (login pages public); adds a **correlation ID** to every matched request (also `/api/internal/*`). It is not the authorization layer. |
| Pages (RSC) | `src/app/**/page.tsx` | server-rendered; practice pages call `requireAuthorizedPracticeSession()` |
| Server Actions | `src/app/**/actions.ts` (`"use server"`) | the application's "API": same-origin POSTs; each re-validates the session and authorises on the server |
| Route handlers | `src/app/api/ai/ask`, `src/app/api/internal/errors` | the only HTTP endpoints; see `API_ENDPOINT_REGISTRY.md` |
| Services | `src/lib/identity`, `appointments`, `notifications`, `practice`, `observability`, `enquiry` | no framework imports in the service layer so it is unit-testable |
| Data | PostgreSQL via Drizzle; SQL migrations in `drizzle/` | 14 numbered migrations, each with a `.down.sql`; schema definitions in `src/lib/*/schema.ts` |

## 2. Main flows
- **Sign-in**: login action → identity service (scrypt password check, rate limits) → database session (token hash stored, cookie `drv_practice_session` or `drv_patient_session`) → `requireAuthorizedPracticeSession()` on every practice page/action (session, MFA state, forced password change, role, `MANAGE_APPOINTMENT_SETTINGS`).
- **Appointment**: patient action → booking service (availability, idempotency key, per-psychologist calendar lock, exclusion constraint) → appointment + history + **outbox row + audit row in one transaction**. Practice lifecycle actions (confirm, reschedule, cancel…) use the same lifecycle service with optimistic versioning.
- **Notification**: outbox rows are expanded into deliveries by the dispatcher (`npm run notifications:process` or the Messages page), sent through the SMTP adapter with retry/backoff, recorded as attempts. Reminders are planned by the same cycle. Messages to patients are skipped when the appointment changed after the event.
- **Error handling**: see section 4.

## 3. Integrations
| Integration | Use | Status |
|---|---|---|
| SMTP (Gmail planned; local sink for development) | OTP, recovery, notifications, optional admin alerts | code complete; real delivery never exercised |
| Upstash Redis | production rate-limit store | code complete; never run live; in-memory limiter for non-production |
| AI provider (OpenAI-compatible) | Ask Dr. Vandana AI (public site) | optional; retrieval fallback without a key |
| WhatsApp | none (disabled by design) | out of scope |

## 4. Error management and observability (added 2026-12-07)
```
browser (window error / unhandled rejection / error boundary) ──POST /api/internal/errors  (x-correlation-id: CLI-…)
        │                                                              │
 middleware: validates or creates x-correlation-id (REQ-…), forwards it and returns it
        │                                                              │
 route handlers / Server Actions / services ── reportException() ──────┤
                                                                        ├─ structured log line (redacted) → console + logs/app-DATE.log, logs/error-DATE.log
                                                                        ├─ database row (table error_events, one row per fingerprint, occurrence_count)
                                                                        └─ optional CRITICAL alert email (never recursive)
```
- **Sanitising** (`src/lib/observability/error-redaction.ts`): metadata is an allow-list; free-form payloads lose sensitive keys and mask emails, phone numbers and tokens; stack traces keep frames only; the text of an exception is **not stored** (and not logged in production).
- **Independence and resilience**: the file logger and the database store are separate; a database failure returns silently (no recursion) and the file log still works; logging never throws.
- **Retention**: files 14 days by default (`LOG_RETENTION_DAYS`), database rows by `npm run errors:purge` (proposed 90/365 days, owner approval pending).
- **Viewing**: Errors page in the practice portal (filters, detail, resolution), restricted to a psychologist holding `VIEW_AUDIT_LOGS`.
- **Limits**: the correlation ID is created in middleware for portal and internal routes only (public pages are deliberately not matched); it is stored with error rows but not yet attached to audit or notification rows.

## 4a. Administrative access (RBAC, added 2026-12-07, DEC-026)
- **Roles and permissions are data** (`roles`, `permissions`, `role_permissions`, migration 0014 adds ADMIN, twelve permissions and `system_settings`). `loadPrincipal` loads them per request; nothing is cached in the cookie.
- **Three portals, three cookies**: `/super-admin`, `/admin`, `/staff`. `src/lib/internal/portals.ts` maps a portal to its role and cookie; the role never comes from the browser. `src/lib/internal/session.ts` (`loadInternalSession`, `requireInternalSession`) is the single gate: database session, ACTIVE account, role, completed MFA, no forced password change, then the permission.
- **Layers**: pages (`src/app/<portal>/**/page.tsx`) are thin wrappers around the body components in `src/components/internal/pages.tsx`; mutations are Server Actions in `src/app/internal-auth/manage-actions.ts`; the logic and the second permission check live in `src/lib/internal/` (`accounts.ts`, `roles.ts`, `settings.ts`, `monitoring.ts`). Pages never query tables directly (a static test enforces it).
- **Reuse**: sessions, scrypt hashing, TOTP and recovery codes, the rate limiter, the audit writer, `provisionPrivilegedUser`, the error store and the notification tables are the existing components; the practice (psychologist) portal is untouched.
- **Sessions**: every internal role uses the short policy (15 min idle, 4 h absolute, no remember-me) from `ttlForRoles`.
- **Error monitoring**: SUPER_ADMIN reads everything; ADMIN reads rows with stack, raw metadata and exception type removed (`restrictErrorRow`); STAFF has no access. Resolution is audited.

## 5. Dependencies and constraints
Dependencies are listed in `package.json`; no Docker, no background daemon. Approved constraints: no paid services, no production deployment or data, synthetic data only, enquiry storage off, Module C deferred (`DECISION_REGISTER.md`).

## 6. Where to read next
`DATABASE_STATUS.md` (tables, migrations), `API_ENDPOINT_REGISTRY.md`, `PROJECT_FEATURE_REGISTER.md` (feature status), `SECURITY_STATUS.md`, `docs/security/USER_ROLES_AND_PERMISSIONS.md`, `docs/development/LOCAL_DEVELOPMENT_GUIDE.md`.
