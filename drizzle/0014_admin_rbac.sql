-- Administrative RBAC (identity owner; applied by the default runners). Idempotent; changes no existing grant.
--  1. role ADMIN and the twelve administrative permissions, with the default grants of src/lib/identity/catalog.ts
--     (granted only when the permission row is created here, so edits made later by a SUPER_ADMIN are never overwritten);
--  2. system_settings: a small key/value table for SUPER_ADMIN-managed operational settings (no secrets).
-- On a fresh database the base roles do not exist yet when this runs; the application seed (seedIdentityCatalog) adds them
-- and the remaining grants. Existing databases get everything from this file.

INSERT INTO roles (id, name, description, created_at)
SELECT gen_random_uuid(), 'ADMIN', 'Operational administration: error investigation, reports, appointment overview, STAFF accounts. No system configuration.', now()
WHERE NOT EXISTS (SELECT 1 FROM roles WHERE name = 'ADMIN');

WITH wanted(name, description) AS (
  VALUES
    ('VIEW_ERRORS', 'View the error log (sanitised summary).'),
    ('RESOLVE_ERRORS', 'Acknowledge, resolve or ignore errors and add resolution notes.'),
    ('VIEW_ERROR_TECHNICAL_DETAILS', 'View stack frames and technical metadata of errors.'),
    ('VIEW_SECURITY_LOGS', 'View security events and the audit log.'),
    ('VIEW_ADMIN_ACTIVITY', 'View the administrative activity history.'),
    ('VIEW_SYSTEM_HEALTH', 'View system health indicators.'),
    ('VIEW_REPORTS', 'View operational reports (counts only).'),
    ('VIEW_ALL_APPOINTMENTS', 'View all appointments with limited patient information.'),
    ('VIEW_MESSAGE_STATUS', 'View message delivery status (no addresses or text).'),
    ('MANAGE_STAFF_ACCOUNTS', 'Create, suspend and reset STAFF accounts.'),
    ('MANAGE_ADMIN_ACCOUNTS', 'Create, suspend and reset ADMIN accounts (SUPER_ADMIN only).'),
    ('VIEW_FRONTDESK_APPOINTMENTS', 'View today''s and upcoming appointments for the front desk.')
), created AS (
  INSERT INTO permissions (id, name, description, is_clinical, created_at)
  SELECT gen_random_uuid(), w.name, w.description, false, now()
  FROM wanted w
  WHERE NOT EXISTS (SELECT 1 FROM permissions p WHERE p.name = w.name)
  RETURNING id, name
), defaults(role_name, permission_name) AS (
  VALUES
    ('SUPER_ADMIN', 'VIEW_ERRORS'), ('SUPER_ADMIN', 'RESOLVE_ERRORS'), ('SUPER_ADMIN', 'VIEW_ERROR_TECHNICAL_DETAILS'),
    ('SUPER_ADMIN', 'VIEW_SECURITY_LOGS'), ('SUPER_ADMIN', 'VIEW_ADMIN_ACTIVITY'), ('SUPER_ADMIN', 'VIEW_SYSTEM_HEALTH'),
    ('SUPER_ADMIN', 'VIEW_REPORTS'), ('SUPER_ADMIN', 'VIEW_ALL_APPOINTMENTS'), ('SUPER_ADMIN', 'VIEW_MESSAGE_STATUS'),
    ('SUPER_ADMIN', 'MANAGE_STAFF_ACCOUNTS'), ('SUPER_ADMIN', 'MANAGE_ADMIN_ACCOUNTS'), ('SUPER_ADMIN', 'VIEW_FRONTDESK_APPOINTMENTS'),
    ('ADMIN', 'VIEW_ERRORS'), ('ADMIN', 'RESOLVE_ERRORS'), ('ADMIN', 'VIEW_SYSTEM_HEALTH'), ('ADMIN', 'VIEW_REPORTS'),
    ('ADMIN', 'VIEW_ALL_APPOINTMENTS'), ('ADMIN', 'VIEW_MESSAGE_STATUS'), ('ADMIN', 'MANAGE_STAFF_ACCOUNTS'),
    ('STAFF', 'VIEW_FRONTDESK_APPOINTMENTS'), ('STAFF', 'VIEW_MESSAGE_STATUS')
)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, c.id
FROM created c
JOIN defaults d ON d.permission_name = c.name
JOIN roles r ON r.name = d.role_name
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS system_settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL,
  updated_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT system_settings_key_check CHECK (key ~ '^[a-z][a-z0-9_]{2,63}$'),
  CONSTRAINT system_settings_value_check CHECK (char_length(value) <= 200)
);
