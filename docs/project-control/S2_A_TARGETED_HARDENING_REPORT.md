# S2-A targeted security hardening report

Branch `fix/ppms-s2-a-targeted-hardening`, created from S2-A commit `dd5a318`. Private `staging` remote only. Synthetic data, disposable databases only. Scope: S2-A only; S2-B was not started. Earlier audit and remediation reports are unchanged.

## Findings

| | Finding | Result | Closed? |
|---|---|---|---|
| A | `actor_identity_source` caller-supplied and preserved | **Confirmed.** The 0010 trigger kept any non-null value, so an application actor could be labelled `database_session` or `system` | Yes, by TC-ENQ-089 on PGlite and PostgreSQL 18.6 (CI result recorded separately) |
| B | Metadata guard not recursive | **Confirmed.** `stripSecrets` and `audit_metadata_is_safe` checked top-level keys only; the 0010 test even asserted that nested keys pass | Yes, by TC-ENQ-090 |
| C | No test of `public`-schema shadowing | **Test gap closed; a real defence-in-depth gap found.** Shadow objects in `public` could not redirect the SECURITY DEFINER history writer (its path was `pg_catalog, public`, and same-signature objects lose to `pg_catalog`), but they did defeat two **invoker** guards (see below) | Yes, by TC-ENQ-091 |

### A. Root cause and fix
`audit_logs_integrity_insert()` only set the label when it was NULL. Migration 0011 derives it (actor present: `application_asserted`; absent: `system`) and **refuses** a different supplied value (no silent rewrite, no value echoed). `database_session` stays in the 0010 CHECK for compatibility but nothing issues it. `actor_db_role` is still stamped from `session_user`. `ppms.actor_user_id` remains application-asserted. Confirmation-history rows already used the constant `application_asserted`.

### B. Root cause and fix
Both layers looked at top-level keys. Database: `audit_metadata_is_safe` now traverses every JSON node with `jsonb_path_query(m, 'strict $.**')` and checks every object key (objects, arrays, arrays of arrays, any depth) against the existing pattern plus the exact keys `code` and `session`; it is a structural traversal, not a text scan. The INSERT trigger also refuses unsafe metadata with a message that carries no row detail (a CHECK failure prints the failing row). Application: new `src/lib/identity/audit-metadata.ts` (`sanitizeMetadata`) removes the **whole top-level entry** that contains a sensitive key at any depth, a string over 500 characters at any depth, a non-JSON value, or nesting deeper than 16. Two key policies: `audit` (the database list) and `security_event` (the original application list), so `security_events` behaviour (for example `mfaRequired`) is unchanged.

### C. Investigation and fix
Inspected every S2-A function (owner, `prosecdef`, `proconfig`, references, schema privileges); results are asserted in TC-ENQ-091. Adversarial test, with an attacker role granted `CREATE` on `public`, planting `pg_trigger_depth()`, `current_setting(text, boolean)`, `jsonb_object_keys`, `jsonb_path_query`, `jsonb_typeof` and an `enquiry_require_user` overload in `public`, on four search paths (public before pg_catalog, hostile schema first, hostile schema after public, both), for the attacker role, the runtime role (cannot create in `public`) and the function owner.

**Before-and-after (0011 rolled back, then re-applied, all inside a rolled-back transaction):** with the 0010 definitions the planted `pg_trigger_depth()` let a direct INSERT into the confirmation history succeed (forged row), and the planted `jsonb_typeof()` let a top-level `password` metadata key be stored. With 0011 every attack is refused on every path, a STAFF actor is still refused, and the legitimate path still works and records the attacker's login role. The history writer itself was not exploitable; the invoker guards were.

Fix (smallest safe change, no role redesign): every S2-A function, and `enquiry_require_user` (called by the writer), now has `SET search_path = pg_catalog, pg_temp` and schema-qualified references, so `public` is never searched. Schema `CREATE` privileges are **not** changed (that is S2-B, risk R-34).

Schema verification now has `function-search-path:<name>` (every overload must have exactly that path; a planted overload fails the check) and `behaviour:audit-metadata-guard-is-recursive` (a read-only probe of the pure guard with synthetic JSON).

## Files changed
- `drizzle/0011_s2a_audit_metadata_identity_hardening.sql` and `.down.sql` (new; functions only).
- `src/lib/identity/audit-metadata.ts` (new), `src/lib/identity/audit.ts` (uses it).
- `src/lib/enquiry/schema-verification.ts` (new checks), `src/lib/enquiry/migration-hashes.json`, `src/lib/identity/db.ts` (manifest entry, owner `enquiry`).
- Tests: `src/lib/identity/audit-metadata.test.ts`, `src/lib/enquiry/audit-hardening.test.ts` (new); updated `audit-history.test.ts`, `audit-history.pg.test.ts`, `schema.test.ts`, `schema.pg.test.ts`, `migration-manifest.test.ts`.
- Docs: this report, `PPMS_REMAINING_RISK_REGISTER.md` (R-34 to R-37), `DATABASE_STATUS.md`, `CHANGELOG.md`, `SECURITY_STATUS.md`, `TESTING_QA_STATUS.md`, `ENQUIRY_SCHEMA_VERIFICATION_RUNBOOK.md`, `docs/qa/test-cases/enquiry.md` (TC-ENQ-089 to 091).
- Migrations 0001 to 0010 untouched.

## Migration
0011 is required because the changes are function definitions that 0010 already created and 0010 may not be edited. It is idempotent (`CREATE OR REPLACE` only), refuses to apply without 0010, and stops (changing nothing) if existing audit rows hold nested sensitive keys. Its down file restores the 0010/0009 definitions and cannot lose evidence. Apply, verify, rollback (with audit and history rows present) and reapply passed on PostgreSQL 18.6 and PGlite. Applied only with `MIGRATE_ENQUIRY=true`. Not run against any shared database.

## Tests and evidence
Disposable local PostgreSQL 18.6, database `ppms_local_s2a`, loopback port.
- Targeted: TC-ENQ-089 (3 PGlite, 1 PostgreSQL), TC-ENQ-090 (7 unit, 2 PGlite, 1 PostgreSQL), TC-ENQ-091 (1 PostgreSQL), TC-ENQ-086 (2 PGlite): pass.
- `npm run test:pg`: 7 files, 37 tests, 0 skipped, 0 failed (audit-history 11, schema 13).
- `npm test` (default bounded): 932 of 932. The first run had one failure, a manifest-count assertion (`length - 2`, now `- 3`); fixed and rerun.
- typecheck pass; lint 0 errors (2 pre-existing warnings in unrelated files); `docs:validate` and `qa:validate` pass; production build pass.
- Mutation checks (temporary edits to 0011, restored byte-identical): trusting the supplied label, top-level-only metadata guard, unqualified insert guard without fixed path, unqualified metadata guard: all four caught.
- Secret scan: `gitleaks` over `dd5a318..HEAD` found nothing (a full-history scan reports 16 older findings in earlier commits, none in this work).
- CI (PostgreSQL 16 service): see the commit status recorded in the final message. Not claimed here.

## Remaining limitations and risks
Owner and superuser can still disable triggers (R-05). Function owner is a superuser in test databases and schema `CREATE` is not revoked by S2-A (R-34, S2-B). Metadata protection is by key name; values and string length are not enforced by the database (R-35). `application_asserted` is not authenticated (R-36). 0011 stops on a database with legacy nested-key audit rows (R-37). PostgreSQL 17 and managed providers untested (R-21). The `search_path` of `enquiry_forbid_truncate` and the other 0009 functions is unchanged.

## Git
Starting commit `dd5a318`. Code commit `150615f`; the report and catalogue commit follows it (final SHA in the message). Remote: private `staging` only. Not merged.
