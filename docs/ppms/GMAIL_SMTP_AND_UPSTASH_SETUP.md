# PPMS – Gmail SMTP and Upstash Redis: configuration and security notes

Names only. Real values belong in the host's secret store, never in the repository, chat or logs.

## 1. Gmail SMTP (final provider decision)

One SMTP account carries every outgoing message: OTP codes, password-recovery confirmations, patient/psychologist
notifications and the public appointment enquiry.

| Variable | Value |
|---|---|
| `SMTP_HOST` | `smtp.gmail.com` |
| `SMTP_PORT` | `587` (STARTTLS: the code sets `secure=false`, `requireTLS=true`, so a server that cannot upgrade to TLS is refused) |
| `SMTP_USER` | `Dr.VandanaPsychologist@gmail.com` |
| `SMTP_PASSWORD` | Google **App Password** (16 characters, no spaces). Never the account password |
| `SMTP_FROM_EMAIL` | the same Gmail address (Gmail rewrites other From addresses unless a verified "Send mail as" alias exists) |
| `SMTP_FROM_NAME` | optional display name |
| `OTP_PROVIDER` | `smtp` – emailed codes only; the SMS channel stays closed |
| `APP_BASE_URL` | HTTPS URL of the host |

### Setup (done by the account owner)

1. Turn on 2-Step Verification for the Gmail account.
2. Create an App Password named for this application; copy it without spaces.
3. Store the variables above in the staging/production host secrets. Never commit them.
4. Send one test code to a mailbox you control and check delivery, sender, wording (6-digit code, no link) and that
   nothing else is exposed.
5. If the password leaks, revoke the App Password in the Google account and create a new one.

### Operational notes

- Use **real, controlled mailboxes** for staging tests. `.invalid` addresses bounce back into the Gmail inbox and can hurt
  sender reputation. (`.invalid` is fine with Mailpit.)
- Every message appears in the account's Sent folder, including one-time codes. Keep the mailbox protected.
- The same account sends the public enquiry. If Google limits or flags the account, both OTP and enquiry delivery stop.
  A consumer Gmail account has a daily sending cap; confirm the current figure.
- Recovery mail is sent only to existing accounts, at most 3 requests per address per 15 minutes plus a 60-second resend
  cooldown, so the clinic address cannot be used to mail arbitrary people.

### Safe error classification

Failures are logged with a fixed `errorClass` and nothing else: no recipient, subject, body, code, host, user or password.
The class comes only from nodemailer's machine fields (`code`, `responseCode`, enhanced status such as 5.4.5).

| `errorClass` | Typical cause | What to check |
|---|---|---|
| `auth_failed` | wrong or revoked App Password | create a new App Password; check `SMTP_USER` |
| `auth_required` | server wants authentication first | credentials not supplied |
| `tls_failed` | TLS/certificate problem | network middlebox, wrong port |
| `connection_failed` / `dns_failed` / `timeout` | network | egress rules, DNS, port 587 open |
| `provider_quota` | Gmail daily limit reached (5.4.5) | wait; reduce volume |
| `recipient_rejected` | unknown or invalid recipient (5.1.x) | the address, not your configuration |
| `temporary_failure` | 4xx, try later | retry later |
| `message_rejected` | other permanent refusal | review content/sender |
| `unknown` | anything else | check provider status |

### Local testing

Mailpit (SMTP `127.0.0.1:11025`, UI `127.0.0.1:18025`) with `OTP_PROVIDER=smtp`; see `STAGING_ACCEPTANCE_REPORT.md`.

## 2. Upstash Redis (distributed rate limiting)

| Variable | Notes |
|---|---|
| `APPOINTMENT_RATE_LIMIT_STORE` | must be `upstash` in every production build (hosted staging included) |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | from the Upstash database; host secrets only |
| `AUTH_SESSION_SECRET` | 32+ characters and **identical on every instance** |

### Behaviour

- Login, OTP send/verify, password recovery, fresh-password checks and single-use grant markers share one Redis-backed
  limiter, so limits are enforced across all instances. (Per-code OTP attempts, expiry and cooldown are in PostgreSQL.)
- **Privacy:** keys never contain an email address, mobile number or IP. Only a category label stays readable
  (`login-email:`); the rest is a truncated HMAC-SHA-256 of the whole key, keyed from `AUTH_SESSION_SECRET` with its own
  purpose label. Different secrets produce different buckets, which is why every instance needs the same secret.
- **Bounded and fail-closed:** the identity client aborts each request after 2 seconds and retries once, so one Redis request
  ends within about 4.1 seconds worst case (the first call after a Redis restart can need a second request to load the script). The library's own 5-second timer, which would otherwise allow requests while
  Redis is slow, is disabled; any timeout, HTTP error, malformed reply, missing credential or missing secret **denies** the
  request. The public enquiry and AI limiters keep their previous behaviour.
- **Visibility:** a misconfigured production build logs `IDENTITY_RATE_LIMIT_UNAVAILABLE` at startup (the public site stays up),
  `npm run identity:gates` prints `Identity rate limit store ready`, and the operator gates list the store.
  `CHECK_UPSTASH_LIVE=true npm run identity:gates` makes one bounded live call and prints `reachable: YES/NO`.

### What still needs a live environment

Real Upstash connectivity and latency, behaviour across real instances, and the account's plan limits. These are covered
by tests with a hanging/failing HTTP stand-in and a shared fake store, not by a live Upstash database.
