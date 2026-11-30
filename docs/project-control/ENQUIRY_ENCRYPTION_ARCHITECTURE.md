# Enquiry encryption architecture and key management (stage 1)

Implements design `ENQUIRY_MODULES_AB_TECHNICAL_DESIGN.md` section 4 and decision DEC-014. Scope of stage 1: database tables (migration 0009), the field-encryption utility, blind indexes and key configuration. **Nothing here is wired to any form, action, portal page or notification, and storage is disabled by default.** No real data and no production resource is involved.

## Components
| Component | File | Role |
|---|---|---|
| Key configuration | `src/lib/enquiry/config.ts` | Loads and validates `ENQUIRY_STORAGE_ENABLED`, `ENQUIRY_DATA_KEYS`, `ENQUIRY_DATA_KEY_CURRENT`, `ENQUIRY_BLIND_INDEX_KEY`. Off unless `ENQUIRY_STORAGE_ENABLED` is exactly `true`. When on, anything missing, malformed, weak, duplicated or reused throws an error that carries a fixed code only. |
| Field encryption | `src/lib/enquiry/crypto.ts` | AES-256-GCM, random 96-bit IV per field, 128-bit tag, envelope `v2.<keyVersion>.<iv>.<tag>.<ciphertext>` (base64url). |
| Blind indexes | `src/lib/enquiry/crypto.ts` | HMAC-SHA-256 over the normalised mobile or email, using the separate blind-index key, domain-separated per field (`mobile`, `email`). |
| Idempotency hash | `src/lib/enquiry/crypto.ts` | SHA-256 of the client's random idempotency key with a domain prefix (no secret needed; the key is random). |
| Schema | `drizzle/0009_enquiry_core.sql` | `enquiries`, `appointment_requests`, `enquiry_activities`, `data_key_registry`. Every personal or free-text column ends in `_ct` and must match the v2 envelope format; blind indexes (`_bidx`) must be 64 hex characters. |
| Test helpers | `src/lib/enquiry/test-support.ts` | Synthetic keys generated per run; synthetic rows. Never imported by application code. |

## Authenticated data
The associated data is `ppms-enquiry-v2`, table, column, public ID and key version joined by a NUL byte. A ciphertext therefore cannot be moved to another record, column, table or key version; changing any of them makes decryption fail. All authentication failures (wrong key, tampering, wrong binding) return the same `decrypt_failed` code so the failure mode is not a side channel. The existing MFA format (`v1.`) and `MFA_ENCRYPTION_KEY` are untouched; a test proves the enquiry modules do not import or read them.

## Keys
| Variable | Content | Rules |
|---|---|---|
| `ENQUIRY_DATA_KEYS` | `1:<key>,2:<key>` | 32-byte keys as 64 hex or 43 base64url characters; versions 1-32767 (smallint); no duplicate version or key bytes; weak keys (fewer than 12 distinct byte values) refused. |
| `ENQUIRY_DATA_KEY_CURRENT` | one version | Must exist in the map; used for new writes. Older versions stay readable while configured. |
| `ENQUIRY_BLIND_INDEX_KEY` | 32-byte key | Must differ from every data key and from the MFA key (when the caller supplies it). No key is derived from another. |
| `ENQUIRY_STORAGE_ENABLED` | `true` or anything else | Off by default; `.env.example` lists the names only. |

Keys never live in PostgreSQL, source control, the browser or logs. `data_key_registry` stores bookkeeping only (version, purpose, dates, a short note); it has no column that could hold key material.

## Rotation (design only in stage 1)
Writes use the current version; reads accept every version still configured; a version absent from `ENQUIRY_DATA_KEYS` is treated as retired and refused with `unknown_key_version`. The re-encryption job, dual blind-index window and the custody procedure are later stages and remain **[OWNER]** decisions. `encryptedKeyVersion()` lets that job find rows still on an old version.

## Deviations from the technical design (all intentional, none touch an owner decision)
1. `data_key_registry` is created in 0009 (the design placed it in 0010) because the stage 1 instruction lists it in the core migration.
2. Its primary key is `(purpose, key_version)`, not `key_version` alone, so a data key and a blind-index key can share a version number.
3. Request tables carry `enquiring_for` (not null) because the guardian rule depends on it; the request table has no `nature_of_enquiry` or free `message`.
4. The confirmation authorization is enforced by a database trigger as well as the CHECK: the confirming user must hold SUPER_ADMIN or PSYCHOLOGIST and be ACTIVE. STAFF is refused by the database.
5. `enquiry_activities` is append-only with no exception for the retention job yet; a later stage must introduce a controlled path if the retention schedule requires deleting activities. Parent rows with activities cannot be deleted (`ON DELETE RESTRICT`).
6. Retention columns exist but no retention period or job is set (design: none invented).

## Operational notes
- Applying `db:migrate` or `db:migrate:local` applies every file in `drizzle/`, so 0009 is created with the other migrations. It creates empty tables only. Nothing in the application reads or writes them. Do not run migrations against any shared or production database without the owner's separate approval.
- `verifyPracticeSchema(query, { includeEnquiry: true })` checks the 0009 tables, validated constraints, unique indexes and triggers. The migration scripts turn it on; `verify-production-schema` turns it on only when `ENQUIRY_STORAGE_ENABLED=true`.
- Rolling back 0009 destroys any enquiry data. Use it on local and staging databases with synthetic data only.

## Threat model update (stage 1 scope)
| Threat | Control now in place | Remaining |
|---|---|---|
| Database dump or SQL injection reveals personal data | Personal columns accept only ciphertext (format CHECK); blind indexes are keyed HMACs | Key custody and rotation procedure; encrypted backups (later) |
| Ciphertext moved between records or columns | AAD binds table, column, public ID, key version | - |
| Key reuse across purposes | Separate keys; loader refuses reuse and the MFA key; code audited by test | Operational discipline |
| Weak or missing keys in a production-like build | Loader fails closed when storage is enabled; storage is off by default | Application startup wiring (a later stage) |
| Unauthorized confirmation of a request | CHECK plus trigger at database level | Portal authorization and MFA (later stages) |
| Plaintext in logs or errors | Fixed-code errors; tests assert no plaintext or key in errors | Log capture tests once actions exist |
| Enumeration of reference IDs | Random 8-character IDs, no sequence | Public lookup surface does not exist yet |
