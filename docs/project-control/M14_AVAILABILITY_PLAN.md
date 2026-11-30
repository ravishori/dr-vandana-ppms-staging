# M14 – Availability management: technical implementation plan

Status: **APPROVED by the owner (six decisions in section 7 approved as proposed, plus mandatory safeguards A-C in section 3.8).** Implementation proceeds one stage at a time; S1 is first. Baseline: branch `integration/ppms-phase1`, commit `f71eefd`, clean tree.
Constraints: zero cost, local development and synthetic data only, no production changes, existing architecture and decisions kept (DEC-001..011), no security control or test weakened.

## 1. What already exists (audited in source, not assumed)
| Area | Existing implementation | Evidence |
|---|---|---|
| Tables | `appointment_types` (duration, buffer before/after, active), `practice_appointment_settings` (timezone, slot granularity, minimum notice, maximum advance days, cancellation notice), `practice_hours` (one row per psychologist and weekday, `opens_local < closes_local`), `practice_hour_breaks`, `availability_exceptions` (`FULL_DAY_CLOSURE`, `CUSTOM_AVAILABILITY`, `UNAVAILABLE_PERIOD`), `appointments` with `occupied_starts_at/ends_at` | `drizzle/0003_appointment_engine.sql`, `src/lib/appointments/schema.ts` |
| Slot engine | Pure functions `resolvePracticeWindows`, `generateSlots`, `isExactSlot`; order of rules: full-day closure, else custom availability replaces weekday hours, else weekday hours minus breaks, then unavailable periods subtracted; half-open intervals `[start,end)`; buffers, minimum notice, maximum advance, granularity | `src/lib/appointments/availability.ts` (627 lines) |
| Concurrency | Per-psychologist transaction advisory lock (`lockPsychologistCalendar`), overlap check on the occupied range inside the booking transaction, DB exclusion constraint `appointments_blocking_occupied_excl` (btree_gist) for active statuses, idempotency keys, optimistic `version` on appointments | `lock.ts`, `booking.ts`, migration `0003` |
| Time zone | Fixed `Asia/Kolkata`: DB CHECKs on settings and appointments, `PRACTICE_TIMEZONE` constant, `zonedCivilToUtc` helpers. India has no DST | `constants.ts`, `timezone.ts` |
| Patient UI | `/patient/appointments/new` (type, date, "Show available times", request) and reschedule slots | `src/app/patient/appointments/new/page.tsx` |
| Tests | `availability.test.ts`, `availability.db.test.ts`, `booking.test.ts`, `booking.concurrency.test.ts`, `timezone.test.ts`, `state-machine.test.ts` | `src/lib/appointments/*.test.ts` |

## 2. What is missing (the real M14 scope)
1. **No write path.** Hours, breaks, exceptions, booking rules and appointment types can only be created by the test seed (`seed.ts`, "not a production policy"). Production has no hours configured, so no slot can ever be offered until a psychologist can configure them.
2. **No validation layer** for configuration (the DB only checks `opens < closes` and positive numbers). Not enforced anywhere: breaks inside working hours, non-overlapping breaks, exception shape (a full-day closure needs a date; a custom day needs times; an unavailable period needs `starts < ends`), sane limits.
3. **No psychologist interface** and no navigation entry for availability.
4. **No impact check:** closing a date or narrowing hours can silently leave existing active appointments outside the working windows.
5. **No audit trail** for configuration changes (appointment actions are audited; configuration is not).
6. **Configuration edits are not serialised with booking** (they do not exist yet). They must use the same calendar lock.
7. **Patient interface gaps:** no "not configured / no times" explanation, no limit of the date picker to the booking window, no "next available day" helper.

## 3. Proposed design

### 3.1 Database and migration strategy
**No new tables.** One small additive migration, `0008_availability_constraints.sql`, with a `0008_availability_constraints.down.sql`:
- `CHECK` on `availability_exceptions` shape: `FULL_DAY_CLOSURE` ⇒ `local_date` set, times null; `CUSTOM_AVAILABILITY` ⇒ `local_date` set and `opens_local < closes_local`; `UNAVAILABLE_PERIOD` ⇒ `starts_at < ends_at`. Added `NOT VALID` then validated (tables are empty everywhere, so this cannot fail on existing data).
- Partial unique index: one `FULL_DAY_CLOSURE` per psychologist and date.
- Reasonable value bounds as CHECKs (duration 5-480 minutes, buffers 0-240, granularity 5-120, advance days ≤ 730).
- Break-within-hours and break-overlap cannot be a plain CHECK (cross-row); they are enforced in the service inside the locked transaction and tested. A trigger was considered and rejected as harder to test and reverse.
- Concurrency does **not** need a new column: configuration writes take `lockPsychologistCalendar`, the booking transaction already takes it before reading configuration, so a booking sees either the old or the new configuration in full. For two-tab edit conflicts the UI sends `updated_at` as an optimistic token (no schema change).
- Execution evidence will be recorded in `DATABASE_STATUS.md`: PGlite on every test run; disposable local PostgreSQL 18.6 via `migrate-local`; never Neon or production. The migration list in the repository, the `down` file, `migrate-local` and the schema verification are all updated together.
- Pre-existing risk, already mitigated: migration `0003` creates the exclusion constraint inside a `DO` block that swallows errors (`RAISE NOTICE`), but `src/lib/identity/schema-verification.ts` already requires `btree_gist` and `appointments_blocking_occupied_excl`. Stage 1 re-confirms this on the disposable local PostgreSQL and adds the new constraints to the same verification.

### 3.2 Domain service `src/lib/appointments/availability-admin.ts` (backend)
Every function takes `(ctx, principal, input)` and starts with `authorizePracticePsychologist` (role + `MANAGE_APPOINTMENT_SETTINGS`); every query is scoped to `principal.userId`; patients and anonymous callers are refused.
- `getAvailabilityConfig`: weekly hours with breaks, exceptions in the booking window, booking rules, appointment types.
- `saveWeeklyHours(day, opens, closes, active, breaks[])`: validates (`HH:MM`, opens < closes, breaks sorted, inside hours, non-overlapping, at most 6 breaks), replaces that day's row and breaks in one transaction under the calendar lock. One window per weekday plus breaks represents a split shift (existing unique index kept).
- `addException` / `removeException`: closures (holidays, leave), custom-hours days, unavailable periods; dates in the past are refused; at most 2 years ahead; at most 366 stored exceptions.
- `saveBookingRules`: granularity, minimum notice, maximum advance, cancellation notice.
- `saveAppointmentType` / `setAppointmentTypeActive`: name, description, duration, buffers (deactivate instead of delete, because appointments reference types with `restrict`).
- **Impact preview** `previewAvailabilityImpact(change)`: lists active appointments (`PENDING`, `CONFIRMED`, `RESCHEDULE_REQUESTED`) that would fall outside the new windows. Saving such a change requires `acknowledgeConflicts: true`; **appointments are never changed or cancelled automatically** (the psychologist handles them through the existing lifecycle).
- Audit: new `audit_logs` actions `AVAILABILITY_HOURS_UPDATED`, `AVAILABILITY_EXCEPTION_ADDED/REMOVED`, `AVAILABILITY_RULES_UPDATED`, `APPOINTMENT_TYPE_UPDATED` (metadata contains no patient data).
- Validation uses zod (already a dependency); user-facing messages are fixed safe strings.
- No holiday calendar is built in (zero cost and nothing to maintain); closures are entered manually. An optional "common holidays" helper is deferred.

### 3.3 Slot generation and time zones
Engine unchanged except what tests prove necessary. Rules stay as documented in `availability.ts`. All local times are `Asia/Kolkata`; boundary tests cover midnight dates, a break at the end of the day, slots touching closing time (half-open), buffers across a break, granularity that does not divide the window, and a custom day that overrides weekday breaks. Multi-time-zone support is out of scope (DB CHECKs fix the zone); proposed decision DEC-012.

### 3.4 Psychologist interface (frontend)
New route `/psychologist/practice/availability` behind `requireAuthorizedPracticeSession()`, plus a nav link "Availability". Sections: weekly hours and breaks (7-day form), dates off and custom days (list, add, remove), booking rules, appointment types. Server Actions in `src/app/psychologist/practice/availability/actions.ts`, each calling the service; progressive-enhancement forms, fixed safe error messages, a confirmation step that shows the impact preview before saving a conflicting change. No client-side-only checks.

### 3.5 Patient-facing booking
Keep the existing flow. Add: clear "no times are configured / none in this period" messages, `min`/`max` on the date input from the booking window, a "next available days" helper (first N dates with at least one slot, computed server-side), and the IST label. Patients still never see configuration, only slots.

### 3.6 Double-booking and concurrency
Unchanged guarantees: advisory lock, overlap check, exclusion constraint, idempotency, versions. New: configuration writes take the same lock. Tests: (a) deterministic PGlite tests for validation, impact preview and booking-after-edit; (b) real-PostgreSQL tests (`*.pg.test.ts` pattern, guarded to a disposable local database via `APPOINTMENT_PG_URL`) for two concurrent bookings of one slot and a booking racing a closure edit (exactly one wins or the booking sees the new configuration, never a booking inside a closed window).

### 3.7 Authorization and validation matrix
Psychologist: full access to own configuration. Patient, anonymous, other roles: refused at the service layer (not only by UI or middleware). Another psychologist's data cannot be addressed because no id is accepted from the client (scoped by session). Inputs: zod schemas, fixed enumerations, size limits.

### 3.8 Mandatory safeguards (owner-added, binding on S2-S6)
**A. Conflict revalidation.** The impact preview is informational only. A save that affects existing active appointments (`PENDING`, `CONFIRMED`, `RESCHEDULE_REQUESTED`) runs in one database transaction that (1) acquires `lockPsychologistCalendar`, (2) recomputes the conflict set against the new configuration, (3) compares it with the conflict set the user acknowledged (the request carries an acknowledgement token = hash of the sorted conflicting appointment ids plus the configuration `updated_at`), and (4) if the set differs in any way, aborts without writing and returns the fresh set so the user must acknowledge again. The earlier preview is never trusted.
**B. Transactional auditing.** The configuration write and its `audit_logs` row are inserted in the same transaction; if the audit insert fails, the transaction rolls back and nothing changes. Tested by forcing the audit insert to fail and asserting the configuration is unchanged. Audit metadata contains no patient data.
**C. Appointment-type integrity.** Changing duration or buffers (or deactivating a type) is checked against existing active appointments of that type: stored appointments keep their own `starts_at/ends_at/occupied_*` values and are never rewritten or invalidated; the change applies only to future bookings. If the new values would make an existing appointment inconsistent with the type (for example a shorter duration than its booked length, or overlapping occupied ranges with a neighbour once re-derived for a reschedule), the response lists them and requires acknowledgement, revalidated inside the locked transaction exactly as in A. Rescheduling an existing appointment re-derives its range from the type at that time and is checked by the existing overlap guard.

## 4. Stages (each ends with targeted tests, documentation update and a local commit; push only to `staging`)
| Stage | Work | Exit evidence |
|---|---|---|
| S1 (DONE at `ddb912b`) | Migration `0008` + down + `migrate-local` + schema verification (new constraints and index required, constraints must be validated, not `NOT VALID`) | PGlite and disposable PostgreSQL migrate; down tested; verification fails when a constraint or the index is missing; `DATABASE_STATUS.md` updated |
| S2 | `availability-admin.ts`, validation, audit actions, impact preview - **DONE at `6f70b2d`** | 17 tests incl. authorization matrix, isolation, boundaries, staleness, audit rollback, type integrity |
| S3 | Psychologist UI and Server Actions, nav link - **DONE at `aae6d8f`** | 15 form-layer tests, 14 browser checks, screenshots in `evidence/m14-s3/` |
| S4 | Patient UX additions - **DONE: code `0cfc0de`** (feature commit `dfd7818`, follow-up fix `0cfc0de`) | 17 view tests, 14 browser/keyboard/accessibility checks, screenshots in `evidence/m14-s4/` |
| S5 | Real-PostgreSQL concurrency tests on a disposable cluster - **DONE at `4e33ab0`** | 7 tests on two real connections, 3 consecutive passes, 4 mutation checks (`TESTING_QA_STATUS.md`) |
| S6 | Full quality gates - **DONE** (results recorded at `568d8c5` and `50b77c1`) | gate results with exact SHA in `TESTING_QA_STATUS.md` |

### 4.1 S2 deviations and deferrals (recorded honestly)
- The two-tab edit token based on `updated_at` (section 3.2) is deferred to S3, where the form that carries it exists.
- The acknowledgement token is a SHA-256 over the caller id, the exact change, and the conflicting appointments (id, kind, status, times, version); it is acknowledgement, not authentication.
- Conflict detection compares each active appointment's stored range with the proposed working windows (introduced conflicts only) and, for type changes, stored length, buffers and active flag. A pending reschedule proposal's proposed range is not considered.
- No per-user rate limit on configuration writes yet (low risk: authenticated single psychologist); candidate for S3.
- A booking-versus-configuration race is tested serialised on PGlite's one connection; real concurrent connections are stage S5.

### 4.2 S3 review notes
- **Pending reschedule proposals (reviewed against the code):** `acceptRescheduleAppointment` re-validates the proposed slot against the *current* configuration when the psychologist accepts it, so a proposal that no longer fits fails safely at acceptance with the standard "time no longer available" message; before S3 the psychologist was simply not warned. S3 closes that gap: the conflict computation now also checks each pending proposal's proposed range and reports `PROPOSED_TIME_OUTSIDE_WORKING_WINDOWS`, requiring acknowledgement. The proposal itself is never modified.
- **Rate limiting (assessed against the existing architecture):** the identity context already carries a limiter (`ctx.rateLimit.consume(key, max, windowMs)`) that is in-memory outside production and the fail-closed Upstash store in production builds; lifecycle and booking already use per-user and per-IP keys. S3 reuses it unchanged: 60 writes and 120 previews per 15 minutes, each per user and per IP, consumed after authorization so refused callers cannot exhaust a legitimate user's budget. Trade-off: the per-IP key can throttle several users behind one office address.
- **Optimistic concurrency:** each weekly-hours row, the booking-rules row and each appointment type expose their `updated_at` as a revision; the form carries it as `expectedRevision`; a mismatch under the calendar lock returns the fixed "changed elsewhere" message. Double submission is covered by the same mechanism (the second submit carries a stale revision) and by duplicate-entry checks for exceptions and type names.
- **Known limits:** a booking racing a configuration change on two real connections is untested (S5); the first five browser checks preceded a UI fix and were not repeated; no screen-reader pass.

### 4.3 S4 review notes
- The booking page now asks the server for a **booking view** (types with their allowed date range, an IST label, an explicit not-configured state) and for **slots with a reason when empty** (too soon, too far, closed, fully booked); a server-computed next-available-days list scans at most 60 days inside the window. None of this is trusted at submission: `requestAppointment` still recomputes under the calendar lock.
- A refused request keeps its idempotency key bound to that time (verified), so the form issues a fresh key after every refusal; an in-flight double click is stopped by a submission guard, and a network retry of the same request reuses the key and is replayed by the server.
- Real simultaneous bookings on two PostgreSQL connections are now covered by the existing `booking.pg` and `lifecycle.pg` tests, which ran locally for the first time once the destructive-test guard existed (6 passed on PostgreSQL 18.6). Configuration-versus-booking races on real connections remain stage S5.

## 5. Dependencies
Features AUTH-001, AUTH-012, APPT-002, APPT-003, APPT-004; decisions DEC-001, DEC-007, DEC-011; tooling `migrate-local`, `docs-governance`; a local PostgreSQL for S5. No external service.

## 6. Risks
Existing appointments versus configuration changes (mitigated by impact preview, never auto-cancel); silent exclusion-constraint failure (already caught by schema verification; re-confirmed in stage 1); large UI surface (kept as plain server-rendered forms); configuration lockout if a bad weekly schedule hides all slots (the page shows the next-available helper and a "no bookable times" warning).

## 7. Decisions requested from the owner
1. One working window per weekday plus breaks (no multiple windows per day). 2. No built-in holiday calendar; manual closures only. 3. Never auto-cancel appointments when availability shrinks; warn and require acknowledgement. 4. Appointment-type management (duration and buffers) is part of M14. 5. Fixed `Asia/Kolkata` (DEC-012 proposed). 6. Migration `0008` limited to constraints and an index, no new tables.
