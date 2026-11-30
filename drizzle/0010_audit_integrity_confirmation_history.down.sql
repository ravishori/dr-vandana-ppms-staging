-- Down for 0010_audit_integrity_confirmation_history: removes only what 0010 created.
-- WARNING: this removes the append-only protection of audit_logs and destroys the confirmation history table.
-- To avoid losing evidence it REFUSES to run when either holds data:
--   * appointment_request_confirmations has any row, or
--   * any audit_logs row carries the integrity columns added by 0010 (every audit row written after 0010 does).
-- Consequently it only works on a database that has not recorded confirmations or audit events since 0010 (a fresh or
-- disposable database). To remove 0010 from a database that holds evidence you must first export that evidence under a
-- separately approved plan; this file deliberately offers no override. No script in this repository executes it.

DO $$
DECLARE
  v_has boolean;
BEGIN
  IF to_regclass('public.appointment_request_confirmations') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM appointment_request_confirmations)' INTO v_has;
    IF v_has THEN
      RAISE EXCEPTION 'refusing to drop appointment_request_confirmations: it holds confirmation history';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'audit_logs' AND column_name = 'actor_db_role') THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM audit_logs WHERE actor_db_role IS NOT NULL OR actor_identity_source IS NOT NULL OR correlation_id IS NOT NULL)' INTO v_has;
    IF v_has THEN
      RAISE EXCEPTION 'refusing to drop the audit_logs integrity columns: audit rows already carry them';
    END IF;
  END IF;
END
$$;

DROP TRIGGER IF EXISTS appointment_requests_confirmation_history ON appointment_requests;
DROP TRIGGER IF EXISTS appointment_requests_confirmation_evidence_guard ON appointment_requests;
DROP TRIGGER IF EXISTS appointment_request_confirmations_no_truncate ON appointment_request_confirmations;
DROP TRIGGER IF EXISTS appointment_request_confirmations_no_update ON appointment_request_confirmations;
DROP TRIGGER IF EXISTS appointment_request_confirmations_insert_guard ON appointment_request_confirmations;
DROP TABLE IF EXISTS appointment_request_confirmations;
DROP FUNCTION IF EXISTS appointment_requests_confirmation_history();
DROP FUNCTION IF EXISTS appointment_requests_confirmation_evidence_guard();
DROP FUNCTION IF EXISTS appointment_request_confirmations_immutable();
DROP FUNCTION IF EXISTS appointment_request_confirmations_insert_guard();

DROP TRIGGER IF EXISTS audit_logs_no_truncate ON audit_logs;
DROP TRIGGER IF EXISTS audit_logs_no_update ON audit_logs;
DROP TRIGGER IF EXISTS audit_logs_integrity_insert ON audit_logs;
DROP FUNCTION IF EXISTS audit_logs_immutable();
DROP FUNCTION IF EXISTS audit_logs_integrity_insert();

ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_metadata_safe_check;
ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_db_role_check;
ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_correlation_id_check;
ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_identity_source_check;
DROP FUNCTION IF EXISTS audit_metadata_is_safe(jsonb);
ALTER TABLE audit_logs DROP COLUMN IF EXISTS correlation_id;
ALTER TABLE audit_logs DROP COLUMN IF EXISTS actor_db_role;
ALTER TABLE audit_logs DROP COLUMN IF EXISTS actor_identity_source;
