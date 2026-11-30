# PPMS current development status (source of truth as of 2026-11-30)

Evidence base: repository at commit `12f2b8e` (branch `fix/ppms-s2-a-final-remediation`, the newest PPMS code), `PROJECT_FEATURE_REGISTER.md` (48 features), `TESTING_QA_STATUS.md`, `PPMS_REMAINING_RISK_REGISTER.md`, `DECISION_REGISTER.md`, the independent audit and remediation reports, `docs/qa/test-cases`, `drizzle/`, `src/`, and GitHub Actions. Where this page and the code disagree, the code is right. Vocabulary: **Implemented** = code exists; **Tested** = automated tests pass (local, CI); **Independently verified** = an audit separate from the author reproduced it; **Production-ready** = verified on staging/hosting with real services. **Nothing in PPMS is production-ready or deployed.** The public website (WEB-001, WEB-002, APPT-001) is live and was not changed.

## 1. Feature dashboard

Status words: Complete (for local development scope), Partial, In progress, Pending, Deferred, Blocked. "Local" means PGlite plus disposable local PostgreSQL 18.6 and, for database tests, CI PostgreSQL 16.16. No feature below has run on hosted staging.

| Feature / module | Status | Backend | Frontend | Database | Security | Testing / QA | Remaining work | Evidence |
|---|---|---|---|---|---|---|---|---|
| Identity: psychologist and patient login, logout, sessions (AUTH-001, 003, 005) | Complete (local) | Implemented | Implemented | Implemented (0001) | Implemented | Tested local | Hosted HTTPS cookie run; real account provisioning (not approved) | `src/lib/identity/authentication.ts`, `sessions.ts`, `src/app/patient/login`, `src/app/psychologist/practice/login`; register AUTH rows |
| Registration, email and phone verification, OTP recovery (AUTH-002, 004) | Complete (local) | Implemented | Implemented | Implemented | Implemented | Tested local | Real Gmail/SMS delivery never exercised; registration disabled by default | `registration.ts`, `verification.ts`, `password-reset.ts` |
| Rate limiting (AUTH-006, OPS-002) | Partial | Implemented | n/a | n/a | Implemented | Unit tests with fakes | No live Upstash; production needs it | `src/lib/rate-limit/upstash-store.ts` |
| MFA (TOTP, recovery codes) (AUTH-008) | Partial, dormant by design | Implemented | Implemented (`/psychologist/practice/mfa`) | Implemented (0002) | Implemented | Tested local | DEC-022 now requires MFA for SUPER_ADMIN, PSYCHOLOGIST and STAFF with no exemption: policy change, STAFF path and enforcement are S2-D | `mfa.ts`, `docs/ppms/MFA_DORMANT_CAPABILITY.md` |
| User roles and authorisation (AUTH-012) | Partial | Implemented (patient isolation, role checks) | Implemented | Implemented | Implemented | Tested local | STAFF has no login path or permission set (owner input); enquiry portal authorisation not built (S2-D) | `authorization.ts`, `patient-isolation.test.ts` |
| Appointment engine, booking, idempotency, concurrency (APPT-002) | Complete (local) | Implemented | Implemented | Implemented (0003, 0004) | Implemented | Tested local, real-PostgreSQL concurrency tests in CI | Hosted run | `booking.ts`, `booking.pg.test.ts` |
| Patient portal appointments (APPT-003) and psychologist appointment management (APPT-004) | Complete (local) | Implemented | Implemented | Implemented | Implemented | Tested local | Cancel/reschedule and mutation actions not browser-exercised on staging | `patient-portal.ts`, `lifecycle.ts`, `src/app/patient/appointments`, `src/app/psychologist/practice/appointments` |
| Availability management (AVAIL-001..007) | Complete (local) | Implemented | Implemented | Implemented (0008) | Implemented | Tested local, 7 real-PostgreSQL tests | Screen-reader and axe checks not done; not on staging | `availability-admin.ts`, `src/app/psychologist/practice/availability`, `M14_AVAILABILITY_PLAN.md` |
| Patient management (PRAC-002) | Partial | Implemented | Implemented (names and counts only) | n/a | Implemented | Tested local | No patient detail, search or pagination (limit 200); no clinical content by design | `src/app/psychologist/practice/patients/page.tsx` |
| Practice dashboard and settings (PRAC-001, 003) | Partial | Implemented | Implemented | n/a | Implemented | Tested local | Minimal settings; no analytics | `practice/page.tsx`, `settings/page.tsx` |
| Notifications: outbox, dispatch, Gmail SMTP (APPT-005, OPS-001) | Partial | Implemented | n/a | Implemented (0005) | Implemented | Tested with a local sink | Real delivery never sent; enquiry notification workflow not built; WhatsApp out of scope | `src/lib/notifications/dispatcher.ts`, `email-service.ts` |
| Audit logging with integrity (ENQ-008, S2-A) | Implemented and tested, **independent re-audit of final remediation pending** | Implemented (`audit-metadata.ts`, writers) | n/a | Implemented (0010, 0011) | Append-only, derived identity source, recursive metadata guard, fixed search paths | 940 unit + 38 PostgreSQL tests; CI green on `12f2b8e` | No enquiry audit-event writer or catalogue; owner/superuser can disable triggers (R-05); role separation is S2-B | `drizzle/0010`, `0011`, `S2_A_FINAL_REMEDIATION_REPORT.md` |
| Confirmation history (ENQ-009, S2-A) | Implemented and tested, **re-audit pending** | Implemented | n/a | Implemented (0010, 0012) | Append-only, written atomically by a SECURITY DEFINER trigger; insert guard needs the writer's owner role | Same as above, incl. concurrency and adversarial roles | Depends on S2-B role separation (R-38); acting user application-asserted; not used by any form or portal yet | `drizzle/0010`, `0012`, `audit-history.pg.test.ts` |
| Enquiry encryption and key handling (ENQ-005) | Partial | Implemented (crypto, keyring, runtime gate) | n/a | Implemented (0009) | Implemented | Tested local | Key custody, rotation job, re-index and re-encrypt jobs (S2-C); owner decisions on custodians and interval | `src/lib/enquiry/crypto.ts`, `config.ts`, `runtime.ts`, `ENQUIRY_ENCRYPTION_ARCHITECTURE.md` |
| **Module A: General Enquiry** (ENQ-001) | **In progress (foundation only)** | Not started (no form, action or submission service) | Not started | Implemented (0009 tables, triggers) | Database guards implemented | Database tests only | S2-A to S2-E prerequisites, then S2-F; storage flag `ENQUIRY_STORAGE_ENABLED=false` | `drizzle/0009_enquiry_core.sql`, `ENQUIRY_MODULES_AB_TECHNICAL_DESIGN.md` |
| **Module B: Appointment Request** (ENQ-002) | **In progress (foundation only)** | Not started | Not started | Implemented (0009) | Database guards implemented | Database tests only | S2-G; never auto-confirmed; confirmation history exists | same |
| Enquiry administration in the portal (ENQ-003) | Pending | Not started | Not started | Not started | Not started | Not started | Needs STAFF path, MFA for all roles, permission matrix (S2-D, owner input) | design only |
| Enquiry notifications (ENQ-004) | Pending | Not started | n/a | Not started | Not started | Not started | S2-H; real SMTP only on owner request | design only |
| Retention, deletion, legal hold (ENQ-006) | Pending (approach only) | Not started | n/a | Not started | Not started | Not started | DEC-017 approves the approach only; no periods, no job; owner and legal input | `DECISION_REGISTER.md` |
| **Module C: Confidential Client Intake** (ENQ-007) | **Deferred** | Not started | Not started | Not started | Not started | Not started | Phase 2 clinical gate | `ENQUIRY_MODULES_AB_TECHNICAL_DESIGN.md` |
| Clinical notes and records (CLIN-001) | Deferred / disabled by design | Not started | Not started | Not started | Not started | Not started | Phase 2 gate and owner approval | register |
| Reporting and analytics | Pending | Not started | Not started | Not started | Not started | Not started | Not in register; optional reporting role is only a DEC-020 provision; no requirement approved | none |
| Administration (user and role management, staff accounts) | Pending | Not started | Not started | Partial (role tables exist) | Not started | Not started | No administrator UI; STAFF provisioning needs owner decisions | none |
| Hosting and staging (HOST-001) | Blocked | n/a | n/a | Not executed on Neon | n/a | Not started | Zero-paid-services decision (DEC-003) | `PPMS_HOSTED_STAGING_PROVISIONING_PLAN.md` |
| Public website (WEB-001, 002, APPT-001) | Live, not part of this audit's scope | Implemented | Implemented | n/a | Not audited | Partly | Not re-audited | register `PRODUCTION-LIVE` rows |

## 2. Overall progress

**Method.** Two transparent measures, no weighting and no estimates beyond them.

1. **Register metric** (`npm run docs:report`, 48 features, equal weight, `N/A` layers excluded, `NOT_AUDITED` counts as not done). PPMS undeployed scope, 45 features: fully implemented **76% (34/45)**; verified locally **80% (36/45)**; verified on staging **0%**; production-ready **0%**; deployed **0%**. By layer (all 48): frontend 71% (25/35), backend 82% (37/45), database 72% (21/29), security 76% (35/46), testing 79% (38/48) implemented. Caveat: equal weighting makes many small, finished features (login variants, individual availability rows) outweigh the unbuilt enquiry modules, so 76% overstates progress toward the owner's current goal.
2. **Enquiry programme stages** (the approved sequence: Stage 1 foundation, then S2-A to S2-H, `STAGE2_APPROVED_IMPLEMENTATION_ROADMAP.md`): Stage 1 and S2-A are implemented and tested; 0 of the 7 remaining stages (S2-B to S2-H) started. That is **2 of 9 units (22%) implemented, 0 independently verified after the final S2-A remediation, 0 user-facing**. Module A and Module B have **no form, no submission path and no portal view**; today they are database tables only.

**Completed (local scope, tested):** login and sessions for both roles, registration and recovery, appointment engine, patient appointments, psychologist appointment management, availability management, local tooling and CI (unit + PostgreSQL + QA catalogue + docs validation).
**Partial:** MFA (dormant), authorisation (no STAFF), notifications (no real delivery), patient management, dashboard, rate limiting, encryption and key handling.
**In progress:** Module A and Module B (database foundation only), S2-A (implemented, awaiting fresh acceptance audit).
**Pending:** S2-B to S2-H, enquiry administration, enquiry notifications, retention, reporting, administration UI.
**Deferred:** Module C, clinical records. **Blocked:** hosting and staging.

**Tests and CI (this commit).** Unit suite 940 of 940 (bounded default); PostgreSQL suite 7 files, 38 tests, 0 skipped on local PostgreSQL 18.6 and CI PostgreSQL 16.16; QA catalogue 101 cases (58 executed, 43 planned); typecheck, build and docs validation pass; lint 0 errors, 2 existing warnings. GitHub Actions run 46419469453 on `12f2b8e`: success. Branch CI latest results: all PPMS branches green except `fix/enquiry-stage1-security-remediation` (`b7c26fa`, failed; superseded by the conditional remediation, which fixed the causes and is green). Not tested: PostgreSQL 17, managed providers (Neon), any hosted service.

**Production readiness: not ready.** Blockers: no approved hosting (DEC-003); nothing run on staging; HTTPS cookies, real Gmail, Upstash and Neon unverified; real accounts and data not approved; key custody, role holders, retention periods, STAFF permissions undecided; privacy notice and legal review not done; no monitoring or incident procedure.

## 3. Security gaps and unresolved risks

`PPMS_REMAINING_RISK_REGISTER.md` holds 39 risks (R-01 to R-39), none closed; two are Critical for real data (key custody, privacy and legal review) and about a dozen High. Most important now:
- **Role separation is not implemented (S2-B):** the runtime role, migration owner and retention role are not separated; the history insert guard (R-38), trigger protection (R-05) and schema privileges (R-34) rely on it.
- **MFA and STAFF (S2-D):** DEC-022 requires MFA for every portal role; STAFF has no login path; enquiry authorisation is not built (R-13, R-14).
- **Idempotency (S2-E):** helpers exist, no request path uses them (R-15). **Re-index and re-encrypt jobs (S2-C)** do not exist (R-07).
- **Owner inputs outstanding:** key custodians and rotation interval, role holders, STAFF permissions, retention periods, audit-event list, startup-failure isolation (DEC-025).
- **S2-A:** the final remediation (`12f2b8e`) corrected the three findings of the first acceptance audit; **a fresh independent acceptance audit has not yet been done**.
- Also open: acting-user identity is application-asserted (R-36); free text under innocent keys is not inspected (R-35); `security_events` has no database metadata guard.

## 4. Git and GitHub consolidation (inspected 2026-11-30)

- **Remotes:** `staging` = private `ravishori/dr-vandana-ppms-staging` (PPMS only); `origin` = **public** `ravishori/dr-vandana-website`. No PPMS branch exists on `origin` (checked; its one "enquiry" branch is an older website validation branch from September).
- **PPMS branches (all pushed to `staging`, local SHA = remote SHA):** one linear chain: `integration/ppms-phase1` (`8bf508f`) then `feature/enquiry-stage1-db-foundation` (`ee8da71`), `fix/enquiry-stage1-security-remediation` (`b7c26fa`), `fix/enquiry-stage1-conditional-remediation` (`0d82802`), `docs/ppms-stage1-owner-decision-pack` (`7939fe2`), `docs/ppms-approved-decisions-roadmap` (`838475f`), `feature/ppms-s2-a-audit-confirmation-history` (`dd5a318`), `fix/ppms-s2-a-targeted-hardening` (`46c608a`), `fix/ppms-s2-a-final-remediation` (`12f2b8e`, 20 commits ahead of integration). Each is an ancestor of the next; no divergence, no duplicates with conflicting content. They are intermediate review snapshots that can be retired only after the owner decides what to merge; **no branch was merged or deleted**. `integration/ppms-phase1` does not contain any enquiry or S2-A work.
- **Uncommitted PPMS work:** none (working tree clean at the start). Nothing completed was left uncommitted.
- **Other worktrees (not PPMS; untouched):** `D:/ravishori/Dr-vandana` (`docs/content-governance`, 104 untracked files: marketing archives and notes), `C:/Users/ravin/dr-vandana-clinical` (`feature/continuity-loop-inc1`, 13 untracked clinical-platform documents), `D:/ravishori/dr-vandana-recovery` (`recovery/od1-canonical-practice-email`, one modified `src/data/contact.ts` plus untracked backups and staging folders), `C:/Users/ravin/dr-vandana-integration` (`integration/website-recovery-2026`, one modified `src/data/contact.ts`), `C:/Users/ravin/dr-vandana-articles-only` (clean). These belong to the public website and clinical-planning tracks, are unreviewed and unauthorised for this task, and were left exactly as they are. Their website branches (`origin/...`) were not touched. A `main` branch locally is 2 ahead and 16 behind `origin/main`, and one stash exists on `feature/dr-vandana-production-5d`; both left alone.

## 5. Milestone roadmap

1. **Now:** fresh independent acceptance audit of S2-A at `12f2b8e`; owner review and decision on merging the PPMS chain into `integration/ppms-phase1` (no merge done here).
2. **S2-B** least-privilege role plan (needs owner role holders and grants; nothing executed on persistent databases).
3. S2-C re-index and re-encrypt jobs, then S2-D MFA and portal authorisation (needs STAFF permission set), S2-E idempotency, S2-F Module A, S2-G Module B, S2-H retention and notifications (each stage followed by an independent audit and owner approval).
4. In parallel, owner-only items: hosting decision, key custody, retention and legal review, privacy notice.
5. Production readiness only after hosted staging verification, which is blocked by DEC-003.

**Recommended next development milestone:** independent acceptance audit of S2-A, then (with owner approval) S2-B.

## 6. Restrictions confirmed

No production or persistent database touched; no real data; `ENQUIRY_STORAGE_ENABLED` stays false; Module C deferred; S2-B not started; no purchases; nothing merged or deleted; repository not published.
