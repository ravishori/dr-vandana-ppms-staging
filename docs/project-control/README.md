# Project control – how to use this folder

This folder is the project's engineering memory. It records what exists, what was verified, and what is decided, based on
repository evidence – not on chat history or estimates. If a document and the code disagree, the code wins: fix the document.

## Index of living documents
`PPMS_CURRENT_DEVELOPMENT_STATUS.md`, `PROJECT_FEATURE_REGISTER.md`, `ARCHITECTURE_OVERVIEW.md`, `API_ENDPOINT_REGISTRY.md`, `DATABASE_STATUS.md`, `TESTING_QA_STATUS.md`, `SECURITY_STATUS.md`, `KNOWN_ISSUES.md`, `TECHNICAL_DEBT_REGISTER.md`, `CHANGELOG.md`, `AUDIT_HISTORY.md`, `DOCUMENTATION_MAINTENANCE.md`; setup and access: `docs/development/LOCAL_DEVELOPMENT_GUIDE.md`, `docs/security/USER_ROLES_AND_PERMISSIONS.md`.

## Where the code lives
PPMS work is on branch `integration/ppms-phase1` (git worktree `C:\Users\ravin\dr-vandana-ppms`, same repository as
`D:\ravishori\Dr-vandana`, whose own checkout is on a different branch). Private mirror: `ravishori/dr-vandana-ppms-staging`.
The public production repository must never receive PPMS commits.

## Status vocabulary (use exactly these)
`NOT_STARTED` · `IN_PROGRESS` · `IMPLEMENTED` · `TESTED_LOCAL` · `TESTED_STAGING` · `PRODUCTION_READY` · `DEPLOYED` · `BLOCKED` · `DEPRECATED`,
plus `N/A` (layer not applicable) and `NOT_AUDITED` (no evidence either way). Implementation is not verification: `IMPLEMENTED` ≠ tested;
`TESTED_LOCAL` ≠ `TESTED_STAGING`; neither means `PRODUCTION_READY`; `PRODUCTION_READY` ≠ `DEPLOYED`. Every status of `TESTED_LOCAL` or higher needs a
cited evidence reference and a verification date.

## Mandatory protocol for every Claude Code session
**Before development**
1. Read this README, `PROJECT_STATUS.md`, the relevant rows of `PROJECT_FEATURE_REGISTER.md`, `DATABASE_STATUS.md` / `API_STATUS.md` as needed,
   `SECURITY_STATUS.md`, `TESTING_QA_STATUS.md`, `DECISION_REGISTER.md` and `DEVELOPMENT_ROADMAP.md`.
2. Run `git status`, `git branch --show-current`, `git log -3 --oneline`, `git worktree list`, and `npm run docs:audit`.
3. Do a targeted audit (Level 1) of the module you will touch: read its source and tests; never rely on a previous summary.
4. Respect approved decisions. Constraints: zero cost, no production deployment or data, no real patient data, no secrets in files.

**During development** – keep the existing architecture, avoid duplicate implementations, and keep features ↔ files ↔ migrations ↔ tests traceable.

**After development**
1. Run the relevant tests (and tsc/lint/build when code changed); record the real results in `TESTING_QA_STATUS.md` with date, commit, environment, suite, counts, report location.
2. Update the affected feature rows, `DATABASE_STATUS.md`, `API_STATUS.md`, `SECURITY_STATUS.md`, `DEPLOYMENT_STATUS.md`, roadmap, `CHANGELOG.md`, and `PROJECT_STATUS.md`.
3. Run `npm run docs:validate` (must pass) and `npm run docs:report`.
4. Commit code and documentation; record the verification commit in `PROJECT_STATUS.md` ("Recorded commit").
5. Give a short completion report.

## Audit levels (record each in `LAST_AUDIT.md` or a dated section)
- **Level 1 – targeted:** before every task, the module and its dependencies.
- **Level 2 – milestone:** after a major feature: frontend, backend, database, API, security, tests.
- **Level 3 – comprehensive:** before releases, architecture changes and any production deployment: the whole repository and documentation.

## Commands
`npm run docs:audit` prints repository facts · `npm run docs:validate` checks the documents are consistent (exit 1 on error) ·
`npm run docs:report` computes the completion metrics from the register. These tools check *consistency*; they never prove that a feature works.

## Git rules
Inspect status before committing; never rewrite or delete history, branches or worktrees; compare with `git ls-remote staging` before pushing;
push only to the `staging` remote (private). Never commit credentials, patient data or database dumps.
