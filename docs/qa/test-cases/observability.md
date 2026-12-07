# Error management and observability test cases (TC-OBS)

| ID | Feature | Scenario | Persona | Type | Automation | Test file | Status | Result | SHA | Date |
|---|---|---|---|---|---|---|---|---|---|---|
| TC-OBS-001 | OBS-001 | Payload redaction: sensitive keys dropped and emails, phones and tokens masked at any depth | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-002 | OBS-001 | Metadata allow-list drops unknown keys and sensitive values | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-003 | OBS-001 | Stack traces keep frames only, relative paths, bounded | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-004 | OBS-001 | Error categories by code; correlation ids accepted only in a safe shape | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-005 | OBS-001 | File log: daily app and error logs in JSON lines | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-006 | OBS-001 | File log: daily and size rotation, retention pruning | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-007 | OBS-001 | File log: 300 concurrent writes give 300 valid lines | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-008 | OBS-001 | File log configuration and safety (flags, production default, unusable directory never throws) | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-009 | OBS-001 | logStructured writes a redacted file line and keeps the console | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-010 | OBS-001 | Reported exception stored with category, correlation id, sanitised stack, HTTP details and allow-listed metadata; exception text never stored | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-011 | OBS-001 | Duplicate aggregation: count, latest correlation id, first and last seen; a recurrence reopens a resolved error | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-012 | OBS-001 | Logging failure resilience: broken or absent database never crashes; file log written independently | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-013 | OBS-001 | Database copy works with file logging off (independent destinations) | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-014 | OBS-001 | Error log access restricted: patients, anonymous callers and psychologists without VIEW_AUDIT_LOGS refused | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-015 | OBS-001 | Error list filters (severity, component, category, status, date, reference text), pagination, wildcard safety | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-016 | OBS-001 | Resolution: status and note saved, audited without the note, notes sanitised, reopening | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-017 | OBS-001 | Retention removes closed errors after 90 days and any after 365 days | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-018 | OBS-001 | Browser capture helpers: noise ignored, per-page cap, fixed generic message, safe ids | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-019 | OBS-001 | Correlation id reuse and replacement in the reporter | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
| TC-OBS-020 | OBS-001 | On real PostgreSQL: concurrent aggregation, filters and retention on the real driver | psychologist.primary | CONCURRENCY | AUTOMATED | src/lib/observability/error-store.pg.test.ts | PLANNED | - | - | - |
| TC-OBS-021 | OBS-001 | Migration 0013 constraints, down and idempotent re-apply on real PostgreSQL | psychologist.primary | DATABASE | AUTOMATED | src/lib/observability/error-store.pg.test.ts | PLANNED | - | - | - |
| TC-OBS-022 | OBS-001 | Concurrent reports in one process are all stored (async-context re-entrancy guard) | psychologist.primary | CONCURRENCY | AUTOMATED | src/lib/observability/observability.test.ts | PLANNED | - | - | - |
