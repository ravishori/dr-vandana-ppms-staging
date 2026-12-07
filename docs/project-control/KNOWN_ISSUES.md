# Known issues

Open defects, gaps and operational caveats that a developer or reviewer must know about. Security risks that need owner decisions live in `PPMS_REMAINING_RISK_REGISTER.md` (R-01 to R-39); this file lists practical issues. Evidence date 2026-12-07. Severity: High / Medium / Low. Status: OPEN, MITIGATED, WORKAROUND, ACCEPTED, RESOLVED.

| ID | Description | Severity | Component | Reproduction | Workaround | Status |
|---|---|---|---|---|---|---|
| KI-001 | No health-check endpoint and no API documentation | Low | operations | request `/api/health` (404) | request the login page and expect 200; see `API_ENDPOINT_REGISTRY.md` | OPEN |
| KI-002 | Nothing has run on hosted staging or production; HTTPS cookie flags, real Gmail delivery, Upstash and Neon are unverified | High | deployment | – | local verification only (`DEPLOYMENT_STATUS.md`) | OPEN (blocked by DEC-003) |
| KI-003 | No scheduler runs the notification worker in production; reminders and queued emails are sent only when `npm run notifications:process` runs or the Messages page button is used | High | notifications | confirm an appointment and wait: nothing is sent until the worker runs | run the worker or the button | OPEN (owner decision on hosting) |
| KI-004 | No real email has ever been sent; delivery is tested against the local sink only | Medium | notifications / email | – | – | OPEN |
| KI-005 | Only `MANAGE_APPOINTMENT_SETTINGS` and `VIEW_AUDIT_LOGS` gate any feature; the other eight practice permissions are not checked | Medium | authorisation | see `docs/security/USER_ROLES_AND_PERMISSIONS.md` | none needed while there is one psychologist | OPEN |
| KI-006 | STAFF had no login path and SUPER_ADMIN had no screens | Medium | identity | – | – | RESOLVED 2026-12-07 on `feature/ppms-rbac-admin-portals` (DEC-026); not deployed, not independently reviewed |
| KI-007 | MFA is dormant for psychologists by default although mandatory MFA is approved (DEC-022). It is enforced for SUPER_ADMIN, ADMIN and STAFF | High (before real use) | identity | `PSYCHOLOGIST_MFA_MODE=password_only` | – | OPEN |
| KI-008 | `security_events` metadata has only the application-side filter (no database guard like `audit_logs`) | Low | identity | – | write plain data only | OPEN |
| KI-009 | File logging is off by default in production and tests (a hosted filesystem may be read-only); the database error log needs `DATABASE_URL` and migration 0013 | Medium | observability | run with `NODE_ENV=production` | set `LOG_TO_FILE=true` where the disk is writable | MITIGATED (documented) |
| KI-010 | Correlation IDs are created in middleware for portal and `/api/internal` routes only (public pages are deliberately unmatched) and are stored on error rows, not on audit or notification rows | Low | observability | – | search the reference in the Errors page or logs | ACCEPTED |
| KI-011 | Error-log retention (90 days closed, 365 days any) and log-file retention (14 days) are proposed defaults without owner approval | Low | observability | – | change by environment variable | OPEN |
| KI-012 | A patient's email and mobile cannot be edited by the practice (they are sign-in identities and need a re-verification flow) | Low | patients | open a patient profile | – | OPEN (feature gap) |
| KI-013 | The unit suite takes about 10 minutes and the default concurrency is bounded because unbounded runs exhausted memory on the development machine | Low | testing | `npm run test:unlimited` | use `npm test` or `npm run test:serial` | WORKAROUND |
| KI-014 | `npm run lint` reports 2 warnings in unrelated files (`educational-fallback.ts`, `password-reset-mobile.test.ts`) | Low | code quality | `npm run lint` | – | OPEN |
| KI-015 | Calendar has no drag-and-drop, no working-hours or closure shading, no recurring appointments; screen-reader and axe checks were not run on the new portal pages | Low | appointments / accessibility | – | – | OPEN |
| KI-016 | Enquiry Modules A and B exist only as database tables and security controls; there is no form, submission path or portal view; storage is disabled (`ENQUIRY_STORAGE_ENABLED=false`) | Medium | enquiry | – | – | OPEN (stages S2-B to S2-H) |
| KI-017 | ADMIN and STAFF cannot change appointments and STAFF cannot confirm arrival: the lifecycle service requires the treating psychologist and acting for them would corrupt the audit trail | Medium | administration | open `/staff` or `/admin/appointments` | the psychologist uses the practice portal | OPEN (owner decision, DEC-026) |
| KI-018 | Internal accounts have no email-based or self-service password recovery; a manager resets the account and shares a one-time password; a locked-out SUPER_ADMIN needs the owner to re-provision | Medium | administration | – | owner runs the provisioning script locally | OPEN |
| KI-019 | The internal-portal pages were checked live in a browser for SUPER_ADMIN, ADMIN and STAFF at desktop width only; no screen-reader, axe or mobile pass was done | Low | accessibility | – | – | OPEN |
| KI-020 | The temporary password is shown once on screen to the manager; if it is lost the account must be reset | Low | administration | – | reset the password | OPEN |

Resolved during the 2026-12-07 work: error text from exceptions could reach logs (now generic in production and never stored); a global re-entrancy flag could drop concurrent error rows (now async-context based, test TC-OBS-022).
