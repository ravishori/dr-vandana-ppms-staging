-- Centralised operational error log (observability). Safe metadata only: never request bodies, credentials, personal or
-- clinical information (the writer sanitises and allow-lists everything before it reaches this table).
-- One row per distinct error (fingerprint); repeats increment occurrence_count. Resolution fields are the only mutable part.
-- Applied by the default migration runners (identity owner). Idempotent.

CREATE TABLE IF NOT EXISTS error_events (
  id uuid PRIMARY KEY,
  error_uuid uuid NOT NULL,
  correlation_id text NOT NULL,
  fingerprint text NOT NULL,
  environment text NOT NULL,
  component text NOT NULL,
  category text NOT NULL,
  code text NOT NULL,
  severity text NOT NULL,
  message text NOT NULL,
  exception_type text,
  sanitized_stack_trace text,
  route text,
  http_method text,
  http_status integer,
  sanitized_metadata jsonb,
  occurrence_count integer NOT NULL DEFAULT 1,
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  resolved_at timestamptz,
  resolution_status text NOT NULL DEFAULT 'OPEN',
  resolution_note text,
  resolved_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT error_events_severity_check CHECK (severity IN ('DEBUG', 'INFO', 'WARNING', 'ERROR', 'CRITICAL')),
  CONSTRAINT error_events_status_check CHECK (resolution_status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'IGNORED')),
  CONSTRAINT error_events_count_check CHECK (occurrence_count >= 1),
  CONSTRAINT error_events_metadata_check CHECK (sanitized_metadata IS NULL OR jsonb_typeof(sanitized_metadata) = 'object'),
  CONSTRAINT error_events_note_check CHECK (resolution_note IS NULL OR char_length(resolution_note) <= 500),
  CONSTRAINT error_events_resolved_check CHECK ((resolution_status IN ('RESOLVED', 'IGNORED')) = (resolved_at IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS error_events_fingerprint_uidx ON error_events (fingerprint);
CREATE UNIQUE INDEX IF NOT EXISTS error_events_error_uuid_uidx ON error_events (error_uuid);
CREATE INDEX IF NOT EXISTS error_events_correlation_idx ON error_events (correlation_id);
CREATE INDEX IF NOT EXISTS error_events_severity_idx ON error_events (severity, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS error_events_component_idx ON error_events (component, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS error_events_category_idx ON error_events (category, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS error_events_created_idx ON error_events (created_at);
CREATE INDEX IF NOT EXISTS error_events_status_idx ON error_events (resolution_status, last_seen_at DESC);
