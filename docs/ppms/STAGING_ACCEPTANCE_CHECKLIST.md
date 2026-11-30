# PPMS – Authentication staging acceptance checklist

Synthetic data only. No real patient or psychologist details. Clinical access stays off. Run in order;
record pass/fail and the date next to each line. **Nothing here has been executed yet** – this milestone
verified behaviour with unit tests against an in-memory database only.

## 0. Prerequisites (owner approval needed first)

- [ ] Neon project (Singapore `aws-ap-southeast-1`) with a **separate** staging database named `ppms_staging`.
      Never reuse a production database; the migration guard refuses non-staging targets.
- [ ] Two connection strings: **direct** endpoint (migrations only, no `-pooler`) and **pooled** endpoint (the app).
- [ ] Staging mail path that can actually receive messages (see §3). `.invalid` addresses cannot receive mail.
- [ ] Staging host serves **HTTPS** (needed to verify the `Secure` cookie flag).
- [ ] Owner has approved the session policy below and the staging run.

## 1. Configuration (names only – set values in the host, never in the repo)

| Variable | Staging value |
|---|---|
| `APP_ENVIRONMENT` | `staging` |
| `DATABASE_URL` | pooled Neon URL for `ppms_staging` |
| `AUTH_SESSION_SECRET` | random, 32+ characters |
| `MFA_ENCRYPTION_KEY` | 64 hex characters (needed even while MFA is dormant) |
| `PSYCHOLOGIST_MFA_MODE` | `password_only` (set explicitly so staging mirrors production) |
| `PATIENT_REGISTRATION_ENABLED` | `false` |
| `CLINICAL_ACCESS_ENABLED` | `false` |
| `OTP_PROVIDER=smtp` + `SMTP_*` | Gmail: `smtp.gmail.com:587` with an App Password (see `GMAIL_SMTP_AND_UPSTASH_SETUP.md`) |
| `APPOINTMENT_RATE_LIMIT_STORE=upstash`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | required for any production build; `AUTH_SESSION_SECRET` identical on every instance |
| `IDENTITY_PROVISION_ENABLED` | `true` only while provisioning, then `false` |
| `APP_BASE_URL` | the staging HTTPS URL |

Startup checks to confirm:
- [ ] App starts with the values above.
- [ ] Remove `PSYCHOLOGIST_MFA_MODE` and set `NODE_ENV=production` with `APP_ENVIRONMENT` unset → startup **fails**
      with `PSYCHOLOGIST_MFA_MODE_REQUIRED_IN_PRODUCTION`. Repeat with `PSYCHOLOGIST_MFA_MODE=nonsense` → `..._INVALID`.
- [ ] `CLINICAL_ACCESS_ENABLED=true` → startup fails.

## 2. Database and accounts

- [ ] `npm run db:migrate` against the **direct** `ppms_staging` URL only (explicit approval; the guard must accept it).
- [ ] `npm run identity:gates` and `npm run production:gates` report no blocking issue.
- [ ] Provision one synthetic psychologist (`npm run db:provision`) with a deliverable staging mailbox.
- [ ] Provision synthetic patients locally with `npm run qa:seed` (local disposable database only; creates `patient001@example.invalid`).
      Because `.invalid` cannot receive the recovery OTP, run the patient recovery test (§4.4) with a second
      synthetic patient whose email is a deliverable staging mailbox.
- [ ] Do **not** run `*.pg.test.ts` against this database (they drop the public schema). Use a throwaway database
      with `APPOINTMENT_PG_URL` if those are wanted.

## 3. Email OTP delivery

- [ ] Request a recovery code for the synthetic psychologist: message arrives, sender and wording are correct,
      the code is 6 digits and contains no link, password or token.
- [ ] Unknown email: same on-screen response, **no** email arrives.
- [ ] Resend inside 60 s: same response, no second email. After 60 s: new code, old code stops working.
- [ ] Code works once; second use fails. Code fails after 5 wrong tries. Code fails after its expiry (default 5 min).
- [ ] After a successful reset a "password was changed" email arrives (no password inside).

## 4. Browser end-to-end tests (use a clean profile per role)

1. **Psychologist login** – `/psychologist/practice/login`: password manager offers to save/fill; wrong password shows the
   generic message; correct password lands on Appointments with no MFA step.
2. **Patient login** – `/patient/login`: same, lands on the account page; no login OTP.
3. **Cookies** (DevTools → Application): `drv_practice_session` and `drv_patient_session` are separate; both `HttpOnly`,
   `SameSite=Lax`, `Secure` on HTTPS.
   - Remember Me **off**: no Max-Age/Expires (browser-session cookie).
   - Remember Me **on**: psychologist Max-Age ≈ 86400 (24 h), patient ≈ 2592000 (30 days).
   - Copy the patient cookie value into the practice cookie (and vice versa): the other portal rejects it.
4. **Recovery** (both roles): email → code → new password → success message → old password fails → new password works →
   previously open sessions in another browser are signed out → no automatic sign-in after reset.
5. **Role isolation** – psychologist credentials on `/patient/login` and patient credentials on the practice login both fail
   with the generic message.
6. **Sensitive operation** – change password asks for the current password; a wrong one is refused and rate limited.
   Appointment confirm/cancel does **not** ask for it.
7. **Appointments** – with synthetic data, patient A cannot open patient B's appointment URL; psychologist pages need login.
8. **Public site** – `/`, `/book-appointment` unchanged and reachable without login.
9. **Idle/absolute expiry** – durations are enforced and unit-tested with a fake clock. In staging, spot-check only the
   shortest: psychologist standard (30 min idle) – leave idle 31 min, reload → login page.

## 5. MFA reactivation drill (staging only)

- [ ] Set `PSYCHOLOGIST_MFA_MODE=required`, restart, revoke the psychologist's sessions.
- [ ] Login now redirects to `/psychologist/practice/mfa?enroll=1`; enrol with an authenticator app, save recovery codes,
      verify a code, sign out, sign in with a recovery code (single use).
- [ ] Appointments are reachable only after MFA. Set the mode back to `password_only` and confirm normal login.

## 6. Session policy under test (owner-approved)

| Account | Standard | Remember Me |
|---|---|---|
| Psychologist | 30 min idle / 8 h absolute | 8 h idle / 24 h absolute |
| Patient | 12 h idle / 24 h absolute | 7 days idle / 30 days absolute |

## 7. Sign-off

- [ ] All sections pass; failures logged with date, account (synthetic), and observed behaviour.
- [ ] `IDENTITY_PROVISION_ENABLED` set back to `false`; registration and clinical flags still off.
- [ ] Owner approves moving on. Real clinical data is **not** permitted until the Phase 2 gate.
