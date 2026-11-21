# PPMS – Authentication acceptance report (LOCAL run)

**Scope:** local-only acceptance of the authentication system at `integration/ppms-phase1`.
**This is not hosted-staging acceptance.** No Neon, Vercel, real SMTP, Upstash or HTTPS host was used.
All identities are synthetic (`*@example.invalid`). No clinical feature was enabled.
Run date: 2026-11-21. Browser: the built-in browser pane (driven through page scripts because the pane was hidden) plus
HTTP replays of the same server actions for header-level evidence (Set-Cookie).

## 1. Environment and isolation

| Item | Result |
|---|---|
| PostgreSQL | **18.6 (supplementary testing only – not a PostgreSQL 16 compatibility result).** No PG 16 on the machine. |
| Cluster | Private temporary cluster created with `initdb` from the installed 18.6 binaries in a scratch directory, `trust` auth, `listen_addresses=127.0.0.1`, random port **18919**. |
| Database | `ppms_local_accept01` (never `ppms_staging`). Only databases in the cluster: `postgres`, `ppms_local_accept01`. |
| Existing service | The system PostgreSQL service on **5432** (PID 8560) was never contacted for data; it was serving with the same PID before and after. |
| Clean-up | Cluster stopped and its data directory deleted; Mailpit stopped and its folder and temp database deleted; no listener left on 3100/3101/18919/18025/11025. |
| Mailpit | v1.34.0, `mailpit-windows-amd64.zip` (11,288,840 bytes) from the official `axllent/mailpit` GitHub release. SHA-256 `8f080d41…c911d7` matched the digest published by the release API before it was executed. SMTP `127.0.0.1:11025`, UI/API `127.0.0.1:18025`, localhost only. |
| App | `next dev` on `127.0.0.1:3100` for functional tests (`APP_ENVIRONMENT=local`, `PSYCHOLOGIST_MFA_MODE=password_only`, `PATIENT_REGISTRATION_ENABLED=false`, `CLINICAL_ACCESS_ENABLED=false`, `OTP_PROVIDER=smtp`). A production build (`next build`/`next start`, port 3101) was also run – see §6. |

## 2. Migration guard verification (no connection attempted for refusals)

`scripts/migrate-local.ts` refused, before any connection:

| Target | Refusal |
|---|---|
| Neon host, database `ppms_staging` | "hosted (Neon or production) endpoint, not a local database" |
| `127.0.0.1:5432/ppms_local_accept01` | "port 5432 is reserved for the system PostgreSQL service" |
| `127.0.0.1:18919/ppms_staging` | "not a disposable local database" |
| `127.0.0.1:18919/postgres` | "not a disposable local database" |

20 guard tests additionally cover Neon pooled/direct hosts with a `ppms_local_` name, production hosts, production-like
names, remote/look-alike hosts, `?host=` style overrides, malformed URLs, and prove the Neon staging guard is unchanged.
Real run against `ppms_local_accept01`: **SCHEMA PASS** – 27 tables, `must_change_password` column, `mfa_credentials` and
`mfa_recovery_codes` present, `btree_gist` installed, 4 roles seeded.
Seeded: `psychologist001@example.invalid`, `patient001@example.invalid`, `patient002@example.invalid`
(`scripts/seed-local-acceptance.ts`, same local guard, password from the environment, never committed).

## 3. Results

| # | Test | Result | Evidence |
|---|---|---|---|
| 1 | Psychologist login (email/password) | PASS | Lands on Appointments, no MFA step; `mfaRequired:false` in security events. |
| 2 | Patient login | PASS | Lands on `/patient/account`; no login OTP. |
| 3 | Wrong password, unknown user | PASS | Same message: "The email or password is not correct." |
| 4 | Role isolation at login | PASS | Psychologist credentials on patient login and patient credentials on practice login both refused, no cookie issued. |
| 5 | Cookie attributes – standard | PASS | `drv_practice_session` / `drv_patient_session`: `Path=/; HttpOnly; SameSite=lax`, **no Expires/Max-Age** (browser-session cookie). |
| 6 | Cookie attributes – Remember Me | PASS | Psychologist `Max-Age=86399` (24 h); patient `Max-Age=2591999` (30 days); both `HttpOnly; SameSite=lax`. |
| 7 | Session durations in the database | PASS | idle / absolute hours: psychologist 0.5 / 8; psychologist remembered 8 / 24; patient 12 / 24; patient remembered 168 / 720. |
| 8 | Idle and absolute expiry (real Postgres) | PASS (clock shifted in DB) | For both roles, `expires_at` in the past → redirect to login; `absolute_expires_at` in the past → redirect to login. Real elapsed time was not waited. |
| 9 | Cookie isolation | PASS | Patient token in the practice cookie → login; psychologist token in the patient cookie → login; garbage and legacy `drvandana_portal_session` → login; no cookie → login. Correct cookie → 200. |
| 10 | Other routes | PASS | `/super-admin/*` 404; legacy `/psychologist/questions` → practice login; `/`, `/about`, `/book-appointment` 200 without login; `/patient/register` shows "Registration is not available yet". |
| 11 | Ownership | PASS | patient002 booked through the UI (`APT-7GHU6N69`, pending). Owner sees it in detail and list; patient001 detail: "This appointment cannot be accessed.", absent from list; psychologist sees it; patient cookie on the practice detail → login. |
| 12 | Recovery – generic responses | PASS | Unknown email gets the same message and advances to the code step; **no email sent**. |
| 13 | Recovery – delivery | PASS | Code email arrived in Mailpit via real SMTP from `noreply@example.invalid`: 6-digit code, no link, no password. |
| 14 | Recovery – wrong code, attempt limit | PASS | Wrong code refused; after 5 attempts (5/5 in the table) the **correct** code was refused. |
| 15 | Recovery – resend cooldown | PASS | Request inside 60 s: same message, no second email. After shifting the challenge back 2 min: new email, old code refused. |
| 16 | Recovery – single use, expiry, hashing | PASS | Code accepted once, replay refused; challenge past expiry → refused and marked EXPIRED; `otp_hash` is 64 hex chars, no stored 6-digit value. |
| 17 | Reset and session revocation | PASS | Mismatched confirmation refused; reset succeeded; "password was changed" email received (no password inside); an existing patient002 session became 307 → login; old password refused; new password works; reset created no session. |
| 18 | Password manager attributes | PASS | `type=email autocomplete=username`, `current-password`, `new-password` (×2) with a hidden username field, `one-time-code inputmode=numeric`. |
| 19 | Rate limiting | PASS **after fix** | Initially no limit applied (finding F2). After the fix: attempts 1–8 normal, 9th onward "Please wait a little while before trying again."; a correct password was also refused while limited. |
| 20 | MFA: password-only session then `required` | PASS | Session created under `password_only` → 307 to login after restart with `required`; row revoked, marker present. Patient session unaffected (200). |
| 21 | MFA: enrolment and TOTP login | PASS | Fresh login under `required` → `/mfa?enroll=1`; setup key shown; confirmation showed 10 recovery codes once; TOTP verify → Appointments. Pre-MFA session → 307 to MFA for Appointments and change-password. |
| 22 | MFA: recovery code, replay | PASS | Recovery code login succeeded; reused code refused; unused code accepted once; wrong TOTP refused; TOTP step replay refused (same code accepted once, then refused). |
| 23 | MFA: back to `password_only` | PASS | Pending-MFA session became usable; enrolled psychologist signs in without MFA; credential row and 10 recovery codes (8 unused) preserved. |
| 24 | Production startup guard | PASS | `NODE_ENV=production`, no `APP_ENVIRONMENT`: mode unset → REFUSED (`..._REQUIRED_IN_PRODUCTION`); `nonsense` → REFUSED; `deferred` → REFUSED; `password_only` and `required` → OK. |
| 25 | Log/DB hygiene | PASS with note | No OTP, TOTP secret, recovery code or reset password appeared in server logs or security-event metadata. See F3. |

Security-event totals for the run: 41 LOGIN_SUCCESS, 20 LOGIN_FAILURE, 8 MFA_FAILURE, 8 OTP_VERIFICATION_FAILURE,
6 OTP_VERIFICATION_SUCCESS, 1 PASSWORD_RESET, 4 SESSION_REVOKED, 1 MFA_ENABLED.

## 4. Findings

- **F1 – FIXED: no email-only OTP provider.** The only recognised vendor was `twilio` (SMS + email), so password
  recovery could not send mail without a Twilio account. Added `OTP_PROVIDER=smtp` (email via SMTP; SMS stays fail-closed)
  in `otp-providers/select.ts` with tests. Patient registration still needs an SMS vendor and stays disabled.
- **F2 – FIXED: in-memory rate limiter never accumulated.** `createIdentityRateLimiter()` built a new limiter per call and
  the runtime builds a new context per request. Now one limiter per process (`rate-limit.ts`) with a regression test.
  Production is unaffected: it requires Upstash.
- **F3 – note:** `next dev` prints server-action arguments, so the synthetic login password appeared once in the dev log.
  Only in development mode; do not run `next dev` with real credentials.
- **F4 – limitation:** PostgreSQL 18, not 16.
- **F5 – limitation:** "Secure" cannot be observed over HTTP. Verified at library level only:
  `sessionCookieOptions` with production config returns `{"httpOnly":true,"secure":true,"sameSite":"lax"}`.

## 5. Not tested in this run

- HTTPS `Secure` cookie in a browser; hosted SMTP deliverability; Neon behaviour and PostgreSQL 16 compatibility.
- Psychologist recovery completed end to end (code verification was tested; reset completion was tested on a patient –
  same library path). Forced password change after provisioning; patient registration/SMS; public enquiry email path.
- Idle/absolute expiry by real elapsed time (clock shifted in the database instead).
- Upstash-backed rate limiting.

## 6. Production-mode run

`next build` succeeded and `next start` (port 3101) served the site. A correct-credential login returned "Please wait a
little while before trying again." because production requires `APPOINTMENT_RATE_LIMIT_STORE=upstash` with
`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`; without them identity operations fail closed. So a production-mode
login cannot be exercised locally without an Upstash store.

## 7. Outstanding hosted-staging requirements (separate approval)

1. Neon project (`aws-ap-southeast-1`, database `ppms_staging`), direct URL for migrations, pooled URL for the app;
   PostgreSQL 16 check.
2. An **Upstash Redis** store (REST URL and token) – required for any production-mode run and for rate limiting.
3. A staging host with HTTPS, and the environment variables from `STAGING_ACCEPTANCE_CHECKLIST.md`
   (`APP_ENVIRONMENT=staging`, `PSYCHOLOGIST_MFA_MODE=password_only`, `OTP_PROVIDER=smtp`, SMTP settings).
4. A real, controlled mailbox/SMTP account for the OTP and confirmation emails.
5. Migrations through `db:migrate` (Neon guard) and provisioning of synthetic accounts there.
6. Re-run sections 3 (items 5, 6, 13–17, 19–24) on the hosted stack, including the `Secure` flag.

## 8. Reproducing locally

Scripts added: `npm run db:migrate:local`, `scripts/seed-local-acceptance.ts`. Start a private PostgreSQL cluster on a random
loopback port, create `ppms_local_<suffix>`, set `APP_ENVIRONMENT=local`, `APPLY_LOCAL_MIGRATION=true`, run the migration and
the seed (with `LOCAL_ACCEPTANCE_PASSWORD`), start Mailpit on localhost, then `next dev` with the variables in §1. Delete the
cluster afterwards.
