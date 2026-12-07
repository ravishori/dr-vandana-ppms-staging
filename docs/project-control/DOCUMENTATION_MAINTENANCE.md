# Documentation maintenance rules

This folder is the project's engineering memory (see `README.md` for the status vocabulary and the session protocol). These rules say what must be updated when code changes, so documents stay trustworthy without re-auditing everything.

## 1. Where each requested "living document" lives
The project already had a validated documentation system in `docs/project-control`; it was extended instead of duplicated under `docs/project/` (owner choice, 2026-12-07).

| Purpose | File |
|---|---|
| Overall status and blockers | `PROJECT_STATUS.md` (dashboard, partly historical) and `PPMS_CURRENT_DEVELOPMENT_STATUS.md` (current, evidence-based) |
| Feature completion matrix | `PROJECT_FEATURE_REGISTER.md` (one row per feature, every layer, evidence, verification date); `npm run docs:report` computes percentages |
| Architecture | `ARCHITECTURE_OVERVIEW.md` |
| Database | `DATABASE_STATUS.md` (checked against `drizzle/` by `npm run docs:validate`) |
| API endpoints | `API_ENDPOINT_REGISTRY.md` (older summary: `API_STATUS.md`) |
| Testing | `TESTING_QA_STATUS.md` (runs with commit, counts and results) and `docs/qa/test-cases/*.md` (case catalogue, checked by `npm run qa:validate`) |
| Security | `SECURITY_STATUS.md`, `PPMS_REMAINING_RISK_REGISTER.md`, `docs/security/USER_ROLES_AND_PERMISSIONS.md` |
| Known issues | `KNOWN_ISSUES.md` |
| Technical debt | `TECHNICAL_DEBT_REGISTER.md` |
| Change history | `CHANGELOG.md` |
| Audits and review baseline | `AUDIT_HISTORY.md` (and `LAST_AUDIT.md`, historical) |
| Decisions | `DECISION_REGISTER.md` |
| Local setup | `docs/development/LOCAL_DEVELOPMENT_GUIDE.md` |

## 2. Required updates after a code change
| You changed | Update |
|---|---|
| a feature (behaviour, files, tests) | its row in `PROJECT_FEATURE_REGISTER.md` (statuses, evidence, remaining, date) |
| a migration | `DATABASE_STATUS.md` (inventory row, tables, constraints), the migration manifest and hash tests if applicable |
| a route handler or Server Action | `API_ENDPOINT_REGISTRY.md` |
| authentication, roles or permissions | `docs/security/USER_ROLES_AND_PERMISSIONS.md`, `SECURITY_STATUS.md` |
| tests | `TESTING_QA_STATUS.md` (command, commit, counts, skips) and the QA catalogue |
| anything user-visible or operational | `CHANGELOG.md` |
| a shortcut or unfinished foundation | `TECHNICAL_DEBT_REGISTER.md` |
| a defect or caveat | `KNOWN_ISSUES.md` |
| environment variables | `.env.example` and the local development guide |
| a review or audit | `AUDIT_HISTORY.md` (baseline commit and table) |

## 3. Evidence rules
- Never mark a feature `TESTED_LOCAL` or higher without a cited test file or run and a date; never mark `VERIFIED`/`PRODUCTION_READY` without hosted evidence. Implementation is not verification; verification is not deployment.
- Record only what was executed. A command that was not run is "documented", not "verified". If a gate could not run, write NOT RUN and why.
- Do not copy a previous report's claims forward: re-read the code or re-run the check.
- No secret, real credential, key, patient data or real address in any document or test fixture.

## 4. Process
- Make incremental updates to the affected documents only; do not rewrite all documents after a small change.
- Run `npm run docs:validate` and `npm run qa:validate` before committing (CI runs both).
- Versioning: Git history is the version history. Each document names its evidence date. Ownership: the project owner approves decisions and accepted risks; the engineer updating a feature owns the matching documents.
- Review baseline: after a review, update the "last reviewed commit" in `AUDIT_HISTORY.md`.
