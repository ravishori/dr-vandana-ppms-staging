-- Enquiry modules A and B, stage 1: core data model (design ENQUIRY_MODULES_AB_TECHNICAL_DESIGN.md section 3),
-- as corrected by the Stage 1 security remediation. Four new tables, no change to any existing table.
-- No notification outbox and no retention job (those are migration 0010 / later stages).
-- Every personal or free-text value lives in a column ending _ct that must hold a v2 AES-256-GCM envelope
-- (v2.<keyVersion>.<iv>.<tag>.<ciphertext>) whose key version equals the row's key_version; a plaintext value cannot
-- satisfy the format CHECK. Blind indexes (_bidx) and fingerprints are 64-hex HMAC-SHA-256 values, versioned by
-- bidx_key_version. No IP address is stored. All timestamps are timestamptz.
-- Additive and idempotent: tables, indexes, functions and triggers are created only if absent (functions and
-- triggers are replaced). Constraints are declared inline on the new, empty tables, so they are validated from the start.
-- This migration has only ever been applied to disposable local databases. A database that received the earlier
-- Stage 1 version of 0009 must be rolled back with the down file (or recreated) before applying this one.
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
  bidx_key_version smallint NOT NULL,
  idempotency_hash text NOT NULL,
  request_fingerprint text NOT NULL,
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
  CONSTRAINT enquiries_key_version_match_check CHECK ((email_ct IS NULL OR split_part(email_ct, '.', 2) = key_version::text) AND (message_ct IS NULL OR split_part(message_ct, '.', 2) = key_version::text)),
  CONSTRAINT enquiries_public_id_format_check CHECK (public_id ~ '^ENQ-[2-9A-HJKMNP-Z]{8}$'),
  CONSTRAINT enquiries_mobile_bidx_format_check CHECK (mobile_bidx ~ '^[0-9a-f]{64}$'),
  CONSTRAINT enquiries_email_bidx_format_check CHECK (email_bidx IS NULL OR email_bidx ~ '^[0-9a-f]{64}$'),
  CONSTRAINT enquiries_idempotency_hash_format_check CHECK (idempotency_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT enquiries_request_fingerprint_format_check CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  CONSTRAINT enquiries_key_version_check CHECK (key_version > 0),
  CONSTRAINT enquiries_bidx_key_version_check CHECK (bidx_key_version > 0),
  CONSTRAINT enquiries_email_pair_check CHECK ((email_ct IS NULL) = (email_bidx IS NULL)),
  CONSTRAINT enquiries_email_method_check CHECK (preferred_contact_method <> 'EMAIL' OR email_ct IS NOT NULL),
  CONSTRAINT enquiries_closed_at_check CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL)),
  CONSTRAINT enquiries_timestamps_check CHECK (
    status_changed_at >= created_at AND updated_at >= created_at
    AND (closed_at IS NULL OR closed_at >= created_at)
    AND (archived_at IS NULL OR archived_at >= created_at)
    AND (delete_after IS NULL OR delete_after > created_at)
  ),
  CONSTRAINT enquiries_privacy_version_check CHECK (char_length(privacy_notice_version) BETWEEN 1 AND 40),
  CONSTRAINT enquiries_required_key_version_check CHECK (split_part(full_name_ct, '.', 2) = key_version::text AND split_part(mobile_ct, '.', 2) = key_version::text)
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
  bidx_key_version smallint NOT NULL,
  idempotency_hash text NOT NULL,
  request_fingerprint text NOT NULL,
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
  CONSTRAINT appointment_requests_key_version_match_check CHECK ((email_ct IS NULL OR split_part(email_ct, '.', 2) = key_version::text) AND (guardian_name_ct IS NULL OR split_part(guardian_name_ct, '.', 2) = key_version::text) AND (relationship_ct IS NULL OR split_part(relationship_ct, '.', 2) = key_version::text) AND (occupation_education_ct IS NULL OR split_part(occupation_education_ct, '.', 2) = key_version::text) AND (reason_ct IS NULL OR split_part(reason_ct, '.', 2) = key_version::text) AND (previous_detail_ct IS NULL OR split_part(previous_detail_ct, '.', 2) = key_version::text) AND (referral_detail_ct IS NULL OR split_part(referral_detail_ct, '.', 2) = key_version::text)),
  CONSTRAINT appointment_requests_public_id_format_check CHECK (public_id ~ '^REQ-[2-9A-HJKMNP-Z]{8}$'),
  CONSTRAINT appointment_requests_mobile_bidx_format_check CHECK (mobile_bidx ~ '^[0-9a-f]{64}$'),
  CONSTRAINT appointment_requests_email_bidx_format_check CHECK (email_bidx IS NULL OR email_bidx ~ '^[0-9a-f]{64}$'),
  CONSTRAINT appointment_requests_idempotency_hash_format_check CHECK (idempotency_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT appointment_requests_request_fingerprint_format_check CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  CONSTRAINT appointment_requests_key_version_check CHECK (key_version > 0),
  CONSTRAINT appointment_requests_bidx_key_version_check CHECK (bidx_key_version > 0),
  CONSTRAINT appointment_requests_email_pair_check CHECK ((email_ct IS NULL) = (email_bidx IS NULL)),
  CONSTRAINT appointment_requests_email_method_check CHECK (preferred_contact_method <> 'EMAIL' OR email_ct IS NOT NULL),
  CONSTRAINT appointment_requests_closed_at_check CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL)),
  CONSTRAINT appointment_requests_timestamps_check CHECK (
    status_changed_at >= created_at AND updated_at >= created_at
    AND (closed_at IS NULL OR closed_at >= created_at)
    AND (archived_at IS NULL OR archived_at >= created_at)
    AND (delete_after IS NULL OR delete_after > created_at)
  ),
  CONSTRAINT appointment_requests_privacy_version_check CHECK (char_length(privacy_notice_version) BETWEEN 1 AND 40),
  CONSTRAINT appointment_requests_required_key_version_check CHECK (split_part(full_name_ct, '.', 2) = key_version::text AND split_part(mobile_ct, '.', 2) = key_version::text),
  CONSTRAINT appointment_requests_confirmation_check CHECK (
    (status = 'CONFIRMED' AND confirmed_by_user_id IS NOT NULL AND confirmed_at IS NOT NULL)
    OR (status <> 'CONFIRMED')
  ),
  CONSTRAINT appointment_requests_confirmation_pair_check CHECK ((confirmed_at IS NULL) = (confirmed_by_user_id IS NULL)),
  CONSTRAINT appointment_requests_pre_confirmation_check CHECK (
    status NOT IN ('REQUEST_RECEIVED','UNDER_REVIEW','CONTACT_PENDING','AVAILABILITY_DISCUSSION') OR confirmed_at IS NULL
  ),
  CONSTRAINT appointment_requests_confirmed_after_created_check CHECK (confirmed_at IS NULL OR confirmed_at >= created_at),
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
  key_version smallint,
  redacted_at timestamptz,
  from_status text,
  to_status text,
  actor_user_id uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL,
  CONSTRAINT enquiry_activities_one_parent_check CHECK (num_nonnulls(enquiry_id, appointment_request_id) = 1),
  CONSTRAINT enquiry_activities_type_check CHECK (activity_type IN ('NOTE','CALL_ATTEMPT','WHATSAPP_SENT','EMAIL_SENT','STATUS_CHANGE','REVEAL_CONTACT')),
  CONSTRAINT enquiry_activities_note_format_check CHECK (note_ct IS NULL OR (note_ct ~ '^v2\.[0-9]{1,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$' AND char_length(note_ct) <= 20000)),
  CONSTRAINT enquiry_activities_note_required_check CHECK (activity_type <> 'NOTE' OR note_ct IS NOT NULL OR redacted_at IS NOT NULL),
  CONSTRAINT enquiry_activities_redacted_check CHECK (redacted_at IS NULL OR (note_ct IS NULL AND key_version IS NULL)),
  CONSTRAINT enquiry_activities_key_version_check CHECK (key_version IS NULL OR key_version > 0),
  CONSTRAINT enquiry_activities_key_version_match_check CHECK (
    (note_ct IS NULL AND key_version IS NULL) OR (note_ct IS NOT NULL AND key_version IS NOT NULL AND split_part(note_ct, '.', 2) = key_version::text)
  ),
  CONSTRAINT enquiry_activities_status_change_check CHECK (activity_type <> 'STATUS_CHANGE' OR to_status IS NOT NULL),
  CONSTRAINT enquiry_activities_status_label_check CHECK (
    (from_status IS NULL OR from_status ~ '^[A-Z_]{1,40}$') AND (to_status IS NULL OR to_status ~ '^[A-Z_]{1,40}$')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS enquiries_public_id_uidx ON enquiries (public_id);
CREATE UNIQUE INDEX IF NOT EXISTS enquiries_idempotency_hash_uidx ON enquiries (idempotency_hash);
CREATE INDEX IF NOT EXISTS enquiries_status_created_idx ON enquiries (status, created_at);
CREATE INDEX IF NOT EXISTS enquiries_created_at_idx ON enquiries (created_at);
CREATE INDEX IF NOT EXISTS enquiries_mobile_bidx_idx ON enquiries (bidx_key_version, mobile_bidx);
CREATE INDEX IF NOT EXISTS enquiries_email_bidx_idx ON enquiries (bidx_key_version, email_bidx) WHERE email_bidx IS NOT NULL;
CREATE INDEX IF NOT EXISTS enquiries_delete_after_idx ON enquiries (delete_after) WHERE delete_after IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS appointment_requests_public_id_uidx ON appointment_requests (public_id);
CREATE UNIQUE INDEX IF NOT EXISTS appointment_requests_idempotency_hash_uidx ON appointment_requests (idempotency_hash);
CREATE INDEX IF NOT EXISTS appointment_requests_status_created_idx ON appointment_requests (status, created_at);
CREATE INDEX IF NOT EXISTS appointment_requests_created_at_idx ON appointment_requests (created_at);
CREATE INDEX IF NOT EXISTS appointment_requests_mobile_bidx_idx ON appointment_requests (bidx_key_version, mobile_bidx);
CREATE INDEX IF NOT EXISTS appointment_requests_email_bidx_idx ON appointment_requests (bidx_key_version, email_bidx) WHERE email_bidx IS NOT NULL;
CREATE INDEX IF NOT EXISTS appointment_requests_delete_after_idx ON appointment_requests (delete_after) WHERE delete_after IS NOT NULL;

CREATE INDEX IF NOT EXISTS enquiry_activities_enquiry_idx ON enquiry_activities (enquiry_id, created_at) WHERE enquiry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS enquiry_activities_request_idx ON enquiry_activities (appointment_request_id, created_at) WHERE appointment_request_id IS NOT NULL;

-- The guard functions below are SECURITY DEFINER (fixed search path) so the application role needs NO privilege on the
-- identity tables to write enquiry rows; enquiry_require_user is callable only by them (not by PUBLIC), which also avoids
-- offering any role an oracle for whether a user id is active.
-- Shared helper: the user must be ACTIVE and hold an authorised role. The rows are locked FOR SHARE so a concurrent
-- suspension or role removal cannot commit between this check and the write that depends on it.
CREATE OR REPLACE FUNCTION enquiry_require_user(p_user uuid, p_roles text[], p_what text)
RETURNS void AS $$
BEGIN
  PERFORM 1
  FROM users u
  JOIN user_roles ur ON ur.user_id = u.id
  JOIN roles r ON r.id = ur.role_id
  WHERE u.id = p_user AND u.status = 'ACTIVE' AND r.name = ANY (p_roles)
  FOR SHARE OF u, ur;
  IF NOT FOUND THEN
    RAISE EXCEPTION '% requires an active user with an authorised role', p_what;
  END IF;
END;
$$ LANGUAGE plpgsql;

-- Valid status movements. These rules are a proposal that the owner must confirm (see the remediation report).
CREATE OR REPLACE FUNCTION enquiry_transition_allowed(p_kind text, p_from text, p_to text)
RETURNS boolean AS $$
BEGIN
  IF p_from = p_to THEN RETURN true; END IF;
  IF p_kind = 'enquiry' THEN
    RETURN CASE p_from
      WHEN 'NEW' THEN p_to IN ('CONTACT_PENDING', 'CONTACTED', 'CLOSED')
      WHEN 'CONTACT_PENDING' THEN p_to IN ('CONTACTED', 'CLOSED')
      WHEN 'CONTACTED' THEN p_to IN ('CONTACT_PENDING', 'CLOSED')
      ELSE false
    END;
  END IF;
  RETURN CASE p_from
    WHEN 'REQUEST_RECEIVED' THEN p_to IN ('UNDER_REVIEW', 'CONTACT_PENDING', 'AVAILABILITY_DISCUSSION', 'CONFIRMED', 'CANCELLED', 'CLOSED')
    WHEN 'UNDER_REVIEW' THEN p_to IN ('REQUEST_RECEIVED', 'CONTACT_PENDING', 'AVAILABILITY_DISCUSSION', 'CONFIRMED', 'CANCELLED', 'CLOSED')
    WHEN 'CONTACT_PENDING' THEN p_to IN ('REQUEST_RECEIVED', 'UNDER_REVIEW', 'AVAILABILITY_DISCUSSION', 'CONFIRMED', 'CANCELLED', 'CLOSED')
    WHEN 'AVAILABILITY_DISCUSSION' THEN p_to IN ('REQUEST_RECEIVED', 'UNDER_REVIEW', 'CONTACT_PENDING', 'CONFIRMED', 'CANCELLED', 'CLOSED')
    WHEN 'CONFIRMED' THEN p_to IN ('RESCHEDULED', 'CANCELLED', 'CLOSED')
    -- RESCHEDULED -> AVAILABILITY_DISCUSSION is deliberately NOT allowed: it would require clearing the confirmation
    -- fields (losing who confirmed and when). Allowing it is a business decision the owner has not made.
    WHEN 'RESCHEDULED' THEN p_to IN ('CONFIRMED', 'CANCELLED', 'CLOSED')
    ELSE false
  END;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- Record guard (enquiries and appointment_requests): identifiers are immutable, status moves follow the rules,
-- status_changed_at and updated_at never go backwards, assignees must be authorised staff, and (requests) a
-- confirmation is authorised when it is created or when the confirming user or time changes - not on unrelated updates.
CREATE OR REPLACE FUNCTION enquiry_record_guard()
RETURNS trigger AS $$
DECLARE
  v_kind text := CASE TG_TABLE_NAME WHEN 'enquiries' THEN 'enquiry' ELSE 'request' END;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.public_id IS DISTINCT FROM OLD.public_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.idempotency_hash IS DISTINCT FROM OLD.idempotency_hash THEN
      RAISE EXCEPTION '% identifiers are immutable', TG_TABLE_NAME;
    END IF;
    IF NEW.updated_at < OLD.updated_at THEN
      RAISE EXCEPTION '% updated_at cannot move backwards', TG_TABLE_NAME;
    END IF;
    -- a blind-index version label may change only together with re-generated indexes (a relabel alone would make every
    -- lookup under the new key silently miss the row)
    IF NEW.bidx_key_version IS DISTINCT FROM OLD.bidx_key_version
       AND (NEW.mobile_bidx IS NOT DISTINCT FROM OLD.mobile_bidx
            OR (NEW.email_bidx IS NOT NULL AND NEW.email_bidx IS NOT DISTINCT FROM OLD.email_bidx)) THEN
      RAISE EXCEPTION '% bidx_key_version changes only together with re-generated blind indexes', TG_TABLE_NAME;
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF NOT enquiry_transition_allowed(v_kind, OLD.status, NEW.status) THEN
        RAISE EXCEPTION 'invalid % status change % -> %', v_kind, OLD.status, NEW.status;
      END IF;
      IF NEW.status_changed_at < OLD.status_changed_at THEN
        RAISE EXCEPTION '% status_changed_at cannot move backwards', TG_TABLE_NAME;
      END IF;
    ELSIF NEW.status_changed_at IS DISTINCT FROM OLD.status_changed_at THEN
      RAISE EXCEPTION '% status_changed_at changes only with the status', TG_TABLE_NAME;
    END IF;
  END IF;

  IF NEW.assigned_to_user_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.assigned_to_user_id IS DISTINCT FROM OLD.assigned_to_user_id) THEN
    PERFORM enquiry_require_user(NEW.assigned_to_user_id, ARRAY['SUPER_ADMIN', 'PSYCHOLOGIST', 'STAFF'], 'assignment');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public;

CREATE OR REPLACE FUNCTION appointment_requests_confirmation_guard()
RETURNS trigger AS $$
BEGIN
  IF (NEW.status = 'CONFIRMED' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'CONFIRMED'))
     OR (NEW.confirmed_by_user_id IS NOT NULL
         AND (TG_OP = 'INSERT'
              OR NEW.confirmed_by_user_id IS DISTINCT FROM OLD.confirmed_by_user_id
              OR NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at)) THEN
    PERFORM enquiry_require_user(NEW.confirmed_by_user_id, ARRAY['SUPER_ADMIN', 'PSYCHOLOGIST'], 'appointment request confirmation');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public;

-- Activities: authorised actor on insert; append-only afterwards.
CREATE OR REPLACE FUNCTION enquiry_activities_actor_guard()
RETURNS trigger AS $$
BEGIN
  IF NEW.redacted_at IS NOT NULL THEN
    RAISE EXCEPTION 'an activity cannot be created already redacted';
  END IF;
  PERFORM enquiry_require_user(NEW.actor_user_id, ARRAY['SUPER_ADMIN', 'PSYCHOLOGIST', 'STAFF'], 'activity recording');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public;

-- Append-only, with one audited exception: personal note content may be redacted (note_ct and key_version set to NULL and
-- redacted_at set, every other column unchanged), and only by code running inside enquiry_activity_redact_note.
-- Authorisation is by DATABASE privilege, not by a claimed identity: the redaction branch applies only when the statement
-- runs as the table owner (current_user, the SECURITY DEFINER context) while the login session (session_user) is a
-- different role, i.e. the caller had to hold EXECUTE on the function, which is granted to nobody by this migration.
-- A session variable carrying a user id proves nothing and is never sufficient: an ordinary role that sets it and
-- runs UPDATE is still refused. The application-level user named in the request (p_requested_by) is validated as an
-- active SUPER_ADMIN but is ASSERTED by the caller; the audit row therefore also records the authenticated database
-- role (session_user) and marks the identity source as application_asserted. Per-person database attestation would
-- require per-person login roles, which is an owner decision. The table owner and superusers can still bypass this
-- (see ENQUIRY_ENCRYPTION_ARCHITECTURE.md). No retention period or schedule is defined here.
CREATE OR REPLACE FUNCTION enquiry_activities_immutable()
RETURNS trigger AS $$
DECLARE
  v_owner name;
  v_actor uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT r.rolname INTO v_owner FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE c.oid = TG_RELID;
    IF current_user = v_owner AND session_user <> current_user
       AND OLD.note_ct IS NOT NULL AND NEW.note_ct IS NULL AND NEW.key_version IS NULL
       AND OLD.redacted_at IS NULL AND NEW.redacted_at IS NOT NULL
       AND (NEW.id, NEW.enquiry_id, NEW.appointment_request_id, NEW.activity_type, NEW.from_status, NEW.to_status, NEW.actor_user_id, NEW.created_at)
           IS NOT DISTINCT FROM
           (OLD.id, OLD.enquiry_id, OLD.appointment_request_id, OLD.activity_type, OLD.from_status, OLD.to_status, OLD.actor_user_id, OLD.created_at) THEN
      v_actor := NULLIF(current_setting('ppms.enquiry_redaction_actor', true), '')::uuid;
      PERFORM enquiry_require_user(v_actor, ARRAY['SUPER_ADMIN'], 'activity note redaction');
      INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, result, metadata, created_at)
      VALUES (gen_random_uuid(), v_actor, 'ENQUIRY_ACTIVITY_NOTE_REDACTED', 'enquiry_activity', OLD.id::text, 'SUCCESS',
              jsonb_build_object('mechanism', 'definer_function', 'db_role', session_user::text, 'identity_source', 'application_asserted'),
              now());
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'enquiry_activities is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION enquiry_activity_redact_note(p_activity uuid, p_requested_by uuid)
RETURNS void AS $$
DECLARE
  v_rows integer;
BEGIN
  PERFORM set_config('ppms.enquiry_redaction_actor', p_requested_by::text, true);
  UPDATE enquiry_activities SET note_ct = NULL, key_version = NULL, redacted_at = now()
  WHERE id = p_activity AND note_ct IS NOT NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM set_config('ppms.enquiry_redaction_actor', '', true);
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'activity not found or already redacted';
  END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public;

CREATE OR REPLACE FUNCTION enquiry_forbid_truncate()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% cannot be truncated', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS enquiries_guard ON enquiries;
CREATE TRIGGER enquiries_guard
  BEFORE INSERT OR UPDATE ON enquiries
  FOR EACH ROW EXECUTE FUNCTION enquiry_record_guard();

DROP TRIGGER IF EXISTS appointment_requests_guard ON appointment_requests;
CREATE TRIGGER appointment_requests_guard
  BEFORE INSERT OR UPDATE ON appointment_requests
  FOR EACH ROW EXECUTE FUNCTION enquiry_record_guard();

DROP TRIGGER IF EXISTS appointment_requests_confirmation_guard ON appointment_requests;
CREATE TRIGGER appointment_requests_confirmation_guard
  BEFORE INSERT OR UPDATE ON appointment_requests
  FOR EACH ROW EXECUTE FUNCTION appointment_requests_confirmation_guard();

DROP TRIGGER IF EXISTS enquiry_activities_actor_guard ON enquiry_activities;
CREATE TRIGGER enquiry_activities_actor_guard
  BEFORE INSERT ON enquiry_activities
  FOR EACH ROW EXECUTE FUNCTION enquiry_activities_actor_guard();

DROP TRIGGER IF EXISTS enquiry_activities_no_update ON enquiry_activities;
CREATE TRIGGER enquiry_activities_no_update
  BEFORE UPDATE OR DELETE ON enquiry_activities
  FOR EACH ROW EXECUTE FUNCTION enquiry_activities_immutable();

DROP TRIGGER IF EXISTS enquiry_activities_no_truncate ON enquiry_activities;
CREATE TRIGGER enquiry_activities_no_truncate
  BEFORE TRUNCATE ON enquiry_activities
  FOR EACH STATEMENT EXECUTE FUNCTION enquiry_forbid_truncate();

DROP TRIGGER IF EXISTS enquiries_no_truncate ON enquiries;
CREATE TRIGGER enquiries_no_truncate
  BEFORE TRUNCATE ON enquiries
  FOR EACH STATEMENT EXECUTE FUNCTION enquiry_forbid_truncate();

DROP TRIGGER IF EXISTS appointment_requests_no_truncate ON appointment_requests;
CREATE TRIGGER appointment_requests_no_truncate
  BEFORE TRUNCATE ON appointment_requests
  FOR EACH STATEMENT EXECUTE FUNCTION enquiry_forbid_truncate();

-- Privileges: nobody except the table owner may truncate these tables, and the redaction function is not callable by
-- PUBLIC. The application database role (not defined in this repository) must be granted only what it needs; the
-- retention role and who may run redaction are owner decisions.
REVOKE TRUNCATE ON enquiries, appointment_requests, enquiry_activities, data_key_registry FROM PUBLIC;
REVOKE ALL ON FUNCTION enquiry_activity_redact_note(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION enquiry_require_user(uuid, text[], text) FROM PUBLIC;
