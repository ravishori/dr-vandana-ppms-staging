-- S2-A: audit integrity and appointment-confirmation history (owner decisions DEC-015 and DEC-023).
-- Owner scope: `enquiry` (applied by the migration runners only with MIGRATE_ENQUIRY=true, after 0009).
-- Additive and idempotent. Migrations 0001-0009 are not edited; objects of 0009 are referenced, never replaced.
--
-- 1. audit_logs (created by 0001, identity): integrity metadata, an INSERT trigger that records the AUTHENTICATED database
--    role and an identity-source label, a top-level metadata key guard, and append-only protection (UPDATE, DELETE and
--    TRUNCATE refused). The new columns are nullable, so existing writers keep working unchanged.
-- 2. appointment_request_confirmations: an append-only history of every confirmation, re-confirmation, rescheduling and
--    cancellation. Rows are written ONLY by a SECURITY DEFINER trigger on appointment_requests, in the same statement and
--    transaction as the status change; if the history insert fails, the whole change fails. No role is granted anything on
--    the table by this migration.
-- 3. Evidence guards on appointment_requests: confirmation evidence cannot be removed, and cannot change outside a
--    confirmation.
--
-- Limits (documented, not hidden): the table owner and superusers can disable triggers; the application user named for a
-- reschedule or cancellation is ASSERTED by the caller (transaction setting ppms.actor_user_id), validated as an active
-- PSYCHOLOGIST or SUPER_ADMIN, and labelled application_asserted; created_at on audit rows is supplied by the writer.
-- The down file refuses to run when it would destroy history (see 0010_..down.sql).

DO $$
BEGIN
  IF to_regclass('public.appointment_requests') IS NULL OR to_regclass('public.audit_logs') IS NULL THEN
    RAISE EXCEPTION '0010 requires migrations 0001 and 0009 to be applied first';
  END IF;
  -- Requests confirmed before this migration have no history row. Silently starting history mid-life would hide the first
  -- confirmation, so stop and prepare a separate, approved repair plan instead of guessing.
  IF to_regclass('public.appointment_request_confirmations') IS NULL
     AND EXISTS (SELECT 1 FROM appointment_requests WHERE confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'confirmed appointment requests already exist without confirmation history; stop and prepare an approved repair plan';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. audit_logs
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_identity_source text;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_db_role text;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS correlation_id text;

-- Top-level metadata keys that must never be logged (same family the application already strips, plus personal data).
CREATE OR REPLACE FUNCTION audit_metadata_is_safe(m jsonb)
RETURNS boolean AS $$
  SELECT m IS NULL
         OR jsonb_typeof(m) <> 'object'
         OR NOT EXISTS (
              SELECT 1 FROM jsonb_object_keys(m) AS k
              WHERE k ~* '(password|otp|token|secret|cookie|authorization|recovery|mobile|phone|e-?mail|message|note|full_?name|encryption_?key|api_?key|mfa)'
            );
$$ LANGUAGE sql IMMUTABLE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_logs_identity_source_check') THEN
    ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_identity_source_check
      CHECK (actor_identity_source IS NULL OR actor_identity_source IN ('application_asserted', 'database_session', 'system')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_logs_correlation_id_check') THEN
    ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_correlation_id_check
      CHECK (correlation_id IS NULL OR correlation_id ~ '^[A-Za-z0-9_.:-]{1,64}$') NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_logs_db_role_check') THEN
    ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_db_role_check
      CHECK (actor_db_role IS NULL OR char_length(actor_db_role) BETWEEN 1 AND 128) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_logs_metadata_safe_check') THEN
    ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_metadata_safe_check CHECK (audit_metadata_is_safe(metadata)) NOT VALID;
  END IF;
END
$$;

ALTER TABLE audit_logs VALIDATE CONSTRAINT audit_logs_identity_source_check;
ALTER TABLE audit_logs VALIDATE CONSTRAINT audit_logs_correlation_id_check;
ALTER TABLE audit_logs VALIDATE CONSTRAINT audit_logs_db_role_check;
ALTER TABLE audit_logs VALIDATE CONSTRAINT audit_logs_metadata_safe_check;

-- The authenticated login role is stamped by the database; a caller cannot choose or forge it.
CREATE OR REPLACE FUNCTION audit_logs_integrity_insert()
RETURNS trigger AS $$
BEGIN
  NEW.actor_db_role := session_user::text;
  IF NEW.actor_identity_source IS NULL THEN
    NEW.actor_identity_source := CASE WHEN NEW.actor_user_id IS NOT NULL THEN 'application_asserted' ELSE 'system' END;
  END IF;
  IF NEW.correlation_id IS NULL THEN
    NEW.correlation_id := NULLIF(current_setting('ppms.correlation_id', true), '');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION audit_logs_immutable()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_logs_integrity_insert ON audit_logs;
CREATE TRIGGER audit_logs_integrity_insert
  BEFORE INSERT ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_integrity_insert();

DROP TRIGGER IF EXISTS audit_logs_no_update ON audit_logs;
CREATE TRIGGER audit_logs_no_update
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();

DROP TRIGGER IF EXISTS audit_logs_no_truncate ON audit_logs;
CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION enquiry_forbid_truncate();

REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. appointment_request_confirmations (append-only history)
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS appointment_request_confirmations (
  id uuid PRIMARY KEY,
  appointment_request_id uuid NOT NULL REFERENCES appointment_requests (id) ON DELETE RESTRICT,
  sequence_no integer NOT NULL,
  event_type text NOT NULL,
  from_status text NOT NULL,
  to_status text NOT NULL,
  actor_user_id uuid NOT NULL REFERENCES users (id),
  actor_identity_source text NOT NULL,
  db_role text NOT NULL,
  occurred_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  prior_confirmed_by_user_id uuid REFERENCES users (id),
  prior_confirmed_at timestamptz,
  preferred_date_snapshot date,
  preferred_time_snapshot text,
  correlation_id text,
  CONSTRAINT appointment_request_confirmations_event_check CHECK (event_type IN ('CONFIRMED', 'RECONFIRMED', 'RESCHEDULED', 'CANCELLED')),
  CONSTRAINT appointment_request_confirmations_sequence_check CHECK (sequence_no >= 1),
  CONSTRAINT appointment_request_confirmations_from_status_check CHECK (from_status ~ '^[A-Z_]{1,40}$'),
  CONSTRAINT appointment_request_confirmations_to_status_check CHECK (
    (event_type IN ('CONFIRMED', 'RECONFIRMED') AND to_status = 'CONFIRMED')
    OR (event_type = 'RESCHEDULED' AND to_status = 'RESCHEDULED')
    OR (event_type = 'CANCELLED' AND to_status = 'CANCELLED')
  ),
  CONSTRAINT appointment_request_confirmations_source_check CHECK (actor_identity_source = 'application_asserted'),
  CONSTRAINT appointment_request_confirmations_db_role_check CHECK (char_length(db_role) BETWEEN 1 AND 128),
  CONSTRAINT appointment_request_confirmations_confirmed_at_check CHECK (
    (event_type IN ('CONFIRMED', 'RECONFIRMED') AND confirmed_at IS NOT NULL)
    OR (event_type IN ('RESCHEDULED', 'CANCELLED') AND confirmed_at IS NULL)
  ),
  CONSTRAINT appointment_request_confirmations_prior_check CHECK (
    (prior_confirmed_by_user_id IS NULL) = (prior_confirmed_at IS NULL)
    AND (event_type <> 'RECONFIRMED' OR prior_confirmed_at IS NOT NULL)
    AND (event_type <> 'CONFIRMED' OR prior_confirmed_at IS NULL)
  ),
  CONSTRAINT appointment_request_confirmations_time_snapshot_check CHECK (
    preferred_time_snapshot IS NULL OR preferred_time_snapshot IN ('MORNING', 'AFTERNOON', 'EVENING', 'NO_PREFERENCE')
  ),
  CONSTRAINT appointment_request_confirmations_correlation_check CHECK (correlation_id IS NULL OR correlation_id ~ '^[A-Za-z0-9_.:-]{1,64}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS appointment_request_confirmations_request_seq_uidx
  ON appointment_request_confirmations (appointment_request_id, sequence_no);

-- Rows may be created only from inside another trigger (the history writer below), never by a direct INSERT.
CREATE OR REPLACE FUNCTION appointment_request_confirmations_insert_guard()
RETURNS trigger AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'confirmation history rows are written only by the appointment_requests history trigger';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION appointment_request_confirmations_immutable()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'appointment_request_confirmations is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS appointment_request_confirmations_insert_guard ON appointment_request_confirmations;
CREATE TRIGGER appointment_request_confirmations_insert_guard
  BEFORE INSERT ON appointment_request_confirmations
  FOR EACH ROW EXECUTE FUNCTION appointment_request_confirmations_insert_guard();

DROP TRIGGER IF EXISTS appointment_request_confirmations_no_update ON appointment_request_confirmations;
CREATE TRIGGER appointment_request_confirmations_no_update
  BEFORE UPDATE OR DELETE ON appointment_request_confirmations
  FOR EACH ROW EXECUTE FUNCTION appointment_request_confirmations_immutable();

DROP TRIGGER IF EXISTS appointment_request_confirmations_no_truncate ON appointment_request_confirmations;
CREATE TRIGGER appointment_request_confirmations_no_truncate
  BEFORE TRUNCATE ON appointment_request_confirmations
  FOR EACH STATEMENT EXECUTE FUNCTION enquiry_forbid_truncate();

REVOKE ALL ON appointment_request_confirmations FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. appointment_requests: evidence guard (BEFORE) and history writer (AFTER)
-- ---------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION appointment_requests_confirmation_evidence_guard()
RETURNS trigger AS $$
BEGIN
  IF OLD.confirmed_at IS NOT NULL AND (NEW.confirmed_at IS NULL OR NEW.confirmed_by_user_id IS NULL) THEN
    RAISE EXCEPTION 'confirmation evidence cannot be removed';
  END IF;
  IF (NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at OR NEW.confirmed_by_user_id IS DISTINCT FROM OLD.confirmed_by_user_id)
     AND NEW.status <> 'CONFIRMED' THEN
    RAISE EXCEPTION 'confirmation evidence changes only as part of a confirmation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- SECURITY DEFINER with a fixed search path: the runtime role needs no privilege on the history table and cannot write to it
-- directly. Reschedules and cancellations need an acting user (ppms.actor_user_id, asserted by the caller and validated here
-- as an active PSYCHOLOGIST or SUPER_ADMIN); STAFF is refused until the owner approves STAFF permissions.
CREATE OR REPLACE FUNCTION appointment_requests_confirmation_history()
RETURNS trigger AS $$
DECLARE
  v_event text;
  v_from text;
  v_actor uuid;
  v_seq integer;
  v_prior_by uuid;
  v_prior_at timestamptz;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'CONFIRMED' THEN
      RETURN NULL;
    END IF;
    v_event := 'CONFIRMED';
    v_from := 'CREATED';
  ELSIF NEW.status = 'CONFIRMED'
        AND (OLD.status <> 'CONFIRMED'
             OR NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at
             OR NEW.confirmed_by_user_id IS DISTINCT FROM OLD.confirmed_by_user_id) THEN
    v_from := OLD.status;
    v_prior_by := OLD.confirmed_by_user_id;
    v_prior_at := OLD.confirmed_at;
    IF OLD.confirmed_at IS NOT NULL
       OR EXISTS (SELECT 1 FROM appointment_request_confirmations h
                  WHERE h.appointment_request_id = NEW.id AND h.event_type IN ('CONFIRMED', 'RECONFIRMED')) THEN
      v_event := 'RECONFIRMED';
    ELSE
      v_event := 'CONFIRMED';
    END IF;
  ELSIF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('RESCHEDULED', 'CANCELLED') THEN
    v_from := OLD.status;
    v_event := NEW.status;
  ELSE
    RETURN NULL;
  END IF;

  IF v_event IN ('CONFIRMED', 'RECONFIRMED') THEN
    v_actor := NEW.confirmed_by_user_id;
  ELSE
    v_actor := NULLIF(current_setting('ppms.actor_user_id', true), '')::uuid;
    IF v_actor IS NULL THEN
      RAISE EXCEPTION 'a % needs the acting user (ppms.actor_user_id)', lower(v_event);
    END IF;
    PERFORM enquiry_require_user(v_actor, ARRAY['SUPER_ADMIN', 'PSYCHOLOGIST'], 'appointment request ' || lower(v_event));
  END IF;

  SELECT COALESCE(MAX(sequence_no), 0) + 1 INTO v_seq FROM appointment_request_confirmations WHERE appointment_request_id = NEW.id;

  INSERT INTO appointment_request_confirmations (
    id, appointment_request_id, sequence_no, event_type, from_status, to_status, actor_user_id, actor_identity_source,
    db_role, occurred_at, confirmed_at, prior_confirmed_by_user_id, prior_confirmed_at, preferred_date_snapshot,
    preferred_time_snapshot, correlation_id
  ) VALUES (
    gen_random_uuid(), NEW.id, v_seq, v_event, v_from, NEW.status, v_actor, 'application_asserted',
    session_user::text, now(), CASE WHEN v_event IN ('CONFIRMED', 'RECONFIRMED') THEN NEW.confirmed_at END,
    v_prior_by, v_prior_at, NEW.preferred_date, NEW.preferred_time, NULLIF(current_setting('ppms.correlation_id', true), '')
  );
  RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS appointment_requests_confirmation_evidence_guard ON appointment_requests;
CREATE TRIGGER appointment_requests_confirmation_evidence_guard
  BEFORE UPDATE ON appointment_requests
  FOR EACH ROW EXECUTE FUNCTION appointment_requests_confirmation_evidence_guard();

DROP TRIGGER IF EXISTS appointment_requests_confirmation_history ON appointment_requests;
CREATE TRIGGER appointment_requests_confirmation_history
  AFTER INSERT OR UPDATE ON appointment_requests
  FOR EACH ROW EXECUTE FUNCTION appointment_requests_confirmation_history();
