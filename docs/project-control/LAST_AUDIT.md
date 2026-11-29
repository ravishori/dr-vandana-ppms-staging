# Last comprehensive audit

- **Audit date:** 2026-11-29 (Level 3 for the PPMS authentication and appointment areas; Level 1 only for the public website)
- **Branch / commit audited:** `integration/ppms-phase1` at `62169a2` (documentation added afterwards)
- **Method:** repository inspection (`npm run docs:audit`), migration SQL parsing, git history, Vercel dashboard and GitHub deployment records (read-only), full test runs, a manual live local run. No code was changed by the audit itself except the documented additions.

## Scope and files inspected
`drizzle/*.sql`, `src/lib/identity/**`, `src/lib/appointments/**`, `src/lib/notifications/**`, `src/app/{patient,psychologist,account-recovery,practice-auth}/**`, `src/middleware.ts`, `src/config/**`,
`scripts/**`, `.github/workflows/ci.yml`, `docs/ppms/**`, package scripts, git branches/worktrees, Vercel project settings, GitHub deployments.
**Not audited in depth:** public website pages, Ask Dr. Vandana AI content and retrieval, `/api/internal/errors`, design system, curriculum data.

## Findings
1. PPMS authentication (psychologist and patient), recovery, isolation, dashboards, appointments: implemented and verified **locally only** (TESTED_LOCAL); nothing hosted.
2. The live website has no login; PPMS is undeployed; the private mirror holds only `integration/ppms-phase1`.
3. Three external-URL tests fail when Node cannot reach nimh.nih.gov; `staging-seed.test.ts` can time out under heavy load (passes alone). Not PPMS regressions.
4. Test discovery only covers `src/lib` and `src/data`.
5. Per-IP login limiting blocks every account from the same IP; the dev server logs action arguments.

## Discrepancies found
- The repository folder named in the request (`D:\ravishori\Dr-vandana`) is checked out on `docs/content-governance`; PPMS code lives in the worktree `C:\Users\ravin\dr-vandana-ppms` on `integration/ppms-phase1`. Control documents were therefore created on the PPMS branch.
- The earlier hosted-staging plan assumed paid hosting; it was rewritten for zero cost.
- `docs/ppms/STAGING_ACCEPTANCE_REPORT.md` is dated 2026-11-21 and says the practice nav's dashboard links 404; that was fixed in `cca232b` (the report is historical).
- Earlier session summaries listed 13 clinical-platform documents; the folder now contains 19 files (not investigated; outside this repository).

## Unresolved
Hosting decision; HTTPS/Gmail/Upstash/PG 16 verification; availability management UI; browser E2E tests; CSRF cross-origin test; CI results not re-read.

## Recommended actions
Follow `DEVELOPMENT_ROADMAP.md` (M14 first). Re-run a Level 3 audit before any release or hosted deployment.
