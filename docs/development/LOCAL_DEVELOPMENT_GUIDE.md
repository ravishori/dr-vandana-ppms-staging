# Local development guide (Windows, PowerShell)

Everything here runs on one Windows machine with no paid service. Commands marked **verified** were executed against this repository on 2026-12-07 (Node 24.15, PostgreSQL 18.6, Windows 11) and their output is quoted. Commands marked **documented** come from the repository's own scripts and documents and were not re-run for this guide. Never run any of this against a production or shared database: the scripts refuse non-local targets.

The application is **one Next.js 16 / React 19 / TypeScript project** (no separate backend or middleware service). "Backend" means Server Actions, route handlers and the libraries under `src/lib`; "middleware" is `src/middleware.ts` (edge). The database is PostgreSQL through Drizzle; unit tests use an in-process PostgreSQL (PGlite).

## 1. Prerequisites

| Need | Version | Notes |
|---|---|---|
| Windows | 10 or 11 | PowerShell 7 recommended |
| Node.js | 22 or newer (24.15 used here) | CI uses 22 |
| npm | the one bundled with Node | dependencies are installed with `npm install` |
| Git | any recent | |
| PostgreSQL binaries | 16 or newer (18.6 used locally; CI tests 16) | only the `bin` folder is needed; no Windows service is required |
| Disk | about 3 GB free | `node_modules`, a test cluster, build output |

No Docker, Redis or cloud account is needed. Email is tested with the included local mail sink.

## 2. First-time setup (verified steps unless marked)

```powershell
git clone https://github.com/ravishori/dr-vandana-ppms-staging.git   # private repository; use your own checkout path
cd dr-vandana-ppms
git checkout integration/ppms-phase1        # or the feature branch you were given
npm install
```

Project layout (the parts you will touch): `src/app` (pages, Server Actions, route handlers), `src/components`, `src/lib` (identity, appointments, notifications, practice, observability), `src/middleware.ts`, `drizzle` (numbered SQL migrations with `.down.sql`), `scripts` (migration, seed, worker, test runners), `docs` (this guide, `project-control`, `qa`, `ppms`).

### 2.1 Create a private local PostgreSQL cluster

The cluster lives in a scratch folder and listens on loopback only, on a port other than 5432 (the safety guards require this).

```powershell
$bin  = "D:\Program Files\PostgreSQL\18\bin"          # adjust to your PostgreSQL bin folder
$data = Join-Path $env:TEMP "ppms-local\pgdata"
New-Item -ItemType Directory -Force $data | Out-Null
& "$bin\initdb.exe" -D $data -U postgres --auth=trust -E UTF8
Add-Content "$data\postgresql.conf" "`nlisten_addresses = '127.0.0.1'`nport = 54337`nfsync = off"
Start-Process -FilePath "$bin\pg_ctl.exe" -ArgumentList @("start","-D",$data,"-l",(Join-Path (Split-Path $data) "pg.log"),"-w") -WindowStyle Hidden
Start-Sleep -Seconds 6
& "$bin\pg_isready.exe" -h 127.0.0.1 -p 54337
& "$bin\createdb.exe" -h 127.0.0.1 -p 54337 -U postgres ppms_local_dev
```

Expected: `127.0.0.1:54337 - accepting connections`. The database name **must** start with `ppms_local_`. (`initdb` prints a harmless `pg_ctl ... start` hint; ignore it.)

### 2.2 Environment variables

Copy `.env.example` to `.env.local` (git-ignored) **or** set them in the PowerShell session. Real values never go into a file that is committed. For a local session:

```powershell
$env:APP_ENVIRONMENT = "local"
$env:DATABASE_URL = "postgres://postgres@127.0.0.1:54337/ppms_local_dev"
$hex = { -join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) }) }   # 64 random hex characters (verified)
$env:AUTH_SESSION_SECRET = & $hex      # 32+ characters; random per session is fine locally (sessions end when it changes)
$env:MFA_ENCRYPTION_KEY  = & $hex      # 64 hex characters; local throwaway, never reuse a real key
$env:PSYCHOLOGIST_MFA_MODE = "password_only"
$env:PATIENT_REGISTRATION_ENABLED = "false"
$env:CLINICAL_ACCESS_ENABLED = "false"
$env:OTP_PROVIDER = "smtp"
$env:SMTP_HOST = "127.0.0.1"; $env:SMTP_PORT = "11025"
$env:SMTP_USER = "dummy"; $env:SMTP_PASSWORD = "dummy-local-password"; $env:SMTP_FROM_EMAIL = "noreply@example.invalid"
$env:APP_BASE_URL = "http://127.0.0.1:3100"
```

`.env.example` documents every variable name with placeholders (identity, email, rate limiting, AI, notifications, logging). `ENQUIRY_STORAGE_ENABLED` must stay `false`.

### 2.3 Migrate and seed

```powershell
$env:APPLY_LOCAL_MIGRATION = "true"
npm run db:migrate:local
Remove-Item Env:APPLY_LOCAL_MIGRATION
npm run qa:seed
```

Verified output ends with `Local migration applied to ppms_local_dev on 127.0.0.1:54337.` and `SCHEMA PASS`, then `Synthetic accounts ready (local only).` and `Credentials written to ...\.qa-credentials.local.json (git-ignored). The password is not printed.` The default runner applies the identity and appointment migrations (0001 to 0008, 0013). The enquiry migrations (0009 to 0012) are applied only with `MIGRATE_ENQUIRY=true` and are not needed for the portal. The migrate command refuses any database that is not a loopback `ppms_local_*` database on a non-5432 port.

Test accounts are described in `docs/security/USER_ROLES_AND_PERMISSIONS.md` (section 5, "Local test accounts and how to create administrators"). `qa:seed` now also creates `superadmin001`, `admin001` and `staff001` (reserved `.invalid` addresses), each with its **own** generated password stored under `internalPasswords` in `.qa-credentials.local.json` (git-ignored; never printed). Internal portals: `/super-admin/login`, `/admin/login`, `/staff/login`. Each account must enrol an authenticator (2-step verification) at first sign-in: the page shows a key to add to any authenticator app, then asks for a code. The default migration runner also applies `0014_admin_rbac.sql`.

## 3. Normal daily startup

```powershell
# 1. database (skip if it is already running)
& "$bin\pg_isready.exe" -h 127.0.0.1 -p 54337
#    if not: repeat the Start-Process line from 2.1
# 2. mail sink (separate PowerShell window; keeps running)
node scripts\dev-smtp-sink.mjs            # SMTP on 127.0.0.1:11025, message viewer on http://127.0.0.1:18025/messages
# 3. application (environment variables from 2.2 must be set in this window)
npx next dev -H 127.0.0.1 -p 3100
```

Verified: the dev server prints `Ready in ~2 s`. Startup also logs configuration warnings (for example `ERROR_NOTIFY_EMAIL is not configured`); these are expected locally.

| What | URL |
|---|---|
| Public website | http://127.0.0.1:3100/ |
| Practice (psychologist) login | http://127.0.0.1:3100/psychologist/practice/login |
| Patient login | http://127.0.0.1:3100/patient/login |
| Mail sink viewer | http://127.0.0.1:18025/messages |

There is **no health-check endpoint and no API documentation** (the application uses Server Actions; only two route handlers exist, listed in `docs/project-control/API_ENDPOINT_REGISTRY.md`). To check that the server is up, request the practice login page and expect HTTP 200.

## 4. Local workflow checks

- **Authentication**: sign in as the seeded psychologist (credentials file, section 2.3). Patients sign in at the patient login.
- **Appointment workflow**: patients request appointments in the patient portal (`/patient/appointments/new`); the psychologist confirms, reschedules or cancels under `/psychologist/practice/appointments` (list and calendar views). To create appointments for a demo without clicking, book as a patient first.
- **Email**: after a booking or confirmation, run `npm run notifications:process` (or the **Messages** page, "Send due messages now"), then open the mail sink viewer. This sends to the local sink only. The worker refuses to run unless `APP_ENVIRONMENT` is exactly `local` or `staging`.
- **Error log**: errors are written to `logs\app-YYYY-MM-DD.log` and `logs\error-YYYY-MM-DD.log` (git-ignored) and to the database table `error_events`; browse them under **Errors** in the practice portal.

## 5. Automated tests, lint, types, production build

```powershell
npm test                 # unit tests, bounded concurrency (about 10 minutes on a typical laptop); 968 tests passed at commit 16ecc7c, before the observability work
npm run test:serial      # same tests one at a time (slower, most reliable)
npm run typecheck
npm run lint             # 0 errors; 2 existing warnings in unrelated files
npm run docs:validate    # documentation consistency
npm run qa:validate      # QA catalogue
npm run build            # production build (needs no database); delete the .next folder afterwards if disk is short
```

Real-PostgreSQL tests (destructive: they drop and recreate schema `public`) run only against a disposable local database:

```powershell
& "$bin\createdb.exe" -h 127.0.0.1 -p 54337 -U postgres ppms_local_test
$env:APPOINTMENT_PG_URL = "postgres://postgres@127.0.0.1:54337/ppms_local_test"
npm run test:pg          # prints "test:pg OK: N files, M tests, 0 skipped, 0 failed."
Remove-Item Env:APPOINTMENT_PG_URL
```

Do not run `npm run test:unlimited` on a small machine; it has caused memory exhaustion.

## 6. Reset, backup and restore

- **Reset data**: stop the app, drop and recreate the database, migrate and seed again:
  ```powershell
  & "$bin\dropdb.exe" -h 127.0.0.1 -p 54337 -U postgres ppms_local_dev
  & "$bin\createdb.exe" -h 127.0.0.1 -p 54337 -U postgres ppms_local_dev
  $env:APPLY_LOCAL_MIGRATION = "true"; npm run db:migrate:local; Remove-Item Env:APPLY_LOCAL_MIGRATION; npm run qa:seed
  ```
- **Reset only the credentials file**: `npm run qa:reset` (verified: `Removed the local credentials file...`).
- **Backup** (documented, standard PostgreSQL tools): `& "$bin\pg_dump.exe" -h 127.0.0.1 -p 54337 -U postgres -Fc -f ppms_local_dev.dump ppms_local_dev`. **Restore**: create an empty database, then `& "$bin\pg_restore.exe" -h 127.0.0.1 -p 54337 -U postgres -d <database> ppms_local_dev.dump`. Backups of local synthetic data are not secrets, but keep them out of Git.
- **Logs**: delete the `logs` folder at any time; old files are also removed automatically after 14 days (`LOG_RETENTION_DAYS`).

## 7. Shutdown

Press Ctrl+C in the `next dev` and mail-sink windows, then stop the database:
```powershell
& "$bin\pg_ctl.exe" stop -D $data -m fast     # verified: "server stopped"
```
Delete the scratch cluster folder when finished.

## 8. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `EADDRINUSE ... 3100` | An old dev server is still running: `netstat -ano | findstr :3100`, then `taskkill /F /PID <pid>`. |
| `Refusing ... not a local disposable database` | The database name must start with `ppms_local_`, host `127.0.0.1`/`localhost`, port not 5432, and `APP_ENVIRONMENT=local`. |
| `ENOSPC` / disk full during tests or build | Free space (delete `.next`, `logs`, old scratch clusters); rerun, do not trust a run that hit the error. |
| Tests killed or very slow | Use `npm run test:serial`; avoid `test:unlimited`. |
| Turbopack error `does not support external modules (request: node:fs)` | A server-only Node module reached a client bundle. Use the pattern in `src/lib/observability/file-logger.ts` (load built-ins at call time). |
| Sign-in loops back to the login page | The session secret or MFA key variables are missing, or the seeded password changed after `qa:reset`; run `npm run qa:seed` again. |
| No email in the sink | The sink is not running, or you have not run `npm run notifications:process`; emails are queued, not sent in the request. |
| `psql` or `initdb` not found | Use the full path to the PostgreSQL `bin` folder as in section 2.1. |
| Browser shows "Something went wrong. Reference: ERR-..." | Search the reference (correlation ID) in the Errors page or in `logs\error-*.log`. |

Related documents: `docs/ppms/ZERO_COST_DEVELOPMENT.md` (design rationale), `docs/ppms/GMAIL_SMTP_AND_UPSTASH_SETUP.md` (real email, owner-approved only), `docs/project-control/README.md` (documentation system).
