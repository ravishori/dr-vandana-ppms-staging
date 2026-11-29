# Database status

Engine and versions: PostgreSQL via Drizzle ORM + postgres-js (`prepare:false`, `max:1`). Production target (Neon) is PostgreSQL 16; **only PostgreSQL 18.6 and PGlite (in-process) have actually been used.**
Source of truth for structure: `drizzle/*.sql` (+ `*.down.sql` for every migration) and `src/lib/identity/schema.ts`, `src/lib/appointments/schema.ts`.

## 1. Migration files vs execution (kept separate on purpose)
| Migration file | Tables created | Down file | Executed against |
|---|---|---|---|
| `0001_identity_foundation.sql` | 16 | yes | PGlite (every test run); local PostgreSQL 18.6 (2026-11-21 and 2026-11-29, disposable) |
| `0002_mfa_replay_guard.sql` | 0 (alters) | yes | same as above |
| `0003_appointment_engine.sql` | 8 (needs `btree_gist`) | yes | same as above; CI runs the concurrency tests on postgres:16 (CI results not re-read this session) |
| `0004_booking_idempotency.sql` | 1 | yes | same as above |
| `0005_notification_dispatch.sql` | 2 | yes | same as above |
| `0006_otp_delivery_metadata.sql` | 0 (alters) | yes | same as above |
| `0007_must_change_password.sql` | 0 (alters) | yes | same as above |
| `0008_availability_constraints.sql` | 0 (5 CHECK constraints + 1 partial unique index; M14 S1) | yes | PGlite (every test run, plus up/down/up and legacy-data tests); disposable local PostgreSQL 18.6 `ppms_local_m14s1` on 2026-11-30 at `ddb912b`: `migrate-local` SCHEMA PASS, constraints all validated, down removed all objects with the data row intact, up run twice (idempotent), destructive `schema.pg.test.ts` passed on that database. **Never executed on Neon, hosted staging or production.** |

**Never executed against:** Neon, any hosted staging database, or any production database. Down migrations were not executed in this session.
Local disposable databases (`ppms_local_accept01`, `ppms_local_zerocost`, `ppms_local_final`, `ppms_local_gov`, `ppms_local_m14s1`) were migrated with `SCHEMA PASS` and deleted afterwards.
What the live website's `DATABASE_URL` points to, and whether it holds any tables, is NOT_AUDITED (the Vercel variables exist; values were not read).

## 2. Tables (27, unchanged by 0008; generated from the CREATE TABLE statements in the migration files)
Columns are as created; later `ALTER TABLE` additions (0002, 0005, 0006, 0007) are not repeated here. NN = NOT NULL. Table-level constraints are counted, not listed.
Sensitive-data classes: **Identity/PII** `users`, `patient_profiles`, `psychologist_profiles`; **Secrets (hashed or encrypted)** `users.password_hash`, `sessions.token_hash`,
`email_verifications`, `phone_verifications`, `password_reset_tokens`, `mfa_credentials`, `mfa_recovery_codes`; **Audit/security** `audit_logs`, `security_events`, `otp_attempts`;
**Operational appointment data** the appointment tables. **Clinical data: none exists** (no clinical tables; clinical permissions are denied for every role).

| Table | Migration | Columns | Columns (type, PK, FK, NOT NULL) |
|---|---|---|---|
| `users` | 0001 | 14 | id uuid PK; public_id text NN; email text NN; email_normalized text NN; password_hash text NN; mobile_number text; mobile_normalized text; mobile_verified_at timestamptz; email_verified_at timestamptz; status text NN; created_at timestamptz NN; updated_at timestamptz NN; last_login_at timestamptz; status in (+1 table constraints) |
| `roles` | 0001 | 4 | id uuid PK; name text NN; description text NN; created_at timestamptz NN |
| `permissions` | 0001 | 5 | id uuid PK; name text NN; description text NN; is_clinical boolean NN; created_at timestamptz NN |
| `user_roles` | 0001 | 4 | user_id uuid FK→users NN; role_id uuid FK→roles NN; assigned_at timestamptz NN; assigned_by uuid FK→users (+1 table constraints) |
| `role_permissions` | 0001 | 2 | role_id uuid FK→roles NN; permission_id uuid FK→permissions NN (+1 table constraints) |
| `patient_profiles` | 0001 | 8 | id uuid PK; user_id uuid FK→users NN; display_name text NN; date_of_birth date; gender text; emergency_contact text; created_at timestamptz NN; updated_at timestamptz NN |
| `psychologist_profiles` | 0001 | 5 | id uuid PK; user_id uuid FK→users NN; display_name text NN; created_at timestamptz NN; updated_at timestamptz NN |
| `email_verifications` | 0001 | 6 | id uuid PK; user_id uuid FK→users NN; token_hash text NN; expires_at timestamptz NN; used_at timestamptz; created_at timestamptz NN |
| `phone_verifications` | 0001 | 8 | id uuid PK; user_id uuid FK→users NN; otp_hash text NN; expires_at timestamptz NN; attempt_count integer NN; max_attempts integer NN; verified_at timestamptz; created_at timestamptz NN |
| `otp_attempts` | 0001 | 6 | id uuid PK; user_id uuid FK→users; purpose text NN; ip_hash text; result text NN; created_at timestamptz NN |
| `sessions` | 0001 | 11 | id uuid PK; user_id uuid FK→users NN; token_hash text NN; created_at timestamptz NN; expires_at timestamptz NN; last_activity_at timestamptz NN; revoked_at timestamptz; ip_hash text; user_agent_hash text; mfa_completed_at timestamptz; absolute_expires_at timestamptz NN |
| `password_reset_tokens` | 0001 | 6 | id uuid PK; user_id uuid FK→users NN; token_hash text NN; expires_at timestamptz NN; used_at timestamptz; created_at timestamptz NN |
| `mfa_credentials` | 0001 | 7 | id uuid PK; user_id uuid FK→users NN; secret_ciphertext text NN; enrolled_at timestamptz; created_at timestamptz NN; failed_attempts integer NN; locked_until timestamptz |
| `mfa_recovery_codes` | 0001 | 5 | id uuid PK; user_id uuid FK→users NN; code_hash text NN; used_at timestamptz; created_at timestamptz NN |
| `audit_logs` | 0001 | 8 | id uuid PK; actor_user_id uuid FK→users; action text NN; target_type text; target_id text; result text NN; metadata jsonb; created_at timestamptz NN |
| `security_events` | 0001 | 6 | id uuid PK; user_id uuid FK→users; event_type text NN; ip_hash text; metadata jsonb; created_at timestamptz NN |
| `appointment_types` | 0003 | 11 | id uuid PK; public_id text NN; psychologist_user_id uuid FK→users NN; name text NN; description text NN; duration_minutes integer NN; buffer_before_minutes integer NN; buffer_after_minutes integer NN; active boolean NN; created_at timestamptz NN; updated_at timestamptz NN (+3 table constraints) |
| `practice_appointment_settings` | 0003 | 10 | psychologist_user_id uuid PK FK→users; timezone text NN; slot_granularity_minutes integer; minimum_notice_minutes integer; maximum_advance_days integer; cancellation_minimum_notice_minutes integer; created_at timestamptz NN; updated_at timestamptz NN; cancellation_minimum_notice_minutes is; OR cancellation (+10 table constraints) |
| `practice_hours` | 0003 | 8 | id uuid PK; psychologist_user_id uuid FK→users NN; day_of_week smallint NN; opens_local time NN; closes_local time NN; active boolean NN; created_at timestamptz NN; updated_at timestamptz NN (+2 table constraints) |
| `practice_hour_breaks` | 0003 | 4 | id uuid PK; practice_hour_id uuid FK→practice_hours NN; starts_local time NN; ends_local time NN (+1 table constraints) |
| `availability_exceptions` | 0003 | 11 | id uuid PK; psychologist_user_id uuid FK→users NN; kind text NN; local_date date; starts_at timestamptz; ends_at timestamptz; opens_local time; closes_local time; note text; created_at timestamptz NN; kind in (+1 table constraints) |
| `appointments` | 0003 | 21 | id uuid PK; public_id text NN; patient_user_id uuid FK→users NN; psychologist_user_id uuid FK→users NN; appointment_type_id uuid FK→appointment_types NN; status text NN; starts_at timestamptz NN; ends_at timestamptz NN; occupied_starts_at timestamptz NN; occupied_ends_at timestamptz NN; requested_starts_at timestamptz NN; requested_ends_at timestamptz NN; timezone text NN; version integer NN; proposed_starts_at timestamptz; proposed_ends_at timestamptz; cancel_reason_code text; cancel_note text; created_at timestamptz NN; updated_at timestamptz NN; status in (+5 table constraints) |
| `appointment_history` | 0003 | 10 | id uuid PK; appointment_id uuid FK→appointments NN; event_type text NN; from_status text; to_status text; actor_user_id uuid FK→users; actor_role text; metadata jsonb; created_at timestamptz NN; event_type in (+1 table constraints) |
| `appointment_notification_outbox` | 0003 | 10 | id uuid PK; event_id uuid NN; event_key text NN; appointment_id uuid FK→appointments; payload_non_sensitive jsonb NN; status text NN; attempt_count integer NN; next_attempt_at timestamptz; created_at timestamptz NN; status in (+1 table constraints) |
| `booking_idempotency` | 0004 | 12 | id uuid PK; user_id uuid FK→users NN; operation text NN; key_hash text NN; request_fingerprint text NN; status text NN; response_public_id text; response_payload jsonb; created_at timestamptz NN; expires_at timestamptz NN; operation in; status in (+2 table constraints) |
| `appointment_notification_deliveries` | 0005 | 18 | id uuid PK; outbox_id uuid FK→appointment_notification_outbox NN; channel text NN; recipient_role text NN; template_key text NN; status text NN; attempt_count integer NN; next_attempt_at timestamptz; locked_at timestamptz; sent_at timestamptz; failed_at timestamptz; provider_message_id text; last_error_code text; created_at timestamptz NN; updated_at timestamptz NN; channel in; recipient_role in; status in (+3 table constraints) |
| `appointment_notification_attempts` | 0005 | 9 | id uuid PK; delivery_id uuid FK→appointment_notification_deliveries NN; attempt_number integer NN; attempted_at timestamptz NN; result text NN; error_code text; provider_message_id text; duration_ms integer; result in (+1 table constraints) |

## 3. Indexes, constraints and relationships
- **0008 (M14 S1):** `availability_exceptions_shape_check` (full-day closure needs a date; custom availability needs a date and `opens_local < closes_local`; unavailable period needs `starts_at < ends_at`), `appointment_types_duration_bounds_check` (5-480 minutes), `appointment_types_buffer_bounds_check` (each buffer ≤ 240), `practice_settings_granularity_bounds_check` (NULL or 5-120), `practice_settings_advance_bounds_check` (NULL or ≤ 730), and unique partial index `availability_exceptions_full_day_uidx` (one full-day closure per psychologist and date). Constraints are added `NOT VALID` then validated; the migration is idempotent and reversible. Schema verification (`src/lib/identity/schema-verification.ts`) requires every constraint **validated** and the index **unique and partial**, and was shown on real PostgreSQL to fail when the index is dropped, replaced by a non-unique/non-partial one, or when a constraint is dropped or left `NOT VALID`.
- 0001: 24 indexes, including a unique index on normalized email (`users_email_normalized_uidx`).
- 0003: 13 indexes and **2 exclusion constraints** (`btree_gist`) that prevent overlapping occupied appointment times; uses `public_id` text identifiers for external references.
- 0004: 2 indexes (idempotency table); 0005–0006: 8 indexes in total. Individual index definitions were not reviewed line by line.
- Relationships: every identity table references `users`; appointments reference patient and psychologist users and `appointment_types`; history, outbox and delivery tables chain from `appointments`. Deletes are `restrict` on appointments' user references.

## 4. Data integrity, access control, backup
- Integrity: foreign keys, exclusion constraints, optimistic `version` on appointments, idempotency table. Verified only on PGlite and local PostgreSQL 18.6 (`scripts/migrate-local.ts` ends with the schema verification result `SCHEMA PASS`).
- Access control: application-level (server-side authorization on every query; queries are scoped to the signed-in user). No row-level security. Database roles: only the owner role has been used.
- Backup and recovery: **NOT_STARTED** – no backup exists, because no hosted database exists. Neon Free restore windows are unverified. Real data is not permitted on this stack.
- Audit: M14 S2 writes `audit_logs` rows with actions `AVAILABILITY_HOURS_UPDATED`, `AVAILABILITY_EXCEPTION_ADDED`, `AVAILABILITY_EXCEPTION_REMOVED`, `AVAILABILITY_RULES_UPDATED`, `APPOINTMENT_TYPE_SAVED`, `APPOINTMENT_TYPE_ACTIVE_CHANGED`, `AVAILABILITY_CHANGE_DENIED` (free-text `action` column; no schema change; no patient data in metadata).
- Guards: `assertLocalDisposableTarget` (loopback, non-5432, `ppms_local_*`) and `assertStagingMigrateTarget` (Neon Singapore direct endpoint, `ppms_staging`) refuse everything else before connecting.
- `*.pg.test.ts` files drop the public schema: never run them against a database that matters.
