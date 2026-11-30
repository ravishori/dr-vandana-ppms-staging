-- Down for 0009_enquiry_core: removes only what 0009 created.
-- WARNING: this DESTROYS all enquiry, appointment-request, activity and key-registry rows. Use on local and
-- staging databases with synthetic data only; never run it against real data without an approved, tested backup.
-- No script in this repository executes down files; it must be run by hand, deliberately.

DROP TRIGGER IF EXISTS enquiry_activities_no_truncate ON enquiry_activities;
DROP TRIGGER IF EXISTS enquiries_no_truncate ON enquiries;
DROP TRIGGER IF EXISTS appointment_requests_no_truncate ON appointment_requests;
DROP TRIGGER IF EXISTS enquiry_activities_no_update ON enquiry_activities;
DROP TRIGGER IF EXISTS enquiry_activities_actor_guard ON enquiry_activities;
DROP TRIGGER IF EXISTS appointment_requests_confirmation_guard ON appointment_requests;
DROP TRIGGER IF EXISTS appointment_requests_guard ON appointment_requests;
DROP TRIGGER IF EXISTS enquiries_guard ON enquiries;
DROP TABLE IF EXISTS enquiry_activities;
DROP TABLE IF EXISTS appointment_requests;
DROP TABLE IF EXISTS enquiries;
DROP TABLE IF EXISTS data_key_registry;
DROP FUNCTION IF EXISTS enquiry_activity_redact_note(uuid, uuid);
DROP FUNCTION IF EXISTS enquiry_forbid_truncate();
DROP FUNCTION IF EXISTS enquiry_activities_immutable();
DROP FUNCTION IF EXISTS enquiry_activities_actor_guard();
DROP FUNCTION IF EXISTS appointment_requests_confirmation_guard();
DROP FUNCTION IF EXISTS enquiry_record_guard();
DROP FUNCTION IF EXISTS enquiry_transition_allowed(text, text, text);
DROP FUNCTION IF EXISTS enquiry_require_user(uuid, text[], text);
