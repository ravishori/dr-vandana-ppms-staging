-- M14 stage S1: availability configuration constraints. No new tables, no new columns.
-- Additive and idempotent: each object is created only if it is absent, so re-running is safe.
-- Compatible with existing data: constraints are added NOT VALID and then VALIDATEd; the tables
-- involved hold no production rows, and every existing fixture/seed value satisfies them.
-- Reverse with 0008_availability_constraints.down.sql.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'availability_exceptions_shape_check') THEN
    ALTER TABLE availability_exceptions
      ADD CONSTRAINT availability_exceptions_shape_check CHECK (
        (kind = 'FULL_DAY_CLOSURE' AND local_date IS NOT NULL)
        OR (kind = 'CUSTOM_AVAILABILITY' AND local_date IS NOT NULL
            AND opens_local IS NOT NULL AND closes_local IS NOT NULL
            AND opens_local < closes_local)
        OR (kind = 'UNAVAILABLE_PERIOD' AND starts_at IS NOT NULL
            AND ends_at IS NOT NULL AND starts_at < ends_at)
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointment_types_duration_bounds_check') THEN
    ALTER TABLE appointment_types
      ADD CONSTRAINT appointment_types_duration_bounds_check
      CHECK (duration_minutes BETWEEN 5 AND 480) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointment_types_buffer_bounds_check') THEN
    ALTER TABLE appointment_types
      ADD CONSTRAINT appointment_types_buffer_bounds_check
      CHECK (buffer_before_minutes <= 240 AND buffer_after_minutes <= 240) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'practice_settings_granularity_bounds_check') THEN
    ALTER TABLE practice_appointment_settings
      ADD CONSTRAINT practice_settings_granularity_bounds_check
      CHECK (slot_granularity_minutes IS NULL OR slot_granularity_minutes BETWEEN 5 AND 120) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'practice_settings_advance_bounds_check') THEN
    ALTER TABLE practice_appointment_settings
      ADD CONSTRAINT practice_settings_advance_bounds_check
      CHECK (maximum_advance_days IS NULL OR maximum_advance_days <= 730) NOT VALID;
  END IF;
END
$$;

ALTER TABLE availability_exceptions VALIDATE CONSTRAINT availability_exceptions_shape_check;
ALTER TABLE appointment_types VALIDATE CONSTRAINT appointment_types_duration_bounds_check;
ALTER TABLE appointment_types VALIDATE CONSTRAINT appointment_types_buffer_bounds_check;
ALTER TABLE practice_appointment_settings VALIDATE CONSTRAINT practice_settings_granularity_bounds_check;
ALTER TABLE practice_appointment_settings VALIDATE CONSTRAINT practice_settings_advance_bounds_check;

-- One full-day closure per psychologist and date.
CREATE UNIQUE INDEX IF NOT EXISTS availability_exceptions_full_day_uidx
  ON availability_exceptions (psychologist_user_id, local_date)
  WHERE kind = 'FULL_DAY_CLOSURE';
