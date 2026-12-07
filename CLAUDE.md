@AGENTS.md

# Project instructions (permanent)

This repository holds the Dr. Vandana website and the PPMS practice portal. These rules apply to every session.

1. **Start from the status documents, not from memory.** Read `docs/project-control/README.md`, `PPMS_CURRENT_DEVELOPMENT_STATUS.md` and the rows of `PROJECT_FEATURE_REGISTER.md` for the area you will touch; read `ARCHITECTURE_OVERVIEW.md`, `API_ENDPOINT_REGISTRY.md`, `DATABASE_STATUS.md`, `KNOWN_ISSUES.md` and `TECHNICAL_DEBT_REGISTER.md` as relevant. Run `git status`, `git log -3 --oneline` and `npm run docs:audit`.
2. **Inspect only the code relevant to the task first**, then widen. If a document and the code disagree, the code is right: fix the document.
3. **Run the relevant tests** (`npm test` or the specific files, `npm run test:pg` against a disposable local database when `drizzle/` or `*.pg.test.ts` changes, `npm run typecheck`, `npm run lint`, `npm run build`). Never claim a test, audit or verification that was not executed; if a gate could not run, say NOT RUN and why. Never hide or ignore a failing test.
4. **Update the affected documents in the same change** (`docs/project-control/DOCUMENTATION_MAINTENANCE.md` lists what to update): feature register row (status only as far as evidence supports), changelog, testing status, database/API/security documents, known issues, technical debt, and the "last reviewed commit" in `AUDIT_HISTORY.md` when a review is done. Update incrementally; do not rewrite everything after a small change.
5. **Record** new technical debt in `TECHNICAL_DEBT_REGISTER.md` and unresolved defects in `KNOWN_ISSUES.md`.
6. **Hard constraints** (owner decisions in `DECISION_REGISTER.md`): no production deployment, no production or shared database access, synthetic data only, no real patient data, no secrets or generated passwords in Git, no paid services, `ENQUIRY_STORAGE_ENABLED` stays false, Module C stays deferred, push only to the private `staging` remote, never publish PPMS to the public `origin` repository, do not merge or delete branches without approval.
7. **Never log or store sensitive data.** Use `src/lib/observability` (`reportException`, `logStructured`); pass allow-listed metadata only; never pass request bodies, credentials, patient or appointment content.
8. **Local setup** is in `docs/development/LOCAL_DEVELOPMENT_GUIDE.md`; roles and test accounts in `docs/security/USER_ROLES_AND_PERMISSIONS.md`.
