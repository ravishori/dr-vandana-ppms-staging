# Development roadmap

## Completed milestones (evidence in git history and `CHANGELOG.md`)
M1 identity foundation and migrations (`0001`, `0002`) · M2 appointment engine (`0003`, `0004`) · M3 patient portal and appointment lifecycle ·
M4 email notifications (`0005`) · M5 edge protection · M6 psychologist authentication UI and `PSYCHOLOGIST_MFA_MODE` · M7 authentication simplification (password + OTP recovery, dormant MFA) ·
M8 local authentication acceptance · M9 Gmail/Upstash hardening · M10 guarded staging seed with independent credentials · M11 practice dashboard, patients and settings ·
M12 zero-cost local architecture · M13 project-control documentation system (this folder).

## Current milestone
**M14 - Availability management (plan approved 2026-11-30): S1 complete** (migration 0008 and schema verification, commit `ddb912b`); **S2 complete** (`6f70b2d`); **S3 complete** (psychologist availability page and Server Actions, `aae6d8f`); **S4 complete** (patient booking experience, `dfd7818` and `0cfc0de`). **S5 and S6 complete** (`4e33ab0`; gates in `TESTING_QA_STATUS.md`); QA-Foundation Q1-Q3 complete. **Enquiry stage 1 (database foundation) implemented and security-remediated; awaiting owner review of the conditional remediation report and decisions before stage 2.** QA-Foundation Q4-Q6 remain. Plan: `M14_AVAILABILITY_PLAN.md`. Authentication milestone is closed for local development; its remaining items are hosted-only (see Blockers).

## Upcoming (priority order, all zero-cost)
1. **M14 – Practice availability management:** UI for hours, breaks and exceptions (today they are only seeded) with server-side authorization and tests.
2. **M15 – Patient detail view for the psychologist (operational data only):** pagination/search for the Patients page; no clinical data.
3. **M16 – Browser end-to-end tests** (a free local runner) for login, recovery, booking and isolation, replacing the manual run.
4. **M17 – CSRF/XSS hardening review:** explicit cross-origin POST test, tighten CSP where feasible.
5. **M18 – Hosting decision:** choose commercial-suitable hosting at a cost the owner approves; then the deferred hosted-staging verification.
6. **Later (gated):** clinical features only after the Phase 2 gate and owner approval; WhatsApp out of scope.

## Enquiry and appointment-request programme (design stage, owner decisions recorded as DEC-014)
Design documents: `ENQUIRY_INTAKE_ASSESSMENT.md` and `ENQUIRY_MODULES_AB_TECHNICAL_DESIGN.md`. Implementation is **not authorized** until the owner approves the design. Order fixed by the owner: M14 S5/S6, then QA-Foundation Q1-Q3, then this work; Q4/Q5 are needed before its acceptance gate. Module C is deferred behind the Phase 2 clinical gate. Production persistence also needs an approved privacy policy, retention schedule, legal review, mandatory MFA, encrypted backups with a tested restoration, and researched hosting options (none chosen or purchased).

## Technical debt
- **Test-infrastructure risk (new):** running the whole suite in parallel occasionally kills one or more test workers with `Fatal process out of memory: Zone` or `PGlite failed to initialize properly` (seen in four runs on 2026-11-30; every affected file passes alone). It makes whole files disappear from the totals. To be fixed in QA-Foundation Q4 (cap test concurrency, make file-level failures loud).
- Only PostgreSQL 18.6 locally; PG 16 compatibility is proven only by CI (not re-read).
- `npm test` is slow (~6 min) and some tests contact external websites; make network tests optional.
- Test discovery only covers `src/lib` and `src/data`; tests elsewhere are silently skipped.
- Dev-server logging of action arguments; per-IP limiter lockout on shared IPs; sessions from before the password-only marker.
- Minimal Settings page; unreachable "Dashboard" analytics beyond four counts.

## Dependencies
Hosted verification depends on the hosting decision and free-tier accounts the owner creates; Gmail needs an owner-entered App Password; clinical work depends on legal/privacy sign-off.

## Blockers
1. No approved commercial-suitable hosting (Hobby is non-commercial; no paid plan approved).
2. HTTPS cookies, real SMTP, live Upstash, Neon/PG 16 unverified.
3. Real psychologist account, real patient data and clinical features not approved.

## Proposed next development activity
Start M14 (availability management) with a Level 1 targeted audit of `src/lib/appointments/availability.ts` and the `practice_hours` / `availability_exceptions` tables.
