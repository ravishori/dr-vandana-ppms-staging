# Enquiry encryption architecture and key management (Stage 1, as remediated)

Implements design `ENQUIRY_MODULES_AB_TECHNICAL_DESIGN.md` section 4 and decision DEC-014, as corrected after `STAGE1_INDEPENDENT_SECURITY_AUDIT.md`. Details of every fix and its test evidence are in `STAGE1_SECURITY_REMEDIATION_REPORT.md`. Scope: database tables (migration 0009), the field-encryption utility, blind indexes, key configuration and the runtime gate. **Nothing here is wired to any form, action, portal page or notification, and storage is disabled by default.** No real data and no production resource is involved.

Baselines: Stage 1 was implemented from `8bf508f` (HEAD `ee8da71` when audited); the remediation branch starts from `ee8da71`. (The design documents cite older baselines `47b4c5a` and `447dc0e`; those are historical.)

## Components
| Component | File | Role |
|---|---|---|
| Key configuration | `src/lib/enquiry/config.ts` | Loads and validates the `ENQUIRY_*` variables; returns an opaque `EnquiryKeyring` (private fields, `KeyObject`s; `toJSON`/`inspect` give a fixed label). |
| Runtime gate | `src/lib/enquiry/runtime.ts` | `validateEnquiryConfigAtStartup()` (called from `validateServerConfigAtStartup`, i.e. instrumentation) and `openEnquiryStorage()` (cached configuration plus a one-time schema check). |
| Field encryption | `src/lib/enquiry/crypto.ts` | AES-256-GCM, random 96-bit IV, 128-bit tag, envelope `v2.<keyVersion>.<iv>.<tag>.<ciphertext>` (canonical base64url only). |
| Blind indexes and fingerprints | `src/lib/enquiry/crypto.ts` | HMAC-SHA-256 under versioned blind-index keys, domain-separated (`mobile`, `email`, request fingerprint). |
| Schema verification | `src/lib/enquiry/schema-verification.ts` | Tables, validated constraints, indexes, trigger definitions and enabled state, functions, privileges. |
| Schema | `drizzle/0009_enquiry_core.sql` | Four tables with ciphertext-format and consistency CHECKs and guard triggers. |
| Test helpers | `src/lib/enquiry/test-support.ts` | Synthetic keys per run; synthetic rows. Never imported by application code. |

## Authenticated data (S1-01)
AAD is `ppms-enquiry-v2`, table, column, the record's public ID, the row's own UUID and the key version, joined by a NUL byte. The UUID is required for `enquiry_activities` (each activity's own `id`; the public ID is the parent's) and forbidden for the other tables, so a note cannot be moved to another activity of the same parent, to another parent, or to a record field. Table names are validated at runtime. Every authentication failure returns the same `decrypt_failed` code. Envelope parts must be canonical base64url (S1-10): a different spelling of the same bytes is rejected. The application must generate the activity UUID before encrypting the note and insert the row with that same UUID.

## Keys (S1-02, S1-03, S1-08, S1-17)
| Variable | Content | Rules |
|---|---|---|
| `ENQUIRY_STORAGE_ENABLED` | `true` or `false` (unset = false) | Any other value is a configuration error that stops startup; it never silently disables. |
| `ENQUIRY_DATA_KEYS` | `1:<key>,2:<key>` | 32-byte keys as 64 hex characters or canonical standard/URL-safe base64; versions 1-32767; no duplicate version or key bytes; weak keys refused. |
| `ENQUIRY_DATA_KEY_CURRENT` | one version | Must exist in the map; used for new writes. |
| `ENQUIRY_BLIND_INDEX_KEY` | one 32-byte key | Shorthand for blind-index version 1 when no rotation is under way. |
| `ENQUIRY_BLIND_INDEX_KEYS` + `ENQUIRY_BLIND_INDEX_KEY_CURRENT` | `1:<key>,2:<key>` and a version | The rotation form. Setting both forms is an error. Rows store `bidx_key_version`; lookups use every configured version (`mobileBlindIndexes`, `emailBlindIndexes`). |
| `MFA_ENCRYPTION_KEY` | existing | Read by the enquiry loader from the same environment and decoded with the MFA cipher's own rules; any enquiry key equal to it stops loading (`key_reuse`). The MFA format and key are untouched. |

Keys never live in PostgreSQL, source control, the browser or logs. `data_key_registry` stores bookkeeping only (version, purpose, dates, a short note); its primary key is (purpose, key_version) and it is created in 0009 (the design placed it in 0010).

## Startup and runtime gate (S1-04)
The configuration is validated once at server start (a failure is cached and re-thrown, never retried into success; a success is cached). With storage enabled, any problem stops startup in every environment. `openEnquiryStorage()` is the only intended way for later code to obtain the keyring: it refuses when storage is disabled, when the configuration is invalid, or when `verifyEnquirySchema` reports any failed check (missing table, unvalidated constraint, missing or disabled trigger, wrong trigger definition, privileges). The schema check is cached per process, so damage after startup is detected on restart or by the operator's `verify-production-schema` run, not on every call.

## Database protections (migration 0009)
- Personal columns accept only the v2 ciphertext format, and its key version must equal the row's `key_version` (S1-11).
- Confirmation: CHECKs require a named user and time; the trigger requires an active SUPER_ADMIN or PSYCHOLOGIST when a request becomes CONFIRMED or the confirmer or time changes, and not on unrelated updates (S1-06). The check locks the user rows `FOR SHARE` (S1-18 race).
- Assignees and activity actors must be active STAFF, SUPER_ADMIN or PSYCHOLOGIST (S1-07).
- Identifiers are immutable; status changes follow `enquiry_transition_allowed`; timestamps never go backwards (S1-12). **The transition rules are a proposal the owner must confirm** (enquiries: CLOSED is terminal; requests: a confirmed request can only be rescheduled, cancelled or closed; CANCELLED and CLOSED are terminal).
- Activities are append-only; TRUNCATE of the three record tables is refused by statement-level triggers and withheld from PUBLIC (S1-05). **Redaction authority is a database privilege, not a claimed identity** (conditional remediation): the only permitted change is `enquiry_activity_redact_note(activity, requested_by)`, a SECURITY DEFINER function with a fixed search path that **no role can execute unless the owner grants EXECUTE** (the migration grants it to nobody). The append-only trigger accepts the redaction shape only when the statement runs as the table owner (`current_user`, i.e. inside that function) while the login session (`session_user`) is a different role; the session variable that carries the requested administrator is no longer sufficient on its own, so a role that has UPDATE and sets it is refused. The requested administrator must still be an active SUPER_ADMIN, but that user id is **asserted by the caller**: PostgreSQL cannot authenticate an end user behind a shared application login. The audit row therefore records the authenticated database role (`session_user`) and `identity_source: application_asserted`. Per-person attestation would need per-person login roles (owner decision). The owner or a superuser can still bypass the triggers; compromised or over-privileged roles are detected by verification but not prevented (see the trust boundary below). No retention period or schedule exists; physical deletion of records is not provided.
- Guard functions (`enquiry_record_guard`, `appointment_requests_confirmation_guard`, `enquiry_activities_actor_guard`) are SECURITY DEFINER with a fixed search path, so the application role needs no privilege on the identity tables; `enquiry_require_user` is not executable by PUBLIC.
- Idempotency: unique `idempotency_hash`, plus a stored request fingerprint; `evaluateIdempotentReplay` returns NEW, REPLAY (same content) or CONFLICT (same key, different content, or unknown fingerprint key) so a replay never reveals another submitter's reference (S1-15).

## Blind-index version integrity (S1-08, conditional remediation)
`bidx_key_version` has **no default** and is NOT NULL, so a writer must supply it. `buildRecordBlindIndexes()` generates the mobile index, the email index and the request fingerprint in one call under the same current key and returns the version of that key; use its result for the whole row. A trigger refuses a version change that is not accompanied by re-generated indexes (a relabel alone would make lookups under the new key miss the row). `blindIndexLookup()` builds a duplicate lookup across every configured version, `blindIndexVersionStatus()`/`assertBlindIndexVersionKnown()` classify rows as CURRENT, OLD_CONFIGURED or UNKNOWN (indexed under a retired key: they cannot be matched and the check fails safely). **The re-index job does not exist**: until it is built, rotation is not operationally complete and an old key must stay configured while rows still use it. No rotation interval is set.

## Appointment-request status transitions (S1-12)
`RESCHEDULED -> AVAILABILITY_DISCUSSION` is **blocked** (it needs the confirmation fields cleared, which would erase who confirmed). The remaining rules are still a proposal awaiting the owner; the matrix and the decision requested are in `STAGE1_CONDITIONAL_REMEDIATION_REPORT.md`.

## Administrative trust boundary and compensating checks (S1-13, S1-18)
Triggers and privileges protect against the application role and any other ordinary role. They do **not** protect against the table owner or a superuser, who can disable triggers, change privileges, replace functions or set session authorization. Compensating controls: (1) the application connects with a least-privilege role that is not the owner or a member of the owner role (`verifyEnquiryApplicationRole`, run with `ENQUIRY_APP_DB_ROLE=<role> npm run enquiry:verify-schema`); (2) `verifyEnquirySchema` detects disabled or weakened triggers, wrong function properties, PUBLIC privileges and a function owner that differs from the table owner; (3) the owner role is used only by the migration runner and by named, audited maintenance. Recommended application grants: `enquiry_activities` SELECT and INSERT only; `enquiries`, `appointment_requests`, `data_key_registry` SELECT, INSERT, UPDATE; nothing else, no TRUNCATE, TRIGGER or REFERENCES, no EXECUTE on the redaction function. A separate retention login role holds EXECUTE on the redaction function and no table privilege. Who holds which role is an owner decision.

## Migration ownership and runner scope (S1-13)
`MIGRATION_MANIFEST` in `src/lib/identity/db.ts` lists every numbered migration with its owner (`identity`, `appointments`, `enquiry`); a test fails if disk and manifest differ. The migration scripts apply identity and appointments only; the enquiry migration is applied only when `MIGRATE_ENQUIRY=true` is set explicitly, and then `verifyEnquirySchema` must pass. Test worlds apply everything. The staging and local target guards are unchanged. No script executes a down file; rollback is a deliberate manual step on local or staging databases with synthetic data.

## CI coverage
`npm run test:pg` discovers every `*.pg.test.ts` file, runs each serially with an explicit TAP reporter and fails when the database URL is missing, no file is found, the summary cannot be read (an exit code of 0 alone is not accepted), or any file reports zero tests, a skip, a cancellation or a failure. CI runs it against a postgres:16 service container, checks out full Git history (`fetch-depth: 0`) so `qa:validate` can verify recorded commit SHAs, and runs the unit tests with `TEST_CONCURRENCY=4`. Unit-test concurrency: `npm test` now defaults to a bound derived from free memory and CPUs (at most 4); `npm run test:serial`, `TEST_CONCURRENCY=N` and `npm run test:unlimited` (Node's own default, the former behaviour) remain. See `STAGE1_CONDITIONAL_REMEDIATION_REPORT.md` for the GitHub Actions result.

## Outstanding items and owner decisions
- BLOCKED - OWNER DECISION REQUIRED: key custody (holders, store, backup location, restore drill), rotation interval, compromise response, who may run redaction, the retention schedule and the deletion approach (redaction versus physical deletion), confirmation of the status-transition rules, and whether non-Indian mobile numbers are accepted.
- Not built yet (later stages): the re-encryption and re-index jobs, the notification outbox, retention jobs, and any form, action or portal page.
- Residual risks: a role that owns the tables or is a superuser can still disable triggers or change privileges or impersonate a retention caller (the verification detects it but cannot prevent it; the application must not connect as the owner); the blind-index key, if leaked, allows offline enumeration of mobile numbers (about 4 x 10^9 candidates); the request fingerprint reuses the blind-index key under a distinct label rather than a separate key; the runtime schema check is cached per process.

## Threat model update
| Threat | Control | Remaining |
|---|---|---|
| Database dump or SQL injection reveals personal data | Ciphertext-only columns, keyed blind indexes | Key custody and encrypted backups (owner) |
| Ciphertext moved between records, columns, tables or activities | AAD binds table, column, public ID, activity UUID, key version | Replay of an older valid ciphertext of the same record and column (no revision in AAD) |
| Key material logged or serialised | Opaque keyring, fixed-code errors, serialisation tests | Heap dumps and debuggers |
| Key reuse or MFA key reuse | Loader refuses reuse, including the MFA key | Other secrets (for example the session secret) are not compared |
| Start with invalid configuration or without schema | Fail-closed startup gate and schema gate | No feature code calls the gate yet |
| Unauthorized confirmation | CHECK plus trigger, row locking | Portal authorization and MFA (later stages) |
| Audit trail tampering | Append-only, TRUNCATE guard, audited redaction, privilege verification | Privileged roles (see residual risks) |

## S2-A: audit integrity and confirmation history (migration 0010, decisions DEC-015 and DEC-023)
Implemented in `drizzle/0010_audit_integrity_confirmation_history.sql`; details, tests and limits are in `S2_A_IMPLEMENTATION_REPORT.md`. In short: `audit_logs` is append-only (UPDATE, DELETE and TRUNCATE refused by triggers, withheld from PUBLIC) and every row is stamped by the database with the authenticated login role (`session_user`) and an identity-source label; confirmations, re-confirmations, reschedules and cancellations of an appointment request are recorded in an append-only history written only by a SECURITY DEFINER trigger in the same transaction as the status change; confirmation evidence cannot be removed or altered outside a confirmation. The application user named for a reschedule or cancellation is **application-asserted** (`ppms.actor_user_id`), validated and labelled as such; the table owner and superusers remain an administrative trust boundary. Runtime roles need SELECT and INSERT on `audit_logs` and SELECT on the history table only (checked by `verifyEnquiryApplicationRole`).
