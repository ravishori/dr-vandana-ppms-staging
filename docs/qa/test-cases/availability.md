# Availability test cases (TC-AVL)

| ID | Feature | Scenario | Persona | Type | Automation | Test file | Status | Result | SHA | Date |
|---|---|---|---|---|---|---|---|---|---|---|
| TC-AVL-001 | AVAIL-007 | A booking racing a full-day closure never ends inside the closed day (8 rounds, two real connections) | psychologist.primary, patient.standard | CONCURRENCY | AUTOMATED | src/lib/appointments/availability-admin.pg.test.ts | EXECUTED | PASS | 4e33ab0 | 2026-11-30 |
| TC-AVL-002 | AVAIL-007 | Two saves of the same hours with the same revision: exactly one wins, the other is stale | psychologist.primary | CONCURRENCY | AUTOMATED | src/lib/appointments/availability-admin.pg.test.ts | EXECUTED | PASS | 4e33ab0 | 2026-11-30 |
| TC-AVL-003 | AVAIL-007 | Concurrent identical closures create exactly one row; the other is a duplicate | psychologist.primary | CONCURRENCY | AUTOMATED | src/lib/appointments/availability-admin.pg.test.ts | EXECUTED | PASS | 4e33ab0 | 2026-11-30 |
| TC-AVL-004 | AVAIL-007 | Configuration writes and bookings take the same per-psychologist calendar lock | psychologist.primary, patient.standard | CONCURRENCY | AUTOMATED | src/lib/appointments/availability-admin.pg.test.ts | EXECUTED | PASS | 4e33ab0 | 2026-11-30 |
| TC-AVL-005 | AVAIL-007 | A failed audit write rolls the whole configuration change back | psychologist.primary | DATABASE | AUTOMATED | src/lib/appointments/availability-admin.pg.test.ts | EXECUTED | PASS | 4e33ab0 | 2026-11-30 |
| TC-AVL-006 | AVAIL-007 | A preview taken before a concurrent booking is refused as stale at save time | psychologist.primary, patient.standard | CONCURRENCY | AUTOMATED | src/lib/appointments/availability-admin.pg.test.ts | EXECUTED | PASS | 4e33ab0 | 2026-11-30 |
| TC-AVL-007 | AVAIL-007 | Stored settings revisions advance through the service | psychologist.primary | DATABASE | AUTOMATED | src/lib/appointments/availability-admin.pg.test.ts | EXECUTED | PASS | 4e33ab0 | 2026-11-30 |
