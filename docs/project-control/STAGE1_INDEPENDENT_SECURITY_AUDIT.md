# Stage 1 independent security audit – Enquiry and Appointment Request database foundation

Audit-only. No source, configuration or migration was changed; nothing was committed or pushed. This report is the single new (uncommitted) file. No secret value appears in it.

## 1. Executive summary
Stage 1 is **sound at its core**: AES-256-GCM is used correctly (fresh random 96-bit IV, 128-bit tag enforced, strict envelope parsing, AAD binding table/column/record/key version), keys are validated strictly, personal columns accept only ciphertext at the database level, and no code outside the new module (and the schema-verification helper) uses it. I found **no critical or high-severity defect** and could not break confidentiality or integrity of the cipher construction.

I did find **9 medium, 5 low and 6 informational findings**. The most important are: a confirmation trigger that re-fires on every later update of a confirmed request and will block routine writes (including Stage 2 retention and outbox work) if the confirmer is later suspended (S1-06); keyring objects that expose raw key bytes to `JSON.stringify` and `util.inspect` (S1-02); an MFA-key-reuse check that is opt-in and blind to base64 keys (S1-03); no central or start-up validation of the key configuration (S1-04); activity ciphertext not bound to its own row (S1-01); a `TRUNCATE` bypass of the append-only guarantee (S1-05); and database security tests that are not in CI (S1-09).

**Recommendation: APPROVED WITH CONDITIONS** (section 15). This is a technical recommendation; approval belongs to the owner.

## 2. Actual Git baseline and working tree
| Item | Observed |
|---|---|
| Repository | `C:/Users/ravin/dr-vandana-ppms` |
| Branch | `feature/enquiry-stage1-db-foundation` (matches) |
| HEAD | `ee8da71` (matches) |
| Parent chain | `8bf508f` is an ancestor; 3 commits on top (`315fbce` code, `b7a7057` docs, `ee8da71` allowlist) |
| Working tree before the audit | clean (0 entries) |
| Working tree after the audit | exactly one untracked file: this report |
| Remote | pushed to `staging` only; in sync |
No discrepancy from the expected state.

## 3. Files inspected
`drizzle/0009_enquiry_core.sql`, `drizzle/0009_enquiry_core.down.sql`; `src/lib/enquiry/{config,crypto,test-support}.ts`, `migration-hashes.json`, `crypto.test.ts`, `schema.test.ts`, `schema.pg.test.ts`; `src/lib/identity/schema-verification.ts` (+ its test), `src/lib/identity/crypto.ts` (public-ID prefix and the MFA key decoder); `scripts/migrate-identity.ts`, `migrate-local.ts`, `verify-production-schema.ts`; `.github/workflows/ci.yml`; `.env.example`; `.gitleaksignore`; `docs/project-control/ENQUIRY_ENCRYPTION_ARCHITECTURE.md`, `PREREQUISITES_COMPLETION_2026-11-30.md`, `DATABASE_STATUS.md`, `ENQUIRY_MODULES_AB_TECHNICAL_DESIGN.md`, `DECISION_REGISTER.md` (DEC-014); `docs/qa/test-cases/enquiry.md` (TC-ENQ-044..057). The 25 files changed between `8bf508f` and `ee8da71` were listed with `git diff --name-status`.

## 4. Methodology
Read the code and SQL line by line; searched the whole tree for importers of the new module and of the new environment variables; ran the existing enquiry, schema and verification tests (78 passed); wrote and ran a throw-away probe **outside the repository** (scratchpad) against PGlite with synthetic data to test each suspected weakness; compared claims in the reports against the code. Real-PostgreSQL tests were **not re-run** (the disposable cluster had been deleted); that is marked NOT VERIFIED where relevant.

Probe results (synthetic data, PGlite): 15 alternative spellings of an authentication tag were accepted (S1-10); `JSON.stringify` and `util.inspect` of a loaded keyring expose key bytes (S1-02); a base64 MFA key with the same bytes as the blind-index key was not detected (S1-03); an activity note ciphertext decrypted under a sibling activity of the same parent (S1-01); `TRUNCATE enquiry_activities` succeeded and emptied the table (S1-05); a confirmed request could not be updated after its confirmer was suspended (S1-06); a confirmed request could be set back to `REQUEST_RECEIVED` keeping its confirmation fields, an open enquiry could carry `closed_at`, a patient user could be an assignee or activity actor, and `key_version` could disagree with the ciphertext (S1-07, S1-11, S1-12); a trailing newline in a ciphertext column was refused. HMAC throughput measured at about 680,000 per second on one core.

## 5. Security findings
Blocking = blocks Stage 2 (migration 0010, outbox, retention groundwork).

| ID | Sev | Type | File and location | Evidence | Risk | Remediation | Blocks Stage 2 |
|---|---|---|---|---|---|---|---|
| S1-01 | MEDIUM | Confirmed defect (design gap) | `src/lib/enquiry/crypto.ts:47-55` (`aad`) | Activity `note_ct` is bound to the parent's public ID, not the activity's own ID; probe decrypted note B under row A | A database writer can swap or replay one activity note for another of the same parent without detection; undermines audit integrity | Give activities their own public/opaque ID and bind it (AAD column set: table, column, parent ID, activity ID, key version); decide this before any activity is written | Before any activity code (Stage 2 retention touches activities): **yes, condition** |
| S1-02 | MEDIUM | Confirmed defect | `src/lib/enquiry/config.ts:115` (returns `Buffer`s in a plain object) | `JSON.stringify(ring)` contains `{"type":"Buffer"...}` key bytes; `util.inspect` prints them | One careless log or error report of the keyring leaks every key | Return an opaque class (private fields, `toJSON`/`inspect` returning a fixed label) or hold keys as `KeyObject`s; add a log-capture test | **yes** (before Stage 2 code handles the ring) |
| S1-03 | MEDIUM | Confirmed defect | `src/lib/enquiry/config.ts:71-72,108-112`, `decodeKey` `46-54` | MFA-reuse check runs only if the caller passes `mfaKey`; nothing does; `decodeKey` ignores standard base64, which the real MFA decoder (`identity/crypto.ts:77-87`) accepts | The claimed MFA separation is not enforced at runtime for the formats operators use | Make the loader read the MFA key itself (or take it as a required argument) and decode with the same rules; fail closed on reuse; add a base64 test | **yes** |
| S1-04 | MEDIUM | Confirmed gap | whole module; no caller exists | `loadEnquiryKeyring` runs only when called; no start-up hook, no shared singleton; `ENQUIRY_STORAGE_ENABLED=true` with bad keys fails only at the first call | Once forms exist, the app could start and accept requests until the first write throws; a typo (`True`) silently disables storage | Add one cached loader invoked at server start (like the MFA mode check), a production-like guard that refuses to boot when enabled and invalid, and a schema-presence check when enabled | **yes** (design before Stage 2 consumes it) |
| S1-05 | MEDIUM | Confirmed defect | `drizzle/0009_enquiry_core.sql:216-226` | Row-level trigger only; `TRUNCATE enquiry_activities` succeeded and removed all rows | The append-only guarantee is bypassable by any role with TRUNCATE | Add a statement-level `BEFORE TRUNCATE` trigger, revoke TRUNCATE from the application role, and give the retention job a separate, audited path | **yes** (retention groundwork) |
| S1-06 | MEDIUM | Confirmed defect | `drizzle/0009_enquiry_core.sql:190-213` | Trigger runs on every INSERT/UPDATE of a CONFIRMED row and re-checks the named confirmer's *current* role and status; probe: archiving a confirmed request failed after the confirmer was suspended | Routine writes (archive, retention timestamps, notification flags, status close) fail permanently once a confirmer leaves; Stage 2 will hit this | Fire the authorization check only when the row becomes CONFIRMED or `confirmed_by_user_id`/`confirmed_at` changes (compare OLD and NEW); keep the CHECKs for the invariant | **yes** |
| S1-07 | MEDIUM | Confirmed gap | `drizzle/0009_enquiry_core.sql:43,101,158` | `assigned_to_user_id` and `actor_user_id` accept any user; probe assigned an enquiry to a patient and recorded a patient as activity actor | Audit and assignment records can name a non-staff account; defence in depth is limited to confirmation | Add a role check trigger (or do it in the service layer and test it); document the choice | No; before real data and Stage 3 |
| S1-08 | MEDIUM | Design limitation | `crypto.ts` blind-index functions; schema has no bidx version column | Single unversioned blind key; Indian mobile space about 4 x 10^9; measured 680k HMAC/s gives about 1.6 core-hours to enumerate all numbers | If the blind key leaks, every stored mobile number is recoverable; rotation needs a full reindex because rows do not record the index key version | Treat the blind key as top-tier custody (separate store and holder from data keys and the DB); add a `bidx_key_version` and dual-index window before real data; use the index only for exact-match duplicate and lookup | No; **before real data** |
| S1-09 | MEDIUM | Confirmed gap | `.github/workflows/ci.yml:54` | CI runs four named PG files; `src/lib/enquiry/schema.pg.test.ts` and `availability-admin.pg.test.ts` are not included; PG files report zero tests silently without `APPOINTMENT_PG_URL` | The real-PostgreSQL proof of 0009 (apply, verify, rollback, triggers) exists only on a developer machine; later stages add more | Add all `*.pg.test.ts` files (glob) to the CI job, fail if zero tests ran | **yes** |
| S1-10 | LOW | Confirmed defect | `crypto.ts:41,91-93` | Tag is 22 base64url chars (132 bits for 128): 15 other spellings decrypted successfully | Ciphertext string is malleable at the encoding level; not a confidentiality or integrity break, but string equality or hashing of envelopes is unreliable | Reject non-canonical encodings (re-encode and compare) | No |
| S1-11 | LOW | Confirmed gap | `drizzle/0009_enquiry_core.sql:41,99` | `key_version` column is not tied to the version inside each `_ct`; probe stored 9 with v1 ciphertext | Rotation tracking can be wrong | Derive it from the envelope in the service and add a trigger, or drop the column and query by envelope prefix | No |
| S1-12 | LOW | Confirmed gap | `0009_enquiry_core.sql:68,138-142` | No transition rules; CONFIRMED can return to REQUEST_RECEIVED keeping confirmation fields; open rows may carry `closed_at` | State and audit inconsistencies reachable by a buggy writer | Add transition and consistency checks or enforce in one service function with tests | No |
| S1-13 | LOW | Risk | `drizzle/0009_enquiry_core.down.sql`; `scripts/migrate-identity.ts`, `migrate-local.ts` | Down file drops tables (data destroyed), guarded only by a comment; `db:migrate` applies every file, so 0009 is created on any target regardless of the flag | Accidental data loss if run by hand against real data; the feature flag does not control schema creation (tables stay empty and unused) | Require an explicit confirmation env in any down runner, keep the "never on real data" rule in the runbook, take a verified backup first | No |
| S1-14 | LOW | Known risk | `scripts/run-unit-tests.mjs`; CI `npm test` | Default parallel runs OOM on this machine (reproduced earlier: 827/835); capped runs pass when memory is free | Non-deterministic gate | Use a capped default in CI; address memory per test database | No |
| S1-15 | INFO | Future | `hashIdempotencyKey` | Global unique hash of a client-chosen key; a later "replay original response" could return another submitter's reference if a key is guessed | Stage 2/3 design point | Bind the key to a request fingerprint and return only the same fingerprint's reference | - |
| S1-16 | INFO | Design limitation | `crypto.ts:107-119`, `identity/normalize.ts` | Email normalised by trim and lowercase only (plus-addressing and Gmail dots are distinct); non-Indian numbers need `+`; equal values give equal indexes across tables | Duplicate detection is deliberately simple; equality is observable by anyone with DB access | Document; no change needed | - |
| S1-17 | INFO | Behaviour | `config.ts:67-69` | Only the exact string `true` enables storage; other values silently disable | Safe direction, possible confusion | Log a start-up warning for near-miss values (without echoing them) | - |
| S1-18 | INFO | Limitation | trigger and AAD design | Privileged roles can disable triggers (`ALTER TABLE ... DISABLE TRIGGER`, `session_replication_role`); CHECKs remain; old valid ciphertext for the same record and column can be replayed (no revision in AAD); trigger check has a read-then-commit race | Inherent to the approach | Least-privilege database roles; revision or `updated_at` in AAD if replay matters | - |
| S1-19 | INFO | Governance | `.gitleaksignore`, `migration-hashes.json` | Two SHA-256 digests allow-listed by commit-bound fingerprint (acceptable); hash test and hash file live in the same repo; a public branch `cursor/appointment-enquiry-validation-382b` exists on `origin` (not part of this work) | Low; the hash test detects accidents, not a deliberate co-edit | Keep review of `drizzle/` changes; owner may wish to check the unrelated public branch | - |
| S1-20 | INFO | Deferred decision | architecture doc | Key custody, rotation, backups and compromise response are deferred | See section 7 | - | See section 14 |

## 6. Encryption implementation assessment (A, B, D)
- **Verified:** `aes-256-gcm`, `authTagLength: 16` on encrypt and decrypt (`crypto.ts`), 12-byte IV from `randomBytes` per call, 32-byte keys enforced by the loader, strict envelope regex (`crypto.ts:41`) plus length checks on iv, tag and body, base64url parts, one generic `decrypt_failed` code for every authentication failure, errors carry fixed codes only (probe and tests found no plaintext or key in messages or stacks). Tampering of tag, IV, ciphertext, truncation, wrong key, wrong record, wrong column, wrong table and wrong version are all rejected (test and probe). No IV reuse is possible beyond the birthday bound for a random 96-bit IV; with the expected data volume this is negligible, but a message-count limit per key (about 2^32) belongs in the rotation policy.
- **AAD:** `ppms-enquiry-v2`, table, column, public ID and key version joined by a NUL byte; column and public ID are validated against fixed patterns that exclude NUL, so the encoding is unambiguous. Weaknesses: activities share the parent's ID (S1-01); `table` is not validated at runtime (TypeScript only; low); no record revision (S1-18).
- **Blind indexes:** HMAC-SHA-256 with a separate key and `mobile`/`email` domain prefixes; normalisation reuses the identity module; no plaintext in the index. Issues S1-08, S1-16. Normalisation cannot create false matches between different valid numbers (E.164 normalisation is injective for valid inputs); it can only fail to merge plus-address variants.

## 7. Key configuration and custody assessment (C, G)
Validation of format, length, duplicates, weakness (fewer than 12 distinct byte values), version range and current-version membership is strict and tested; data/blind reuse is refused. Gaps: S1-02, S1-03, S1-04. **Is configuration validated at start-up?** No: only when `loadEnquiryKeyring` is called, and nothing calls it yet. **Paths without valid configuration:** none exist today because no code writes; once forms exist, a missing central start-up check would allow boot and fail per request (S1-04). Encryption fails closed (no plaintext fallback) if the keyring is disabled.

**Risk of deferring custody:** acceptable now because no real data can be stored, but it must be decided before real data: losing keys makes data permanently unreadable, a leaked blind key exposes mobile numbers (S1-08), and a leaked data key plus a database copy exposes everything.

**Recommended operational design (no vendor or purchase assumed; owner decisions marked [OWNER]):**
1. *Generation:* each key from a cryptographically secure source on an offline or trusted machine; one command per key; never typed into chat, tickets or logs; versioned names.
2. *Storage:* host secret store only (environment secrets marked sensitive); separate entries for data keys and the blind-index key; never in the repository, database, images or logs. [OWNER: which store].
3. *Access:* at most two named holders; the blind-index key held by a different person or store than the data keys where practical; changes require a recorded second approval. [OWNER]
4. *Backup and recovery:* sealed offline copy of every active and still-needed retired key, stored apart from database backups; a restore drill that proves a backup plus the keys decrypts synthetic data. Database backups and keys must never share a location or credential.
5. *Rotation:* add the new version, deploy with it as current, run a batched, resumable re-encryption job (dry run first, audited), verify by count and sampling, then retire; rotation interval [OWNER/LEGAL]; also rotate after any suspected exposure and before about 2^32 encryptions under one key.
6. *Old-key retention:* keep a retired key until no row and no backup that needs it remains, then destroy it (this also makes expired backups unreadable).
7. *Blind-index migration:* add a blind-index key version per row and run old and new indexes in parallel (dual lookup) until reindexing is complete.
8. *Compromise response:* treat as an incident: stop writes, rotate both key types, re-encrypt, reindex, assess notification duties with the legal adviser, preserve evidence. [OWNER/LEGAL]
9. *Separation:* encrypted backups stored apart from keys; restore tests use synthetic data only.

## 8. Database migration assessment (E)
Verified in SQL and tests: every personal or free-text column is `_ct` with a format CHECK (v2 pattern, length cap); blind indexes and idempotency hashes must be 64 hex; public IDs have unique indexes and the `ENQ-`/`REQ-` pattern matching the generator alphabet; guardian rule, previous-detail rule and email-method rule are correct and NULL-safe (a NULL trap in the previous-detail check was fixed in Stage 1); activities require exactly one parent (`num_nonnulls`); activities are append-only at row level; parents with activities cannot be deleted (`ON DELETE RESTRICT`); no existing table or constraint was altered (diff shows only added files for `drizzle/`; migrations 0001-0008 verified by hash). Weaknesses: S1-05, S1-06, S1-07, S1-11, S1-12. Constraints are declared inline on new empty tables, so none is `NOT VALID`.

**Down migration:** `DROP TABLE` without `CASCADE` for the four tables plus both triggers and functions; it is idempotent and touches nothing else (tested on PGlite and real PostgreSQL in Stage 1). It **destroys all enquiry data**; the risk is documented in the file header and architecture doc but not technically guarded (S1-13). I did not run it.

## 9. Authorization and integrity assessment
The confirmation trigger correctly refuses STAFF, patients, unknown users and suspended or disabled users at INSERT and UPDATE (tests and probe), and the CHECK constraints independently enforce "CONFIRMED needs a user and a time" even with the trigger disabled. It authorizes the *named* confirmer, not the *acting* session, so portal authorization and MFA remain mandatory in later stages. It also re-checks on unrelated updates (S1-06). STAFF cannot confirm; a user holding both STAFF and an authorized role can, by design.

## 10. Application integration and feature-flag assessment (F)
- **Not connected:** a search of `src` and `scripts` shows no importer of `src/lib/enquiry/*` outside its own tests, and no reference to `ENQUIRY_*` except `schema-verification.ts` (option plumbing) and `verify-production-schema.ts` (reads the flag). The claim is **verified**.
- **Flag default:** `.env.example` sets `ENQUIRY_STORAGE_ENABLED=false`; the loader treats anything but exact `true` as off. Setting it to true exposes nothing today (no route or action consumes it). Verified.
- **Migration vs activation:** `db:migrate` and `db:migrate:local` apply every file in `drizzle/` and therefore create the empty 0009 tables on any target; the flag does not gate schema creation (S1-13). `verify-production-schema` verifies the enquiry schema only when the flag is true.
- **Existing workflows:** the diff to existing code is limited to the type union of `generatePublicId` and optional parameters in schema verification; no appointment, patient, availability or clinical code path changed. The full suite passed serially (844/844) before this audit; I did not re-run it.

## 11. Test and CI assessment (I)
| Item | Finding |
|---|---|
| Enquiry, schema and verification tests | 78 passed on re-run during this audit (PGlite, synthetic). |
| Real PostgreSQL tests | `schema.pg.test.ts` reports 0 tests without a database URL; **NOT re-run** here (no disposable cluster; not started to avoid consuming resources). Stage 1 reported 17/17 on PostgreSQL 18.6. |
| CI | The PG job runs four named files only (`ci.yml:54`); the new PG file and the S5 file are excluded (S1-09). |
| Parallel execution | Default `npm test` is memory-sensitive (S1-14); CI uses the default. |
| Coverage of claimed properties | Tamper, wrong key, wrong AAD (table, column, record, version), unknown version, config failures, blind-index determinism and normalisation, constraints, confirmation invariants, guardian, idempotency, append-only (update and delete), apply/rollback/reapply are covered. **Not covered by tests:** TRUNCATE, activity-to-activity swap, keyring serialisation, base64 MFA key reuse, non-canonical encodings, update after confirmer suspension, cross-table swap of whole rows, and any start-up path. These are exactly the probe findings. |
| Adversarial scenarios 1-17 | 1-9 and 15-17 have existing tests; 10-14 covered in schema tests; 13 (inactive confirmer) at insert and update; the weaknesses above were found by additional probing. |

## 12. Risk register
| Risk | Likelihood | Impact | Findings | Status |
|---|---|---|---|---|
| Key material logged or serialised | Medium (once code exists) | Severe | S1-02 | Open |
| Operator reuses MFA key or mis-sets flag unnoticed | Medium | High | S1-03, S1-04, S1-17 | Open |
| Retention or outbox writes blocked by confirmer trigger | High (certain after staff change) | Medium | S1-06 | Open |
| Audit trail altered or removed | Low | High | S1-01, S1-05, S1-18 | Open |
| Blind-index key compromise reveals mobile numbers | Low | Severe | S1-08 | Open (owner) |
| DB security properties regress unnoticed | Medium | Medium | S1-09, S1-14 | Open |
| Accidental data loss through down migration | Low | High | S1-13 | Mitigated by documentation only |
| Key loss makes data unrecoverable | Low | Severe | S1-20 | Deferred (owner) |

## 13. Required remediation actions (before Stage 2 unless stated)
1. S1-06 narrow the trigger to confirmation changes (new migration 0010 or a corrective migration; do not edit 0009 once applied anywhere shared).
2. S1-02 opaque keyring with safe `toJSON`/`inspect`; test.
3. S1-03 enforce MFA-key separation inside the loader with the real MFA decoder; test base64 and hex.
4. S1-04 one cached start-up loader with a production-like fail-closed guard and a schema-presence check when enabled.
5. S1-05 statement-level TRUNCATE guard and role privileges; define the retention path (section on retention below).
6. S1-09 run every `*.pg.test.ts` in CI and fail on zero tests.
7. S1-01 give activities their own ID bound in AAD before any activity is written.
8. Before real data: S1-07, S1-08, S1-11, S1-12, S1-13, and the key custody decisions.

**Retention versus append-only (H):** do not invent periods. Workable designs: (a) keep activity metadata (type, statuses, actor, time) permanently as audit and move all personal content into an encrypted `note_ct` that a dedicated retention role may set to NULL through a security-definer function that writes its own audit row (the trigger allows only that single column change by that role); (b) crypto-shredding with a per-record data key whose destruction makes the note unreadable; (c) physical deletion of parent and activities by the retention job only, after the approved period, with a deletion audit row in `audit_logs`. The owner and legal adviser choose the period and approach; Stage 2 groundwork should support (a) or (b) without deleting audit metadata.

## 14. Deferred owner decisions
Key custody holders, secret store, rotation interval, backup location and restore drill cadence, compromise-response and notification duties; retention periods and the chosen deletion approach; whether non-Indian numbers are accepted; whether staff and administrator accounts are also allowed as assignees; privacy policy and legal review before any real data.

## 15. Stage 2 readiness recommendation
**APPROVED WITH CONDITIONS.** Conditions to satisfy before building migration 0010, the outbox, notification processing and retention groundwork: S1-06, S1-02, S1-03, S1-04, S1-05, S1-09 fixed and tested; S1-01 decided before any activity code; the remaining medium and low items scheduled before real data. No condition requires redoing the cipher construction.

**Not verified:** real-PostgreSQL behaviour during this audit (not re-run); CI behaviour (workflow read, not executed); hosted, Neon or production behaviour; behaviour on PostgreSQL 16 (CI target) versus 18.6 (local).
