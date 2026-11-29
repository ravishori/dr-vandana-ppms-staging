# Last comprehensive audit

> **Governance Verification Sprint, 2026-11-29 (Level 2), commit `f33a044`** - re-verified isolation (code, tests, live HTML/RSC), consumed-code reuse (live), the external-network test failures (root cause found and fixed), the feature-register scope split, and all quality gates (707/707 tests). The rest of this page is the earlier Level 3 audit at `62169a2`.

### Sprint findings
| # | Finding | Severity | Status |
|---|---|---|---|
| S1 | Three tests failed because Node 24's 250 ms connection-attempt timeout aborts slow IPv4-only hosts (nimh.nih.gov) while curl succeeds; the unit suite depended on the internet | Medium (false failures) | Fixed: injected fetch plus `npm run test:network` (CI step added) |
| S2 | Register did not separate live website features from undeployed PPMS features | Low (documentation) | Fixed: Scope column and per-scope metrics |
| S3 | Isolation was proven by test for only 3 operations | Low | Fixed: 15-operation test and live HTML/RSC probe; no leak found |
| S4 | Consumed-code reuse not verified live | Low | Verified live |
| S5 | A direct HTTP call of a mutating Server Action by the wrong user is untested | Low | Open (function level covered) |
| S6 | Per-IP rate limit blocks all accounts from one IP; CSP moderate; CSRF is framework default | Low to Medium (design trade-offs) | Open, unchanged |
| S7 | No security defect found in the isolation or recovery paths | - | - |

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
