-- Down for 0013_error_events: removes the error log table and its indexes. Error history is operational data; export it first if needed.
DROP TABLE IF EXISTS error_events;
