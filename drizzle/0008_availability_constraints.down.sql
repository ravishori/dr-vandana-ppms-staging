-- Down: removes only what 0008 added. No data is changed or deleted.

DROP INDEX IF EXISTS availability_exceptions_full_day_uidx;

ALTER TABLE availability_exceptions DROP CONSTRAINT IF EXISTS availability_exceptions_shape_check;
ALTER TABLE appointment_types DROP CONSTRAINT IF EXISTS appointment_types_duration_bounds_check;
ALTER TABLE appointment_types DROP CONSTRAINT IF EXISTS appointment_types_buffer_bounds_check;
ALTER TABLE practice_appointment_settings DROP CONSTRAINT IF EXISTS practice_settings_granularity_bounds_check;
ALTER TABLE practice_appointment_settings DROP CONSTRAINT IF EXISTS practice_settings_advance_bounds_check;
