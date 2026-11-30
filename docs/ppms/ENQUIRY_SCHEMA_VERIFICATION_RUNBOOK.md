# Owner-operated procedure: verify the enquiry schema in an existing database

Purpose: establish whether a database that was migrated while Stage 1 was in progress (before the security remediation) holds the earlier version of migration 0009, or none. The procedure is **read-only**. It never changes data, never runs a down migration, and never repairs anything. Any discrepancy goes to a separately approved repair plan.

Who runs it: the owner (or a named person they delegate), on the database in question, with a connection string that is theirs to use. This repository's tooling has never connected to any shared, hosted or production database.

## Why this is needed
Before the remediation, `npm run db:migrate` and `db:migrate:local` applied every numbered migration, so any database migrated with the Stage 1 code received 0009. The corrected 0009 uses `CREATE TABLE IF NOT EXISTS`, so a database that already had the earlier version would **not** receive the corrections. The repository cannot prove that no such database exists outside the environments it documents.

## Steps (read-only)
1. **Do not run `db:migrate`, the down file, or `MIGRATE_ENQUIRY=true`.**
2. Check whether the tables exist at all (no change):
   `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('enquiries','appointment_requests','enquiry_activities','data_key_registry');`
   If none exist, 0009 was never applied: nothing to repair; stop here.
3. Inspect what migration history the database holds (this repository's runners keep no migration table, so the evidence is the schema itself, the host provider's activity log and the operator's own command history). Record who ran `db:migrate` against this database and when, if known.
4. Run the corrected, read-only verification against that database:
   `DATABASE_URL=<the database> npm run enquiry:verify-schema`
   (optionally `ENQUIRY_APP_DB_ROLE=<application role>` to check that role's privileges). The command opens a read-only connection and sends only SELECT statements.
5. Read the output. A database with the **earlier** 0009 fails the `column:` checks (`bidx_key_version`, `request_fingerprint`, `key_version`, `redacted_at`; and, for databases that predate S2-A, the `audit_logs` integrity columns, the `appointment_request_confirmations` table and its triggers), `column-no-default:` (the earlier version had `DEFAULT 1`), several `constraint:` and `trigger:` checks, `function:` checks and `owner:` checks. A database with the **corrected** 0009 passes every check. After S2-A hardening (0011) the output also contains `function-search-path:<name>` checks (every S2-A function, every overload, must have the search path `pg_catalog, pg_temp`) and `behaviour:audit-metadata-guard-is-recursive`, a read-only probe of the pure metadata guard with synthetic JSON; a database without 0011 fails them.
6. Compare the migration file's content hash where you have the file the database was built from: `src/lib/enquiry/migration-hashes.json` pins the corrected `0009_enquiry_core.sql`. A different hash means a different version was applied.
7. Record the result (database name, date, command output, who ran it). Do not paste connection strings or credentials anywhere.
8. If anything fails: **stop, do not repair, and report it.** A repair plan (for example rolling back a database that holds no real data, or migrating one that does) needs separate approval. The down file destroys enquiry data and must never be run against a database that might hold real data.

## What the checks do not prove
They prove the schema objects are present and configured as the corrected migration defines. They do not prove who ran what in the past, that no copy of an old database exists elsewhere, or that an owner or superuser did not change something afterwards.
