# Audit history and incremental-review baseline

## 1. Baseline for the next review (keep this current)
| Field | Value |
|---|---|
| Last reviewed commit | `16ecc7c` on `feature/ppms-appointment-notifications` (the code reviewed before this documentation and observability work); update to the merge or tip commit when this branch is reviewed |
| Last full audit | S2-A acceptance audit, 2026-11-30, commit `46c608a` (scope: audit integrity and confirmation history only) |
| Last status refresh | `PPMS_CURRENT_DEVELOPMENT_STATUS.md`, 2026-11-30 (`46f39bd`); features added since are in `PROJECT_FEATURE_REGISTER.md` |
| Pending independent review | the whole programme since `46c608a`: Patient Management, Appointment Operations, Appointment Notifications, Observability, **administrative RBAC and portals (authentication and authorisation change: a full audit is warranted before real use)** |

## 2. How to review incrementally
1. `git log --oneline <last reviewed commit>..HEAD` and `git diff --stat <last reviewed commit>..HEAD`.
2. Map the changed files to features with the Evidence column of `PROJECT_FEATURE_REGISTER.md` (every feature cites its files); any file not cited is a documentation gap to record.
3. Run the relevant tests (`npm test`, and `npm run test:pg` when `drizzle/` or `*.pg.test.ts` changed), `npm run typecheck`, `npm run lint`, `npm run build`, `npm run docs:validate`, `npm run qa:validate`.
4. Read only the documents of the affected areas (`DATABASE_STATUS.md` for migrations, `API_ENDPOINT_REGISTRY.md` for endpoints, `SECURITY_STATUS.md`, `KNOWN_ISSUES.md`, `TECHNICAL_DEBT_REGISTER.md`).
5. Record the review in section 3 and move the baseline in section 1.
A full audit is needed only for cross-cutting changes (authentication, authorisation, encryption, database roles, deployment) or before real data is stored.

## 3. Audits and reviews
| Date | Scope | Commit | Performed by | Findings | Outstanding |
|---|---|---|---|---|---|
| 2026-11-29 | Governance verification sprint (isolation, consumed OTP reuse, network tests) | `f33a044` | engineering | `LAST_AUDIT.md` S1 to S5 | S5 (direct Server Action call by the wrong user) |
| 2026-11-30 | Stage 1 independent security audit | `ee8da71` | independent reviewer | `STAGE1_INDEPENDENT_SECURITY_AUDIT.md` | remediated and re-verified (`STAGE1_INDEPENDENT_REMEDIATION_VERIFICATION.md`) |
| 2026-11-30 | S2-A independent acceptance audit | `46c608a` | independent reviewer | three findings (F-1 to F-3) | corrected in `12f2b8e`; a fresh acceptance audit has **not** been done |
| 2026-11-30 | Development progress audit | `12f2b8e` | engineering (self-assessment) | `PPMS_CURRENT_DEVELOPMENT_STATUS.md` | – |
| 2026-12-07 | Observability and documentation work (self-review; **not independent**) | 05429b6 | engineering | error logging implemented and tested; KI-009 to KI-011 recorded | independent review pending |
| 2026-12-07 | Administrative RBAC and portals (self-review by the implementing engineer; **not independent**): static guards, adversarial service tests with mutation checks, live browser checks for three roles | see `TESTING_QA_STATUS.md` | engineering | two defects found by the live check and fixed with regression tests (internal-role MFA enrolment; internal-role session lifetime) | independent review pending; hosted behaviour unverified |

Changes since the previous review are listed in `CHANGELOG.md` (newest first). Nothing in this file is evidence that a test passed: results are recorded in `TESTING_QA_STATUS.md`.
