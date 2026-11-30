-- S2-A targeted hardening (follows 0010; owner scope `enquiry`, applied only with MIGRATE_ENQUIRY=true).
-- Migrations 0001-0010 are not edited. Every statement is CREATE OR REPLACE, so re-running is safe and no data is touched.
--
-- A. audit_logs.actor_identity_source is DERIVED by the database and never trusted from the caller:
--      actor_user_id present -> 'application_asserted' (the user is named by the application; PostgreSQL did not authenticate it)
--      actor_user_id absent  -> 'system'
--    A caller that supplies a different value is refused (the attempt is not silently rewritten). 'database_session' stays in
--    the 0010 CHECK for compatibility but no code path issues it. actor_db_role is still stamped from session_user.
-- B. audit_metadata_is_safe() inspects object keys at EVERY depth (objects, arrays, arrays of arrays) with a structural JSON
--    path traversal, not a text scan, and also rejects the exact keys `code` and `session` that the application strips.
-- C. Every S2-A function now has a fixed search_path of pg_catalog, pg_temp ('public' is not searched) and refers to tables
--    and helpers by schema-qualified name, so objects created in `public` or any other schema cannot shadow what the
--    SECURITY DEFINER history writer (or the guards) call. enquiry_require_user (0009) is replaced with the same body,
--    schema-qualified and with the same fixed search_path, because the history writer calls it.
--
-- Not changed: privileges, owners, triggers, tables, constraints, and the append-only behaviour.
--
-- ATOMICITY: the whole migration is ONE statement (a single DO block), so every client applies it all-or-nothing: the migration
-- runners (one call per file), `psql -f` (which would otherwise commit statement by statement) and pooled connections. The
-- safety checks run before any other function is replaced; if one fails nothing at all is changed. No explicit BEGIN/COMMIT is
-- used because a failed explicit transaction would leave a pooled connection in an aborted state.

DO $mig$
BEGIN
  IF to_regclass('public.audit_logs') IS NULL
     OR to_regclass('public.appointment_request_confirmations') IS NULL
     OR to_regprocedure('public.audit_logs_integrity_insert()') IS NULL THEN
    RAISE EXCEPTION '0011 requires migration 0010 to be applied first';
  END IF;

  -- the stricter metadata guard first, then the check of existing rows with it, before anything else changes
  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.audit_metadata_is_safe(m jsonb)
RETURNS boolean AS $$
  SELECT m IS NULL
         OR NOT EXISTS (
              SELECT 1
              FROM pg_catalog.jsonb_path_query(m, 'strict $.**') AS v(node)
              CROSS JOIN LATERAL pg_catalog.jsonb_object_keys(
                CASE WHEN pg_catalog.jsonb_typeof(v.node) = 'object' THEN v.node ELSE '{}'::pg_catalog.jsonb END
              ) AS k(key)
              WHERE k.key OPERATOR(pg_catalog.~*) '(password|otp|token|secret|cookie|authorization|recovery|mobile|phone|e-?mail|message|note|full_?name|encryption_?key|api_?key|mfa)'
                 OR pg_catalog.lower(k.key) OPERATOR(pg_catalog.=) ANY (ARRAY['code', 'session'])
            );
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp;
  $fn$;
  IF EXISTS (SELECT 1 FROM public.audit_logs WHERE NOT public.audit_metadata_is_safe(metadata)) THEN
    RAISE EXCEPTION 'existing audit_logs rows hold nested sensitive metadata keys; stop and prepare an approved review plan (no rows were changed)';
  END IF;

  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.audit_logs_integrity_insert()
RETURNS trigger AS $$
DECLARE
  v_source text;
BEGIN
  v_source := CASE WHEN NEW.actor_user_id IS NOT NULL THEN 'application_asserted' ELSE 'system' END;
  IF NEW.actor_identity_source IS NOT NULL AND NEW.actor_identity_source IS DISTINCT FROM v_source THEN
    RAISE EXCEPTION 'audit_logs.actor_identity_source is derived by the database and cannot be supplied';
  END IF;
  NEW.actor_identity_source := v_source;
  -- refuse unsafe metadata here as well, so the error carries no row detail (a CHECK failure prints the failing row)
  IF NOT public.audit_metadata_is_safe(NEW.metadata) THEN
    RAISE EXCEPTION 'audit_logs.metadata contains a sensitive key (audit_logs_metadata_safe_check)';
  END IF;
  NEW.actor_db_role := session_user::text;
  IF NEW.correlation_id IS NULL THEN
    NEW.correlation_id := NULLIF(pg_catalog.current_setting('ppms.correlation_id', true), '');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp;
  $fn$;

  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.audit_logs_immutable()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp;
  $fn$;

  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.appointment_request_confirmations_insert_guard()
RETURNS trigger AS $$
BEGIN
  IF pg_catalog.pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'confirmation history rows are written only by the appointment_requests history trigger';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp;
  $fn$;

  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.appointment_request_confirmations_immutable()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'appointment_request_confirmations is append-only';
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp;
  $fn$;

  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.appointment_requests_confirmation_evidence_guard()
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
$$ LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp;
  $fn$;

  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.enquiry_require_user(p_user uuid, p_roles text[], p_what text)
RETURNS void AS $$
BEGIN
  PERFORM 1
  FROM public.users u
  JOIN public.user_roles ur ON ur.user_id = u.id
  JOIN public.roles r ON r.id = ur.role_id
  WHERE u.id = p_user AND u.status = 'ACTIVE' AND r.name = ANY (p_roles)
  FOR SHARE OF u, ur;
  IF NOT FOUND THEN
    RAISE EXCEPTION '% requires an active user with an authorised role', p_what;
  END IF;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp;
  $fn$;

  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.appointment_requests_confirmation_history()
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
       OR EXISTS (SELECT 1 FROM public.appointment_request_confirmations h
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
    v_actor := NULLIF(pg_catalog.current_setting('ppms.actor_user_id', true), '')::uuid;
    IF v_actor IS NULL THEN
      RAISE EXCEPTION 'a % needs the acting user (ppms.actor_user_id)', pg_catalog.lower(v_event);
    END IF;
    PERFORM public.enquiry_require_user(v_actor, ARRAY['SUPER_ADMIN', 'PSYCHOLOGIST'], 'appointment request ' OPERATOR(pg_catalog.||) pg_catalog.lower(v_event));
  END IF;

  SELECT COALESCE(pg_catalog.max(sequence_no), 0) + 1 INTO v_seq
  FROM public.appointment_request_confirmations WHERE appointment_request_id = NEW.id;

  INSERT INTO public.appointment_request_confirmations (
    id, appointment_request_id, sequence_no, event_type, from_status, to_status, actor_user_id, actor_identity_source,
    db_role, occurred_at, confirmed_at, prior_confirmed_by_user_id, prior_confirmed_at, preferred_date_snapshot,
    preferred_time_snapshot, correlation_id
  ) VALUES (
    pg_catalog.gen_random_uuid(), NEW.id, v_seq, v_event, v_from, NEW.status, v_actor, 'application_asserted',
    session_user::text, pg_catalog.now(), CASE WHEN v_event IN ('CONFIRMED', 'RECONFIRMED') THEN NEW.confirmed_at END,
    v_prior_by, v_prior_at, NEW.preferred_date, NEW.preferred_time, NULLIF(pg_catalog.current_setting('ppms.correlation_id', true), '')
  );
  RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;
  $fn$;
END
$mig$;
