# Deployment status

Policy: **zero paid services**, no production deployment, no production database changes (DEC-003). Variable *names* only below, never values.

| Environment | Status | Facts and evidence |
|---|---|---|
| Local development | TESTED_LOCAL | Private PostgreSQL 18.6 cluster on loopback, `next dev` on 127.0.0.1:3100, `scripts/dev-smtp-sink.mjs`, in-memory rate limiter. Recipe: `docs/ppms/ZERO_COST_DEVELOPMENT.md`. |
| Staging (hosted) | NOT_STARTED / BLOCKED | Nothing provisioned. No Neon, Upstash, Vercel staging project or Gmail App Password. Plan (deferred): `docs/ppms/PPMS_HOSTED_STAGING_PROVISIONING_PLAN.md`. |
| Production (public website) | DEPLOYED (website only) | Vercel project `dr-vandana-website` (team Trinetra Digital Lab, Hobby), production branch `feature/dr-vandana-production-5d`, last production deployment 2026-09-10 from commit `e5183d3` (GitHub deployments API, read-only). **PPMS is not deployed.** The live site has no login. |
| PPMS in production | NOT_STARTED | Not approved; blockers below. |

## Source control and isolation
- Public repo `ravishori/dr-vandana-website` (`origin`): contains **no** PPMS branch. Its Vercel Preview environment builds every other branch pushed there, so PPMS must never be pushed to it.
- Private mirror `ravishori/dr-vandana-ppms-staging` (`staging` remote): only `integration/ppms-phase1`, default branch. Secret scan before push: gitleaks, 53 commits, 8 findings, all test fixtures.
- Vercel dashboard facts read 2026-11-29: Production = `feature/dr-vandana-production-5d`; Preview = all unassigned branches; Hobby plan; environment variable *names* include `DATABASE_URL`, `AUTH_SESSION_SECRET`, `SMTP_*`, `APP_BASE_URL`, `EMAIL_PROVIDER`, `DOCTOR_LOGIN_EMAIL`; their environment scopes and Deployment Protection were not readable.

## Configuration by area (names only)
| Area | Variables | State |
|---|---|---|
| Runtime | `APP_ENVIRONMENT` (local/staging/production), `NODE_ENV`, `APP_BASE_URL` | local only |
| Database | `DATABASE_URL` | local disposable only; guards in `src/lib/identity/local-target-guard.ts`, `migrate-target-guard.ts` |
| Auth | `AUTH_SESSION_SECRET`, `MFA_ENCRYPTION_KEY`, `PSYCHOLOGIST_MFA_MODE`, `PATIENT_REGISTRATION_ENABLED`, `CLINICAL_ACCESS_ENABLED`, `IDENTITY_PROVISION_ENABLED` | local only; production must set `PSYCHOLOGIST_MFA_MODE` explicitly |
| Email | `OTP_PROVIDER`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM_EMAIL`, `SMTP_FROM_NAME`, `APPOINTMENT_TO_EMAIL` | local sink only; Gmail never tested |
| Rate limiting | `APPOINTMENT_RATE_LIMIT_STORE`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | not configured; mandatory for any production build |
| Staging seed | `STAGING_SEED_ENABLED`, `STAGING_SEED_PSYCHOLOGIST_PASSWORD`, `STAGING_SEED_PATIENT001_PASSWORD`, `STAGING_SEED_PATIENT002_PASSWORD` | not used |

## Domain, HTTPS, backup
- Domain `drvandana.trinetralab.net` serves the public site only. HTTPS/`Secure` cookie behaviour for PPMS: **unverified**.
- Backup and recovery: NOT_STARTED (no hosted database).

## Deployment blockers (PPMS)
1. Hosting decision: Vercel Hobby is non-commercial; paid plans are not approved.
2. No hosted verification of HTTPS cookies, Gmail delivery, Upstash fail-closed, Neon/PostgreSQL 16.
3. Upstash (or an equivalent distributed limiter) is mandatory for production builds.
4. Real psychologist provisioning, real data, and clinical features are not approved.
5. Production repository must stay free of PPMS code until a release decision.
