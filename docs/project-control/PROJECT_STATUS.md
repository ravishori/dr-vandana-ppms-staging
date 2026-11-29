# Project status – Dr. Vandana website and PPMS

Read `README.md` first. This page is a dashboard; evidence lives in the other documents. If it disagrees with the code, the code is right.

## Identity
- Project: Dr. Vandana Rajiv Chaudhary website (public, live) and the Psychology Practice Management System (PPMS, in development).
- Package version: `0.1.0` (`package.json`, no release tagging).
- Recorded branch: `integration/ppms-phase1`
- Recorded commit: `62169a2` (the code state audited; the documentation commit follows it). Always compare with `git log -1`.
- Repositories: private `ravishori/dr-vandana-ppms-staging` (remote `staging`, PPMS only); public `ravishori/dr-vandana-website` (`origin`, no PPMS).
- Last comprehensive audit: 2026-11-29 (see `LAST_AUDIT.md`)

## Overall health
**PPMS authentication and appointments: working and verified on a local machine only.** Not staged, not deployed, not production ready. The public website is live and was not changed.
Working tree note: `docs:audit` reports uncommitted entries when documents are being edited; commit before relying on this page.

## Completion metrics (from `npm run docs:report`, 29 features, equal weight)
Method: each feature row in `PROJECT_FEATURE_REGISTER.md` has a status per layer. *Implemented* = that layer is `IMPLEMENTED` or higher. *Verified local/staging* = the feature's TEST status is `TESTED_LOCAL`/`TESTED_STAGING` or higher.
`N/A` layers are excluded; `NOT_AUDITED` counts as not done. No weighting, no estimates; these four measures are separate: development completion, testing completion, security verification and production readiness.

| Layer | Implemented | Verified local | Verified staging |
|---|---|---|---|
| Frontend | 90% (19/21) | 81% (17/21) | 0% (0/21) |
| Backend | 93% (27/29) | 86% (25/29) | 0% (0/29) |
| Database | 87% (13/15) | 87% (13/15) | 0% (0/15) |
| Security controls | 83% (24/29) | 83% (24/29) | 0% (0/29) |
| Testing | 86% (25/29) | 86% (25/29) | 0% (0/29) |
| Deployment | 10% (3/29) deployed – the three existing public-site features only | – | – |
| Documentation | IN_PROGRESS: control documents created 2026-11-29; the API and security pages are summaries from code reading, not generated | – | – |
| Authentication (AUTH-001..012) | all 12 `IMPLEMENTED` and `TESTED_LOCAL` | | 0 of 12 on staging |
| APIs and integrations | server actions `TESTED_LOCAL`; Gmail and Upstash code exists but real services never exercised | | |
| **Production readiness** | **0 PPMS features `PRODUCTION_READY`** (not derivable from percentages; see blockers) | | |

The "Production ready+" column of the report also counts the three already-live website features; PPMS itself is 0.

## Status by area
- Frontend: PPMS pages exist for login, registration, recovery, patient portal and practice (dashboard, appointments, patients, settings). Public site unchanged. See `PROJECT_FEATURE_REGISTER.md`.
- Backend: identity, sessions, OTP recovery, appointments, notifications implemented as Server Actions and libraries (`API_STATUS.md`).
- Database: 7 migration files, 27 tables, all executed only on PGlite and disposable local PostgreSQL 18.6; **none executed on Neon/staging/production** (`DATABASE_STATUS.md`).
- Authentication: complete locally for both roles; MFA dormant by design (DEC-004).
- Security and QA: `SECURITY_STATUS.md`, `TESTING_QA_STATUS.md`. Latest full run: 694 passed / 3 failed (external-network tests) at `62169a2`; the previous full run at `cca232b` passed 697/697.
- Deployment: local stack only; hosted staging blocked by the zero-cost decision (`DEPLOYMENT_STATUS.md`).

## Current milestone
M13 – project-control documentation system (this folder). Authentication milestone is closed for local development. Next proposed: M14 availability management (`DEVELOPMENT_ROADMAP.md`).

## Critical blockers
1. No approved, commercially suitable hosting (Vercel Hobby is non-commercial; no paid plan approved – DEC-003).
2. HTTPS `Secure` cookies, real Gmail delivery, live Upstash fail-closed behaviour and Neon/PostgreSQL 16 are unverified.
3. Real psychologist provisioning, real patient data and clinical features are not approved (DEC-007).
4. Three tests need external internet access and fail offline; CI results were not re-read.

## Immediate next actions
1. Commit and push these documents to the private mirror (`staging` remote only).
2. Start M14 with a Level 1 audit of availability code and tables.
3. Decide hosting before any hosted verification.

## Recent decisions
DEC-003 zero paid services · DEC-005 OTP recovery · DEC-006 keep scrypt · DEC-010 private mirror only · DEC-011 documentation governance (`DECISION_REGISTER.md`).

## Using this system in a new session
Read `docs/project-control/README.md`, then this page, then the rows and pages relevant to the task; run `git status`, `git log -3 --oneline`, `npm run docs:audit`; audit the module; after the work run tests, update the documents, `npm run docs:validate`, commit.
