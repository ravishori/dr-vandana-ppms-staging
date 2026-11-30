-- Down for 0011_s2a_audit_metadata_identity_hardening: restores the function definitions exactly as 0010 (and, for
-- enquiry_require_user, 0009) created them. It changes no table, row, trigger, constraint or privilege, so it can never
-- discard audit or confirmation-history evidence and needs no guard.
-- WARNING: it removes the hardening (database-derived identity source, recursive metadata guard, fixed search paths).

CREATE OR REPLACE FUNCTION audit_metadata_is_safe(m jsonb)
RETURNS boolean AS $$
  SELECT m IS NULL
         OR jsonb_typeof(m) <> 'object'
         OR NOT EXISTS (
              SELECT 1 FROM jsonb_object_keys(m) AS k
              WHERE k ~* '(password|otp|token|secret|cookie|authorization|recovery|mobile|phone|e-?mail|message|note|full_?name|encryption_?key|api_?key|mfa)'
            );
$$ LANGUAGE sql IMMUTABLE;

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
