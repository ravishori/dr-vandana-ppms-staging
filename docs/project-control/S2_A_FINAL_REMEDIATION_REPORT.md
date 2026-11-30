# S2-A final remediation report (findings F-1, F-2, F-3)

Branch `fix/ppms-s2-a-final-remediation`, created from `46c608a`. Private `staging` remote only. Synthetic data, disposable PostgreSQL 18.6 only. S2-B not started; S2-A is **not** declared formally accepted. The independent acceptance audit is unchanged (it was presented in the conversation and is not stored in the repository).

## F-1 — Confirmation-history insert guard (Medium)

- **Original vulnerability:** a role holding INSERT on `appointment_request_confirmations` could insert a forged row from a trigger it created itself, on a temporary table (no schema privilege needed) or a table in a schema it may create in, because the guard only required `pg_trigger_depth() >= 2`.
- **Root cause:** trigger depth says "inside some trigger", not "inside the history writer".
- **Fix (migration 0012):** the guard additionally requires that `current_user` is the owner of `appointment_requests_confirmation_history()`. Inside that SECURITY DEFINER function the executing role is its owner; inside any trigger or function an attacker creates it is the attacker, including an attacker-owned SECURITY DEFINER function. Fixed search path and schema-qualified references are kept. No role is granted INSERT. The down file restores the 0011 guard. Schema verification gained a definition check (`function-definition:appointment_request_confirmations_insert_guard-owner-check`).
- **Regression tests (TC-ENQ-094, real PostgreSQL):** direct insert by the over-privileged role refused; runtime role refused (no privilege); temporary-table trigger, public-schema trigger, two nested triggers and an attacker-owned SECURITY DEFINER function all refused with no forged row persisted; the runtime role still confirms, re-confirms, reschedules and cancels, each producing one history row in the same statement; a refused change leaves no history; before-and-after demonstration (with 0012 rolled back the temporary-table attack forges a row; run in a rolled-back transaction).
- **Mutation check:** removing the owner condition from 0012 made TC-ENQ-094 (and the verification check) fail.
- **Remaining limitations:** the owner and superusers are trusted. If one role is both migration owner and application runtime role it can still write history; separating those roles is S2-B (risk R-38). The verifier can check the guard's definition but not probe it read-only.

## F-2 — Migration 0011 atomicity (Low)

- **Original vulnerability:** applied statement by statement (for example `psql -f`), 0011 replaced its functions and only then hit the safety stop, so "nothing changed" was false.
- **Root cause:** the file was several top-level statements; only clients that send a file as one batch were atomic.
- **Fix:** 0011 is now **one `DO` statement** (inner function texts run with `EXECUTE`), so every client applies it all-or-nothing. The `requires 0010` check runs first, the stricter metadata guard is created second, and the legacy-row check runs immediately after it, before any other function is replaced. No explicit `BEGIN/COMMIT` is used (a failed explicit transaction would leave a pooled connection aborted). 0012 uses the same form and refuses without 0011. The runners send one call per file and are therefore atomic as before. 0011 had never been applied to a persistent database; it was edited in place and re-pinned (risk R-39). Migrations 0001–0010 are untouched.
- **Regression tests (TC-ENQ-093):** a database holding a legacy nested-key audit row: 0011 fails and the md5 of every function definition is unchanged; the file contains exactly one executable statement and no transaction control; 0012 refuses on a database without 0011; apply, rollback (0012 then 0011 down) and reapply with evidence present leave the audit rows byte-identical and restore identical definitions. Also run by hand with `psql -f` on PostgreSQL 18.6: the old 0011 left changed definitions after its stop, the new one left them unchanged; a single `-c` batch is also atomic.
- **Mutation check:** restoring the `46c608a` form of 0011 made TC-ENQ-093 fail.
- **Remaining limitations:** a database built from the earlier 0011 file keeps its (functionally identical) definitions; the migration still stops on a database with legacy nested-key rows and needs an approved review plan (R-37).

## F-3 — `toJSON()` metadata bypass (Low)

- **Original vulnerability:** the filter inspected an object's own properties, so a value whose `toJSON()` returns a sensitive key was kept and then serialised with it. `audit_logs` is protected by the database guard; `security_events` has no database guard.
- **Root cause:** filtering ran on the pre-serialisation object, not on the data that is stored.
- **Fix (`src/lib/identity/audit-metadata.ts`):** each top-level entry is first normalised to plain JSON (`JSON.stringify` then `JSON.parse`, exactly what the driver stores), then filtered with the unchanged rules. An entry that cannot be serialised (cycle, BigInt, throwing getter or `toJSON`, unserialisable result) is dropped; the caught error is never read, so nothing from the value reaches a message or log. Both callers (`appendAuditLog`, `recordSecurityEvent`) use it; there are no others. Sensitive-key lists, the 500-character limit and the depth limit of 16 are unchanged. Stored values are now the normalised form (a `Date` becomes its ISO string; `undefined` and function members disappear), which is what was stored before.
- **Regression tests (TC-ENQ-092):** `toJSON()` returning password, token, OTP, secret, Authorization, recovery, cookie, session and code keys is removed under both policies; nested, in arrays, returning arrays or a long string; unserialisable values dropped with nothing logged; Date normalisation; depth, length and ordinary metadata unchanged; end to end through the real writers into `audit_logs` and `security_events`.
- **Mutation check:** removing the normalisation made the tests fail.
- **Remaining limitations:** `security_events` still has no database guard (application filter only). Key-name policy only; values are not inspected.

## Verification (this branch)

Environment: Windows, Node 24.15, PostgreSQL 18.6 (local disposable, loopback port, database `ppms_local_fin`).
- Focused: `npx tsx --tsconfig tsconfig.json --test src/lib/identity/audit-metadata.test.ts` 12 of 12; `.../audit-hardening.test.ts` 10 of 10; `.../audit-history.pg.test.ts` (with `APPOINTMENT_PG_URL` set) 12 of 12.
- `npm run test:pg`: 7 files, 38 tests, 0 skipped, 0 failed.
- `npm test` (default bounded): 940 of 940, 0 skipped.
- `npm run typecheck`: pass. `npm run lint`: 0 errors, 2 existing warnings in unrelated files. `npm run build`: pass. `npm run docs:validate` and `qa:validate`: pass.
- Schema verification on a PostgreSQL 18.6 database built from 0001–0012: 277 checks, 0 failed; with 0012 rolled back it fails exactly the guard-definition check.
- Secret scan: `gitleaks` over `46c608a..HEAD`: see the final message (run after the commits).
- CI on PostgreSQL 16: see the final message.
- NOT VERIFIED: PostgreSQL 17 and managed providers.

## Recommendation

A — all three findings corrected and independently testable; ready for a fresh acceptance audit. S2-A is not formally accepted. S2-B was not started.
