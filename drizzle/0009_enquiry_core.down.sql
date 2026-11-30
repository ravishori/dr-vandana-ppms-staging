-- Down for 0009_enquiry_core: removes only what 0009 created.
-- WARNING: this DESTROYS all enquiry, appointment-request, activity and key-registry rows. Use on local and
-- staging databases with synthetic data only; never run it against real data without an approved, tested backup.

DROP TRIGGER IF EXISTS enquiry_activities_no_update ON enquiry_activities;
DROP TRIGGER IF EXISTS appointment_requests_confirmation_guard ON appointment_requests;
DROP TABLE IF EXISTS enquiry_activities;
DROP TABLE IF EXISTS appointment_requests;
DROP TABLE IF EXISTS enquiries;
DROP TABLE IF EXISTS data_key_registry;
DROP FUNCTION IF EXISTS enquiry_activities_immutable();
DROP FUNCTION IF EXISTS appointment_requests_confirmation_guard();
