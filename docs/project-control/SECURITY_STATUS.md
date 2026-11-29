# Security status

Scope: PPMS authentication, authorization and privacy controls on `integration/ppms-phase1`. Everything below is **TESTED_LOCAL at most**; nothing has been
verified on HTTPS, a hosted database, real email or live Upstash. "Local" evidence is in `TESTING_QA_STATUS.md` (R1–R4). This is not a penetration test.

| Control | Status | Evidence and notes |
|---|---|---|
| Password hashing | TESTED_LOCAL | scrypt N=16384 r=8 p=1, 16-byte salt, 64-byte key, timing-safe compare (`src/lib/identity/password-hash.ts`). Argon2id not adopted (DEC-006). |
| Session tokens | TESTED_LOCAL | Random token; only a keyed hash is stored (`sessions.token_hash`); separate cookies `drv_practice_session` / `drv_patient_session`; HttpOnly, SameSite=Lax, Secure in production. `Secure` over real HTTPS unverified. |
| Session lifetime | TESTED_LOCAL | Psychologist 30 min idle/8 h; Remember Me 8 h/24 h. Patient 12 h/24 h; Remember Me 7 d/30 d. Expiry checked with a fake clock; logout verified live (redirect after sign-out). |
| Password recovery | TESTED_LOCAL | Emailed 6-digit OTP, HMAC-hashed at rest, 5-minute expiry, 5 attempts, single use, 60 s resend cooldown, generic responses, all sessions revoked on reset, confirmation email without secrets. Live 2026-11-29 (`62169a2`, `f33a044`): expired code rejected, superseded code rejected, consumed code rejected on reuse, new code accepted, mail contained no password. Randomness from `randomInt`. |
| Email verification / OTP activation | TESTED_LOCAL | Unit tests and the 2026-11-21 acceptance run; registration disabled by default. |
| Brute-force protection | TESTED_LOCAL | Live 2026-11-29: attempts 1–8 returned the generic error, attempt 9 returned "Please wait". The limit is per IP, so it also blocked a correct login for a different account from the same IP until the in-memory limiter reset (risk: shared IPs). |
| Rate-limit store | TESTED_LOCAL | In-memory limiter only in non-production builds; production builds require Upstash or all identity operations are refused (fail-closed; unit-tested). Live Upstash never run. |
| CSRF | IMPLEMENTED | No custom token. Relies on Next.js Server Actions (POST only, Origin vs Host check, no `allowedOrigins` configured) plus SameSite=Lax. Not independently tested for cross-origin POST in this session. |
| XSS | IMPLEMENTED | React escaping; CSP in `next.config.ts` allows `unsafe-inline` and `unsafe-eval` (moderate policy). Not scanned. |
| SQL injection | IMPLEMENTED | Drizzle parameterized queries; no string-built SQL reviewed as problematic; no scanner run. |
| Role separation | TESTED_LOCAL | Roles checked server-side on every action/page; patients and anonymous callers refused by the dashboard queries (`practice-overview.test.ts`). Live 2026-11-29: no-cookie requests redirect for all practice routes. The test that places a **patient** session in the practice cookie ran only on 2026-11-21. |
| Patient data isolation | TESTED_LOCAL | Query level: every patient read or mutation filters on `appointments.patient_user_id = principal.userId`, taken from the session (`patient-portal.ts`; `lifecycle.ts` locks with `FOR UPDATE ... patient_user_id` and calls `assertOwnership`). Automated: `patient-isolation.test.ts` calls 15 read, mutation and practice-only functions as the wrong patient; all refused, no identity, time or type data in any result, database row and history unchanged, refusal identical to a nonexistent reference. Live (`f33a044`): HTML, RSC, prefetch and RSC-with-router-state responses for another patient's reference contain no appointment data; denied and nonexistent RSC payloads have equal length; page title is static; list and history exclude it; anonymous requests redirect. Not covered: a direct HTTP call of a mutating Server Action. |
| Privacy | IMPLEMENTED | Patients list shows names and counts only (no email or phone); clinical permissions denied for all; `CLINICAL_ACCESS_ENABLED=true` stops startup. |
| Audit logging | IMPLEMENTED | `audit_logs` and `security_events` tables written by identity operations; log content and retention not reviewed this session. |
| Secrets handling | TESTED_LOCAL | `gitleaks` over 53 commits: 8 findings, all test fixtures; no real credential. Redaction tests for seed script output. |
| Dev-only tooling in production | TESTED_LOCAL | `src/lib/identity/dev-tooling-guard.test.ts`: the mail sink refuses staging/production/NODE_ENV=production; app code does not import it; production without Upstash is MISCONFIGURED. |
| Availability configuration writes (M14 S2, backend only) | TESTED_LOCAL (automated, PGlite) | Server-side authorization on every operation (psychologist role, `MANAGE_APPOINTMENT_SETTINGS`, active account); anonymous and patients refused with nothing written (`availability-admin.test.ts`); no psychologist id accepted from callers and every query filters on the caller's id; cross-psychologist reads and writes refused; zod validation on every write (strict objects reject extra fields); calendar lock taken before configuration is read; conflicts recomputed inside the locked transaction and a hash token bound to the exact conflict set and change makes stale acknowledgements fail; configuration and audit row in one transaction (audit failure rolls back, tested with a database trigger); existing appointments are never modified (row snapshots compared). Not yet live-verified (no UI) and not tested with real concurrent connections. |
| MFA | TESTED_LOCAL | Dormant; re-activatable with `PSYCHOLOGIST_MFA_MODE=required`; SUPER_ADMIN always requires MFA. |

## Open findings and risks
0. **M14 S2 open items:** no per-user rate limit on configuration writes or previews; the two-tab edit token (`updated_at`) is deferred to S3; real concurrent-connection tests are stage S5; a pending reschedule proposal's range is not part of conflict detection; mutation checks for the audit transaction need real PostgreSQL (see `TESTING_QA_STATUS.md`).
0. Verified versus unverified: live-verified locally = login/logout, recovery including expiry, supersession and reuse, the 9th-attempt rate limit, isolation responses, route redirects. Automated only = hashing, session expiry, MFA, Upstash behaviour (fakes), fail-closed production config, CSRF defaults, ownership on every mutation. Unverified = anything over real HTTPS, real SMTP, live Upstash, Neon or PostgreSQL 16.
1. **HTTPS cookie flags, real SMTP, live Upstash, PostgreSQL 16 and Neon behaviour are unverified.** (blocker for production)
2. Per-IP lockout can block legitimate users behind a shared IP (design trade-off; not changed).
3. `next dev` logs server-action arguments, so a password appeared once in a development log. Production build not affected; do not paste dev logs.
4. Sessions created before the password-only marker existed cannot be told apart from MFA-verified ones.
5. CSP is moderate (`unsafe-inline`, `unsafe-eval`); CSRF relies on framework defaults.
6. Practice navigation cannot edit availability; operational hours are seeded only.
7. The recovery code verification does not increment `attempt_count` for already-expired codes (observed: 0 attempts on an expired row) – harmless, noted for review.
8. Vercel Hobby is non-commercial; hosting for the live practice is undecided (DEC-003).
