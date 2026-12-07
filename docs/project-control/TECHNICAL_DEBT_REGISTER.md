# Technical debt register

Debt is a conscious shortcut or an unfinished foundation. Each item names its impact, a priority (P1 soon, P2 planned, P3 when convenient) and the recommended remediation. Evidence date 2026-12-07. Add an item when work leaves one behind (see `DOCUMENTATION_MAINTENANCE.md`).

| ID | Debt | Impact | Priority | Recommended remediation |
|---|---|---|---|---|
| TD-001 | One database role for everything (migration owner = application role in local setups) | audit and history protections rely on role separation; a superuser or owner can disable triggers (R-05, R-38) | P1 | S2-B least-privilege roles and verification |
| TD-002 | Notification worker has no production host or scheduler | queued messages and reminders do not send on their own (KI-003) | P1 | owner decision on hosting, then a scheduled job running `runNotificationCycle` |
| TD-003 | Practice permissions mostly unchecked (KI-005) | granting other roles later would not narrow access automatically | P2 | check the matching permission in each service when roles are introduced |
| TD-004 | Practice reason rule (mandatory reasons) lives in the portal layer, not the lifecycle service | other callers could cancel without a reason | P3 | move into the service when the patient and staff paths are reviewed |
| TD-005 | `security_events` metadata not guarded in the database | only the application filter protects it | P3 | add a trigger or CHECK like `audit_logs` |
| TD-006 | Migration 0011 was rewritten in place before any persistent database applied it (R-39) | hash pin differs from the first push | P3 | none needed unless a persistent database exists |
| TD-007 | Large test suite with bounded concurrency; some real-PostgreSQL tests only in CI plus local 18.x | slow feedback; PostgreSQL 17 and managed providers untested | P2 | split suites, add PostgreSQL 17 to CI, test Neon on request |
| TD-008 | Documentation consistency is validated by a script, but some status pages (for example `PROJECT_STATUS.md`) are partly stale | readers may trust old figures | P2 | regenerate from `PPMS_CURRENT_DEVELOPMENT_STATUS.md` and the register at each milestone |
| TD-009 | Two documentation locations in the repository root `docs/` (`ppms`, `project-control`) plus new `development` and `security` | scattered entry points | P3 | `docs/project-control/README.md` is the index; keep it current |
| TD-010 | Logging uses `process.getBuiltinModule` to avoid bundling Node built-ins into client chunks | needs Node 22.3+; unusual pattern | P3 | revisit when the framework supports a server-only marker for this case |
| TD-011 | No automated accessibility (axe) checks in CI | portal accessibility only manually reviewed | P2 | QA-Foundation Q5 |
| TD-012 | Frontend runtime errors report a fixed message and the page path only | harder to diagnose browser problems | P3 | optionally add component name and release id (allow-listed) |
| TD-013 | Administrative roles rely on the application database role like everything else; ADMIN cannot be limited at database level | a coding mistake in the application would not be stopped by the database | P1 | S2-B least-privilege roles |
| TD-014 | Internal portals reuse the practice UI primitives but have no shared design-system table or form components; pages use inline Tailwind classes | duplication, harder accessibility review | P3 | extract a small table and form kit when a fourth portal page set is added |
| TD-015 | Six practice permissions and `MANAGE_USERS` are defined but unchecked (KI-005) | granting them later would not narrow access automatically | P2 | check each in its service, as the internal services now do |
| TD-016 | The audit log has an internal viewer only for SUPER_ADMIN, with simple paging and no filters or export | slow investigation of large logs | P3 | add filters (actor, action, date) when volumes justify it |
