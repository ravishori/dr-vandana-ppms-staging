-- S2-A final remediation F-1 (follows 0011; owner scope `enquiry`, applied only with MIGRATE_ENQUIRY=true).
-- The confirmation-history INSERT guard relied on pg_trigger_depth() >= 2 alone. A role holding INSERT on the history table
-- could create its own trigger (on a temporary table, or on a table in a schema it may create in) and insert from inside it,
-- reaching depth 2. The guard now ALSO requires that the executing role (current_user) is the owner of the history writer
-- function appointment_requests_confirmation_history(). Inside that SECURITY DEFINER function the executing role is its owner;
-- inside any trigger an attacker creates it is the attacker (or whoever the attacker's function runs as), never the owner.
-- Limits: an owner or superuser is trusted by design (and if a deployment uses ONE role as migration owner and application
-- role, that role can still write history; that is the S2-B role separation, DEC-020). No role is granted INSERT here.
-- The whole migration is one DO statement, so it is applied all-or-nothing by every client.

DO $mig$
BEGIN
  IF to_regprocedure('public.appointment_request_confirmations_insert_guard()') IS NULL
     OR to_regprocedure('public.appointment_requests_confirmation_history()') IS NULL
     OR to_regprocedure('public.audit_metadata_is_safe(jsonb)') IS NULL
     OR (SELECT p.proconfig FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.audit_metadata_is_safe(jsonb)')) IS NULL THEN
    RAISE EXCEPTION '0012 requires migrations 0010 and 0011 to be applied first';
  END IF;

  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.appointment_request_confirmations_insert_guard()
RETURNS trigger AS $$
BEGIN
  IF pg_catalog.pg_trigger_depth() < 2
     OR NOT EXISTS (
          SELECT 1 FROM pg_catalog.pg_proc p
          WHERE p.oid = 'public.appointment_requests_confirmation_history()'::pg_catalog.regprocedure
            AND pg_catalog.pg_get_userbyid(p.proowner) OPERATOR(pg_catalog.=) current_user
        ) THEN
    RAISE EXCEPTION 'confirmation history rows are written only by the appointment_requests history trigger';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp;
  $fn$;
END
$mig$;
