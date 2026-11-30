-- Down for 0012: restores the 0011 guard (trigger-depth check only). Changes no table, row, trigger, constraint or privilege.
-- WARNING: it re-opens the bypass described in 0012 for any role holding INSERT on the history table.

CREATE OR REPLACE FUNCTION public.appointment_request_confirmations_insert_guard()
RETURNS trigger AS $$
BEGIN
  IF pg_catalog.pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'confirmation history rows are written only by the appointment_requests history trigger';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp;
