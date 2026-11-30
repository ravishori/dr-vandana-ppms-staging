-- Enquiry modules A and B, stage 1: core data model (design ENQUIRY_MODULES_AB_TECHNICAL_DESIGN.md section 3).
-- Four new tables, no change to any existing table. No outbox and no retention objects (those are migration 0010).
-- Every personal or free-text value lives in a column ending _ct that must hold a v2 AES-256-GCM envelope
-- (v2.<keyVersion>.<iv>.<tag>.<ciphertext>); a plaintext value cannot satisfy the format CHECK. Blind indexes
-- (_bidx) are 64-hex HMAC-SHA-256 values. No IP address is stored anywhere. All timestamps are timestamptz.
-- Additive and idempotent: tables, indexes, functions and triggers are created only if absent. Constraints are
-- declared inline on the new, empty tables, so they are validated from the start (nothing NOT VALID is left behind).
-- Reverse with 0009_enquiry_core.down.sql (destroys any enquiry data: local and staging use only).

CREATE TABLE IF NOT EXISTS data_key_registry (
  key_version smallint NOT NULL,
  purpose text NOT NULL,
  created_at timestamptz NOT NULL,
  retired_at timestamptz,
  notes text,
  PRIMARY KEY (purpose, key_version),
  CONSTRAINT data_key_registry_purpose_check CHECK (purpose IN ('DATA', 'BLIND_INDEX')),
  CONSTRAINT data_key_registry_version_check CHECK (key_version > 0),
  CONSTRAINT data_key_registry_retired_check CHECK (retired_at IS NULL OR retired_at >= created_at),
  CONSTRAINT data_key_registry_notes_check CHECK (notes IS NULL OR char_length(notes) <= 500)
);

CREATE TABLE IF NOT EXISTS enquiries (
  id uuid PRIMARY KEY,
  public_id text NOT NULL,
  status text NOT NULL,
  enquiring_for text NOT NULL,
  age_group text,
  whatsapp_enabled boolean NOT NULL DEFAULT false,
  preferred_contact_method text NOT NULL,
  nature_of_enquiry text NOT NULL,
  preferred_contact_time text,
  full_name_ct text NOT NULL,
  mobile_ct text NOT NULL,
  mobile_bidx text NOT NULL,
  email_ct text,
  email_bidx text,
  message_ct text,
  privacy_notice_version text NOT NULL,
  privacy_ack_at timestamptz NOT NULL,
  key_version smallint NOT NULL,
  idempotency_hash text NOT NULL,
  assigned_to_user_id uuid REFERENCES users (id),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  status_changed_at timestamptz NOT NULL,
  closed_at timestamptz,
  archived_at timestamptz,
  delete_after timestamptz,
  retention_hold boolean NOT NULL DEFAULT false,
  CONSTRAINT enquiries_status_check CHECK (status IN ('NEW','CONTACT_PENDING','CONTACTED','CLOSED')),
  CONSTRAINT enquiries_enquiring_for_check CHECK (enquiring_for IN ('SELF','CHILD','FAMILY','SOMEONE_ELSE')),
  CONSTRAINT enquiries_age_group_check CHECK (age_group IS NULL OR age_group IN ('BELOW_13','AGE_13_17','AGE_18_24','AGE_25_44','AGE_45_59','AGE_60_PLUS','PREFER_NOT_TO_SAY')),
  CONSTRAINT enquiries_contact_method_check CHECK (preferred_contact_method IN ('WHATSAPP','PHONE','EMAIL')),
  CONSTRAINT enquiries_nature_check CHECK (nature_of_enquiry IN ('INDIVIDUAL_COUNSELLING','COUPLES_COUNSELLING','FAMILY_COUNSELLING','CHILD_ADOLESCENT_COUNSELLING','PARENTING_GUIDANCE','STRESS_MANAGEMENT','EMOTIONAL_WELLBEING','GENERAL_INFORMATION','OTHER')),
  CONSTRAINT enquiries_contact_time_check CHECK (preferred_contact_time IS NULL OR preferred_contact_time IN ('MORNING','AFTERNOON','EVENING','NO_PREFERENCE')),
  CONSTRAINT enquiries_full_name_ct_format_check CHECK (full_name_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(full_name_ct) <= 20000),
  CONSTRAINT enquiries_mobile_ct_format_check CHECK (mobile_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(mobile_ct) <= 20000),
  CONSTRAINT enquiries_email_ct_format_check CHECK (email_ct IS NULL OR (email_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(email_ct) <= 20000)),
  CONSTRAINT enquiries_message_ct_format_check CHECK (message_ct IS NULL OR (message_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(message_ct) <= 20000)),
  CONSTRAINT enquiries_public_id_format_check CHECK (public_id ~ '^ENQ-[2-9A-HJKMNP-Z]{8}$'),
  CONSTRAINT enquiries_mobile_bidx_format_check CHECK (mobile_bidx ~ '^[0-9a-f]{64}$'),
  CONSTRAINT enquiries_email_bidx_format_check CHECK (email_bidx IS NULL OR email_bidx ~ '^[0-9a-f]{64}$'),
  CONSTRAINT enquiries_idempotency_hash_format_check CHECK (idempotency_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT enquiries_key_version_check CHECK (key_version > 0),
  CONSTRAINT enquiries_email_pair_check CHECK ((email_ct IS NULL) = (email_bidx IS NULL)),
  CONSTRAINT enquiries_email_method_check CHECK (preferred_contact_method <> 'EMAIL' OR email_ct IS NOT NULL),
  CONSTRAINT enquiries_closed_at_check CHECK (status <> 'CLOSED' OR closed_at IS NOT NULL),
  CONSTRAINT enquiries_privacy_version_check CHECK (char_length(privacy_notice_version) BETWEEN 1 AND 40)
);

CREATE TABLE IF NOT EXISTS appointment_requests (
  id uuid PRIMARY KEY,
  public_id text NOT NULL,
  status text NOT NULL,
  enquiring_for text NOT NULL,
  age_group text NOT NULL,
  whatsapp_enabled boolean NOT NULL DEFAULT false,
  preferred_contact_method text NOT NULL,
  preferred_contact_time text,
  counselling_type text NOT NULL,
  preferred_date date,
  preferred_time text NOT NULL,
  full_name_ct text NOT NULL,
  mobile_ct text NOT NULL,
  mobile_bidx text NOT NULL,
  email_ct text,
  email_bidx text,
  guardian_name_ct text,
  relationship_ct text,
  occupation_education_ct text,
  reason_ct text,
  previous_counselling text,
  previous_detail_ct text,
  referral_source text,
  referral_detail_ct text,
  privacy_notice_version text NOT NULL,
  privacy_ack_at timestamptz NOT NULL,
  key_version smallint NOT NULL,
  idempotency_hash text NOT NULL,
  assigned_to_user_id uuid REFERENCES users (id),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  status_changed_at timestamptz NOT NULL,
  closed_at timestamptz,
  archived_at timestamptz,
  delete_after timestamptz,
  retention_hold boolean NOT NULL DEFAULT false,
  confirmed_at timestamptz,
  confirmed_by_user_id uuid REFERENCES users (id),
  CONSTRAINT appointment_requests_status_check CHECK (status IN ('REQUEST_RECEIVED','UNDER_REVIEW','CONTACT_PENDING','AVAILABILITY_DISCUSSION','CONFIRMED','RESCHEDULED','CANCELLED','CLOSED')),
  CONSTRAINT appointment_requests_enquiring_for_check CHECK (enquiring_for IN ('SELF','CHILD','FAMILY','SOMEONE_ELSE')),
  CONSTRAINT appointment_requests_age_group_check CHECK (age_group IN ('BELOW_13','AGE_13_17','AGE_18_24','AGE_25_44','AGE_45_59','AGE_60_PLUS','PREFER_NOT_TO_SAY')),
  CONSTRAINT appointment_requests_contact_method_check CHECK (preferred_contact_method IN ('WHATSAPP','PHONE','EMAIL')),
  CONSTRAINT appointment_requests_contact_time_check CHECK (preferred_contact_time IS NULL OR preferred_contact_time IN ('MORNING','AFTERNOON','EVENING','NO_PREFERENCE')),
  CONSTRAINT appointment_requests_counselling_type_check CHECK (counselling_type IN ('INDIVIDUAL','COUPLES','FAMILY')),
  CONSTRAINT appointment_requests_preferred_time_check CHECK (preferred_time IN ('MORNING','AFTERNOON','EVENING','NO_PREFERENCE')),
  CONSTRAINT appointment_requests_previous_check CHECK (previous_counselling IS NULL OR previous_counselling IN ('YES','NO','PREFER_NOT_TO_SAY')),
  CONSTRAINT appointment_requests_referral_check CHECK (referral_source IS NULL OR referral_source IN ('GOOGLE_SEARCH','FACEBOOK','INSTAGRAM','WEBSITE','FRIEND_OR_FAMILY','HEALTHCARE_PROFESSIONAL','EDUCATIONAL_INSTITUTION','OTHER')),
  CONSTRAINT appointment_requests_full_name_ct_format_check CHECK (full_name_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(full_name_ct) <= 20000),
  CONSTRAINT appointment_requests_mobile_ct_format_check CHECK (mobile_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(mobile_ct) <= 20000),
  CONSTRAINT appointment_requests_email_ct_format_check CHECK (email_ct IS NULL OR (email_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(email_ct) <= 20000)),
  CONSTRAINT appointment_requests_guardian_name_ct_format_check CHECK (guardian_name_ct IS NULL OR (guardian_name_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(guardian_name_ct) <= 20000)),
  CONSTRAINT appointment_requests_relationship_ct_format_check CHECK (relationship_ct IS NULL OR (relationship_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(relationship_ct) <= 20000)),
  CONSTRAINT appointment_requests_occupation_education_ct_format_check CHECK (occupation_education_ct IS NULL OR (occupation_education_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(occupation_education_ct) <= 20000)),
  CONSTRAINT appointment_requests_reason_ct_format_check CHECK (reason_ct IS NULL OR (reason_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(reason_ct) <= 20000)),
  CONSTRAINT appointment_requests_previous_detail_ct_format_check CHECK (previous_detail_ct IS NULL OR (previous_detail_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(previous_detail_ct) <= 20000)),
  CONSTRAINT appointment_requests_referral_detail_ct_format_check CHECK (referral_detail_ct IS NULL OR (referral_detail_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(referral_detail_ct) <= 20000)),
  CONSTRAINT appointment_requests_public_id_format_check CHECK (public_id ~ '^REQ-[2-9A-HJKMNP-Z]{8}$'),
  CONSTRAINT appointment_requests_mobile_bidx_format_check CHECK (mobile_bidx ~ '^[0-9a-f]{64}$'),
  CONSTRAINT appointment_requests_email_bidx_format_check CHECK (email_bidx IS NULL OR email_bidx ~ '^[0-9a-f]{64}$'),
  CONSTRAINT appointment_requests_idempotency_hash_format_check CHECK (idempotency_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT appointment_requests_key_version_check CHECK (key_version > 0),
  CONSTRAINT appointment_requests_email_pair_check CHECK ((email_ct IS NULL) = (email_bidx IS NULL)),
  CONSTRAINT appointment_requests_email_method_check CHECK (preferred_contact_method <> 'EMAIL' OR email_ct IS NOT NULL),
  CONSTRAINT appointment_requests_closed_at_check CHECK (status <> 'CLOSED' OR closed_at IS NOT NULL),
  CONSTRAINT appointment_requests_privacy_version_check CHECK (char_length(privacy_notice_version) BETWEEN 1 AND 40),
  CONSTRAINT appointment_requests_confirmation_check CHECK (
    (status = 'CONFIRMED' AND confirmed_by_user_id IS NOT NULL AND confirmed_at IS NOT NULL)
    OR (status <> 'CONFIRMED')
  ),
  CONSTRAINT appointment_requests_confirmation_pair_check CHECK ((confirmed_at IS NULL) = (confirmed_by_user_id IS NULL)),
  CONSTRAINT appointment_requests_guardian_check CHECK (
    NOT (age_group IN ('BELOW_13', 'AGE_13_17') OR enquiring_for = 'CHILD')
    OR (guardian_name_ct IS NOT NULL AND relationship_ct IS NOT NULL)
  ),
  CONSTRAINT appointment_requests_previous_detail_check CHECK (previous_detail_ct IS NULL OR (previous_counselling IS NOT NULL AND previous_counselling = 'YES'))
);

CREATE TABLE IF NOT EXISTS enquiry_activities (
  id uuid PRIMARY KEY,
  enquiry_id uuid REFERENCES enquiries (id) ON DELETE RESTRICT,
  appointment_request_id uuid REFERENCES appointment_requests (id) ON DELETE RESTRICT,
  activity_type text NOT NULL,
  note_ct text,
  from_status text,
  to_status text,
  actor_user_id uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL,
  CONSTRAINT enquiry_activities_one_parent_check CHECK (num_nonnulls(enquiry_id, appointment_request_id) = 1),
  CONSTRAINT enquiry_activities_type_check CHECK (activity_type IN ('NOTE','CALL_ATTEMPT','WHATSAPP_SENT','EMAIL_SENT','STATUS_CHANGE','REVEAL_CONTACT')),
  CONSTRAINT enquiry_activities_note_format_check CHECK (note_ct IS NULL OR (note_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(note_ct) <= 20000)),
  CONSTRAINT enquiry_activities_note_required_check CHECK (activity_type <> 'NOTE' OR note_ct IS NOT NULL),
  CONSTRAINT enquiry_activities_status_change_check CHECK (activity_type <> 'STATUS_CHANGE' OR to_status IS NOT NULL),
  CONSTRAINT enquiry_activities_status_label_check CHECK (
    (from_status IS NULL OR from_status ~ '^[A-Z_]{1,40}$') AND (to_status IS NULL OR to_status ~ '^[A-Z_]{1,40}$')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS enquiries_public_id_uidx ON enquiries (public_id);
CREATE UNIQUE INDEX IF NOT EXISTS enquiries_idempotency_hash_uidx ON enquiries (idempotency_hash);
CREATE INDEX IF NOT EXISTS enquiries_status_created_idx ON enquiries (status, created_at);
CREATE INDEX IF NOT EXISTS enquiries_created_at_idx ON enquiries (created_at);
CREATE INDEX IF NOT EXISTS enquiries_mobile_bidx_idx ON enquiries (mobile_bidx);
CREATE INDEX IF NOT EXISTS enquiries_email_bidx_idx ON enquiries (email_bidx) WHERE email_bidx IS NOT NULL;
CREATE INDEX IF NOT EXISTS enquiries_delete_after_idx ON enquiries (delete_after) WHERE delete_after IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS appointment_requests_public_id_uidx ON appointment_requests (public_id);
CREATE UNIQUE INDEX IF NOT EXISTS appointment_requests_idempotency_hash_uidx ON appointment_requests (idempotency_hash);
CREATE INDEX IF NOT EXISTS appointment_requests_status_created_idx ON appointment_requests (status, created_at);
CREATE INDEX IF NOT EXISTS appointment_requests_created_at_idx ON appointment_requests (created_at);
CREATE INDEX IF NOT EXISTS appointment_requests_mobile_bidx_idx ON appointment_requests (mobile_bidx);
CREATE INDEX IF NOT EXISTS appointment_requests_email_bidx_idx ON appointment_requests (email_bidx) WHERE email_bidx IS NOT NULL;
CREATE INDEX IF NOT EXISTS appointment_requests_delete_after_idx ON appointment_requests (delete_after) WHERE delete_after IS NOT NULL;

CREATE INDEX IF NOT EXISTS enquiry_activities_enquiry_idx ON enquiry_activities (enquiry_id, created_at) WHERE enquiry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS enquiry_activities_request_idx ON enquiry_activities (appointment_request_id, created_at) WHERE appointment_request_id IS NOT NULL;

-- Only an administrator or psychologist may confirm a request (STAFF and everyone else are refused by the database).
CREATE OR REPLACE FUNCTION appointment_requests_confirmation_guard()
RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'CONFIRMED' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM user_roles ur
      JOIN roles r ON r.id = ur.role_id
      JOIN users u ON u.id = ur.user_id
      WHERE ur.user_id = NEW.confirmed_by_user_id
        AND r.name IN ('SUPER_ADMIN', 'PSYCHOLOGIST')
        AND u.status = 'ACTIVE'
    ) THEN
      RAISE EXCEPTION 'appointment request confirmation requires an active administrator or psychologist';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS appointment_requests_confirmation_guard ON appointment_requests;
CREATE TRIGGER appointment_requests_confirmation_guard
  BEFORE INSERT OR UPDATE ON appointment_requests
  FOR EACH ROW EXECUTE FUNCTION appointment_requests_confirmation_guard();

-- Activities are append-only.
CREATE OR REPLACE FUNCTION enquiry_activities_immutable()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'enquiry_activities is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS enquiry_activities_no_update ON enquiry_activities;
CREATE TRIGGER enquiry_activities_no_update
  BEFORE UPDATE OR DELETE ON enquiry_activities
  FOR EACH ROW EXECUTE FUNCTION enquiry_activities_immutable();
