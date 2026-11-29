# PPMS – zero-cost development architecture (₹0)

Decision: no paid services. Nothing here creates a paid resource, upgrades a plan or deploys the portal publicly.
Development shortcuts below are **local-only** and are refused outside `APP_ENVIRONMENT=local`; production
security settings are not weakened.

## 1. Stack

| Need | Zero-cost choice | Notes |
|---|---|---|
| Source control | Existing **private** GitHub repo `ravishori/dr-vandana-ppms-staging` | Unchanged. Do not push secrets. Production repo is untouched. |
| Database | Local PostgreSQL (installed 18.x binaries, private temporary cluster) | `initdb` into a scratch folder, `listen_addresses=127.0.0.1`, a random port other than 5432, database `ppms_local_<suffix>`. Guarded by `assertLocalDisposableTarget`. Production target is PG 16 (Neon): see limitations. |
| Rate limiting | **In-memory limiter** (one per process) when `APPOINTMENT_RATE_LIMIT_STORE` is not `upstash` | Automatic outside production builds. Upstash is only needed for hosted multi-instance production, which is out of scope. A local Redis is NOT usable: the production store speaks Upstash's REST API. |
| Email | `scripts/dev-smtp-sink.mjs` (no download, loopback only) or Mailpit | The sink accepts SMTP on `127.0.0.1:11025` and exposes messages at `http://127.0.0.1:18025/messages`. It refuses to run for `NODE_ENV=production` or `APP_ENVIRONMENT=staging|production`. |
| HTTPS | Not required for functional testing | `Secure` cookie behaviour is covered by unit tests; a real HTTPS check needs a hosted URL (see limitations). |
| Hosting | None. Vercel Hobby is non-commercial only; not used, and never described as approved commercial hosting. | |

## 2. Start a local stack (PowerShell, nothing leaves the machine)

1. `initdb -D <scratch>\pgdata -U postgres --auth=trust -E UTF8`, append `listen_addresses='127.0.0.1'` and `port=18919`,
   start with `pg_ctl` (launch it with `Start-Process`; a job that exits can kill it), then `createdb -h 127.0.0.1 -p 18919 ppms_local_<suffix>`.
2. Environment (values generated per session, kept outside the repo): `APP_ENVIRONMENT=local`, `DATABASE_URL`,
   `AUTH_SESSION_SECRET` (32+ chars), `MFA_ENCRYPTION_KEY` (64 hex), `PSYCHOLOGIST_MFA_MODE=password_only`,
   `PATIENT_REGISTRATION_ENABLED=false`, `CLINICAL_ACCESS_ENABLED=false`, `OTP_PROVIDER=smtp`, `SMTP_HOST=127.0.0.1`,
   `SMTP_PORT=11025`, `SMTP_USER`/`SMTP_PASSWORD` (any dummy), `SMTP_FROM_EMAIL=noreply@example.invalid`,
   `APP_BASE_URL=http://127.0.0.1:3100`.
3. `APPLY_LOCAL_MIGRATION=true npx tsx scripts/migrate-local.ts` (expect `SCHEMA PASS`), then
   `LOCAL_ACCEPTANCE_PASSWORD=<your throwaway> npx tsx scripts/seed-local-acceptance.ts`.
4. `node scripts/dev-smtp-sink.mjs` and `npx next dev -H 127.0.0.1 -p 3100`.
5. Stop everything and delete the scratch cluster when finished.

## 3. What can be fully tested locally (no paid service)

Completely local: psychologist and patient login/logout; Remember Me and expiry (fake clock); role isolation and cookie
separation; patient ownership; appointments; dashboard, patients and settings pages; OTP password recovery for both roles
including the "password changed" email (real SMTP into the sink); OTP expiry, single use and attempt limits; in-memory
rate limiting; MFA dormant/required transitions; startup guards; the full automated suite (PGlite).

Not provable without a hosted environment: `Secure` cookie flag over real HTTPS; Gmail delivery and sending limits;
Upstash fail-closed behaviour against the real service; Neon (PG 16, pooled connections, cold starts); multi-instance
rate-limit sharing. These remain **production blockers** until a free-tier hosted check is approved.

## 4. Free-tier services (all optional, none created)

- **Neon Free / Upstash Free:** allowed but not needed for development. Create only on request.
- **Gmail SMTP:** free; requires 2-Step Verification and an App Password the owner enters privately. Sending limits apply.
- **Vercel Hobby:** personal/non-commercial use only. A public portal for a commercial practice needs a paid or other
  hosting decision later. Staging on Hobby must not be presented as approved commercial hosting.
