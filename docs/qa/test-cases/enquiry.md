# Enquiry modules A and B test cases (TC-ENQ)

Source: `docs/project-control/ENQUIRY_MODULES_AB_TECHNICAL_DESIGN.md` section 10. **TC-ENQ-001..043 are the acceptance cases for the finished modules: every one is PLANNED because the enquiry functionality (forms, portal, notifications, retention) is not implemented and nothing in it has been run. TC-ENQ-044 and above record Stage 1 only (encryption utility, key configuration and migration 0009); they cover the database foundation, not the user-facing features.**

Stage 1 partially covers planned cases 016, 017, 019, 033 and 034 at utility and database level (see 044-057); those acceptance cases stay PLANNED until the behaviour exists end to end (for example, 019 needs real application startup wiring).

| ID | Feature | Scenario | Persona | Type | Automation | Test file | Status | Result | SHA | Date |
|---|---|---|---|---|---|---|---|---|---|---|
| TC-ENQ-001 | ENQ-FUNC | Enquiry submits and returns a reference | public.anonymous | FUNCTIONAL | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-002 | ENQ-FUNC | Appointment request submits and returns a reference | public.anonymous | FUNCTIONAL | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-003 | ENQ-FUNC | Required, conditional (guardian) and option validation rejects bad input | public.anonymous | FUNCTIONAL | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-004 | ENQ-FUNC | Invalid mobile number and invalid email are rejected | public.anonymous | FUNCTIONAL | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-005 | ENQ-FUNC | Duplicate and replayed submissions create one record and one notification | public.anonymous | FUNCTIONAL | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-006 | ENQ-FUNC | Honeypot and rate limit refuse abusive submissions | public.anonymous | FUNCTIONAL | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-007 | ENQ-FUNC | A request is never CONFIRMED at submission | public.anonymous | FUNCTIONAL | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-008 | ENQ-AUTHZ | Anonymous access is blocked on every portal route, Server Action and RSC payload | public.anonymous | AUTHORIZATION | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-009 | ENQ-AUTHZ | Patient access is blocked on every portal enquiry route and action | patient.standard | AUTHORIZATION | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-010 | ENQ-AUTHZ | STAFF cannot confirm a request | portal.staff | AUTHORIZATION | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-011 | ENQ-AUTHZ | STAFF cannot view audit, delete, or reach PPMS data | portal.staff | AUTHORIZATION | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-012 | ENQ-AUTHZ | Role matrix verified cell by cell | portal.staff, portal.administrator, psychologist.primary | AUTHORIZATION | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-013 | ENQ-AUTHZ | Reference IDs cannot be enumerated or looked up publicly | public.anonymous | AUTHORIZATION | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-014 | ENQ-MFA | With mode required no portal role reaches enquiry data without a verified second factor | portal.staff, portal.administrator | MFA | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-015 | ENQ-MFA | Mode password_only is refused at startup in production-like builds when the feature is enabled | portal.administrator | MFA | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-016 | ENQ-DATA | No plaintext personal field in any table or dump (scan test) | - | DATA_PROTECTION | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-017 | ENQ-DATA | Ciphertext is bound to record and column (tamper tests) | - | DATA_PROTECTION | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-018 | ENQ-DATA | Keys are absent from logs, errors, responses and Git | - | DATA_PROTECTION | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-019 | ENQ-DATA | Startup refuses missing or weak keys | - | DATA_PROTECTION | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-020 | ENQ-LIFE | Key rotation including an interrupted and resumed re-encryption | portal.administrator | LIFECYCLE | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-021 | ENQ-LIFE | Retention dry-run and run on synthetic data | portal.administrator | LIFECYCLE | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-022 | ENQ-LIFE | A legal hold is respected | portal.administrator | LIFECYCLE | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-023 | ENQ-LIFE | Deletion is verified and audit entries are present | portal.administrator | LIFECYCLE | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-024 | ENQ-SAFE | Stored-XSS payloads render inert | public.anonymous | INPUT_SAFETY | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-025 | ENQ-SAFE | SQL-like input is harmless | public.anonymous | INPUT_SAFETY | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-026 | ENQ-SAFE | Length limits are enforced | public.anonymous | INPUT_SAFETY | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-027 | ENQ-SAFE | ID and card-number patterns are rejected | public.anonymous | INPUT_SAFETY | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-028 | ENQ-SAFE | URLs in free text are rejected | public.anonymous | INPUT_SAFETY | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-029 | ENQ-NOTIFY | Admin email contains only reference, kind, time and a login link | portal.administrator | NOTIFICATION | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-030 | ENQ-NOTIFY | Client email is sent only when an email was given and contains no details | public.anonymous | NOTIFICATION | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-031 | ENQ-NOTIFY | Failed email is retried and flagged in the portal | portal.administrator | NOTIFICATION | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-032 | ENQ-NOTIFY | Submission succeeds when email delivery fails | public.anonymous | NOTIFICATION | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-033 | ENQ-DB | Migrations apply, verify, reverse and re-apply on PGlite and a disposable PostgreSQL | - | DATABASE | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-034 | ENQ-DB | Schema verification fails closed when a constraint or index is missing | - | DATABASE | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-035 | ENQ-CONC | Concurrent identical submissions create exactly one record | public.anonymous | CONCURRENCY | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-036 | ENQ-CONC | Concurrent status changes are resolved by version or lock | portal.administrator | CONCURRENCY | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-037 | ENQ-BROWSER | Playwright flows pass on mobile and desktop | public.anonymous | BROWSER | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-038 | ENQ-BROWSER | axe-core reports no serious violations on both forms and the portal list | public.anonymous, portal.administrator | BROWSER | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-039 | ENQ-BROWSER | Keyboard-only completion of both forms | public.anonymous | BROWSER | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-040 | ENQ-BROWSER | Submission and list timings are recorded | public.anonymous | BROWSER | PLANNED | - | PLANNED | - | - | - |
| TC-ENQ-041 | ENQ-BACKUP | Local backup-and-restore drill passes with decryption verified | - | BACKUP | MANUAL | - | PLANNED | - | - | - |
| TC-ENQ-042 | ENQ-RELEASE | All gates of the specification pass, privacy policy approved, legal review recorded | owner | RELEASE | MANUAL | - | PLANNED | - | - | - |
| TC-ENQ-043 | ENQ-RELEASE | Owner approves the final forms | owner | RELEASE | MANUAL | - | PLANNED | - | - | - |
| TC-ENQ-044 | ENQ-DATA | Stage 1: field encryption round-trips (unicode, long text), uses a fresh IV and different ciphertext every time, validates bindings and plaintext, and leaks no plaintext or key in ciphertext or errors | - | DATA_PROTECTION | AUTOMATED | src/lib/enquiry/crypto.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-045 | ENQ-DATA | Stage 1: tampering with the tag, IV or ciphertext, and truncated or malformed envelopes, are refused | - | DATA_PROTECTION | AUTOMATED | src/lib/enquiry/crypto.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-046 | ENQ-DATA | Stage 1: wrong key, wrong associated data (table, column, record, key version) and unknown or retired key versions are refused | - | DATA_PROTECTION | AUTOMATED | src/lib/enquiry/crypto.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-047 | ENQ-DATA | Stage 1: blind indexes are deterministic, keyed, domain-separated and normalise mobile and email consistently | - | DATA_PROTECTION | AUTOMATED | src/lib/enquiry/crypto.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-048 | ENQ-DATA | Stage 1: data keys, blind-index key and the MFA key are separate and never reused or derived; enquiry code never touches the MFA key | - | DATA_PROTECTION | AUTOMATED | src/lib/enquiry/config.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-049 | ENQ-DATA | Stage 1: key configuration is off by default and fails closed when missing, malformed, weak, duplicated or inconsistent | - | DATA_PROTECTION | AUTOMATED | src/lib/enquiry/config.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-050 | ENQ-DB | Stage 1: migration 0009 allows only ciphertext and hashes in personal columns and enforces enumerations, formats and consistency rules | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-051 | ENQ-DB | Stage 1: a request cannot be CONFIRMED without a named, active administrator or psychologist and a time (database level; STAFF and patients refused) | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-052 | ENQ-DB | Stage 1: guardian details are required for under-18 age groups or a child; previous-counselling detail only when the answer is YES | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-053 | ENQ-DB | Stage 1: duplicate public IDs and idempotency hashes are refused; activities have exactly one parent and are append-only | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-054 | ENQ-DB | Stage 1: migration 0009 applies, is idempotent, rolls back without touching existing tables and re-applies (PGlite) | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-055 | ENQ-DB | Stage 1: migration 0009 apply, verification, constraints, rollback and re-apply on a disposable PostgreSQL | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.pg.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-056 | ENQ-DB | Stage 1: schema verification covers 0009 and fails closed on a missing table, index, trigger or constraint, or a NOT VALID constraint | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-057 | ENQ-DB | Stage 1: migrations 0001-0008 are byte-for-byte unchanged and migration 0010 does not exist | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-058 | ENQ-DATA | Remediation S1-01: an activity note is bound to its own activity UUID, so ciphertext from one activity cannot be decrypted as another's (enquiry and appointment-request activities) | - | DATA_PROTECTION | AUTOMATED | src/lib/enquiry/crypto.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-059 | ENQ-DATA | Remediation S1-02: the keyring is opaque; JSON.stringify, inspect, string conversion and errors never reveal key material | - | DATA_PROTECTION | AUTOMATED | src/lib/enquiry/config.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-060 | ENQ-DATA | Remediation S1-03: MFA key separation is enforced inside the loader from MFA_ENCRYPTION_KEY, for hex and standard base64 spellings | - | DATA_PROTECTION | AUTOMATED | src/lib/enquiry/config.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-061 | ENQ-DATA | Remediation S1-04 and S1-17: cached fail-closed startup validation, strict feature flag, and enabled storage refused without its schema | - | DATA_PROTECTION | AUTOMATED | src/lib/enquiry/runtime.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-062 | ENQ-DB | Remediation S1-05: UPDATE, DELETE and TRUNCATE of activities refused; TRUNCATE guards on the three record tables (PGlite); redaction authorisation is TC-ENQ-076 | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-063 | ENQ-DB | Remediation S1-05 and S1-18: UPDATE, DELETE, TRUNCATE and privilege checks, including a restricted application role, on real PostgreSQL | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.pg.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-064 | ENQ-DB | Remediation S1-06: the confirmation trigger authorises a new or changed confirmer and ignores unrelated updates after the confirmer is suspended | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-065 | ENQ-DB | Remediation S1-07: assignees and activity actors must be active staff, administrators or psychologists | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-066 | ENQ-DATA | Remediation S1-08: versioned blind-index keys with a dual-index lookup window for rotation | - | DATA_PROTECTION | AUTOMATED | src/lib/enquiry/crypto.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-067 | ENQ-DATA | Remediation S1-10: non-canonical base64url spellings of the tag, IV and ciphertext are rejected | - | DATA_PROTECTION | AUTOMATED | src/lib/enquiry/crypto.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-068 | ENQ-DB | Remediation S1-11: the row key_version must equal the key version inside every ciphertext | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-069 | ENQ-DB | Remediation S1-12: status transitions and timestamp consistency are enforced; identifiers are immutable | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-070 | ENQ-DB | Remediation S1-13: migration manifest, ordering, ownership and runner scope; enquiry migration only on explicit request; no script runs down files | - | DATABASE | AUTOMATED | src/lib/identity/migration-manifest.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-071 | ENQ-DATA | Remediation S1-15: an idempotency replay is bound to the original request fingerprint (same content replays, other content conflicts) | - | DATA_PROTECTION | AUTOMATED | src/lib/enquiry/crypto.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-072 | ENQ-DB | Remediation S1-18: schema verification checks trigger definitions, enabled state, functions and privileges, not only names | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-073 | ENQ-DB | Remediation S1-09: every *.pg.test.ts is discovered and run serially in CI; zero tests, skips, failures or a missing URL fail the job | - | DATABASE | AUTOMATED | src/lib/testing/pg-runner.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-074 | ENQ-DB | Conditional remediation: the PostgreSQL test runner reads the exact TAP summary observed on GitHub Actions and the spec format, rejects missing, malformed and zero-test output, and does not accept exit code 0 alone | - | DATABASE | AUTOMATED | src/lib/testing/pg-runner.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-075 | ENQ-DB | Conditional remediation: qa:validate runs on full history; a shallow clone fails loudly (never skips); unknown or malformed commit references still fail; CI checks out full history | - | DATABASE | AUTOMATED | src/lib/testing/qa-catalogue.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-076 | ENQ-DB | Conditional remediation S1-05: redaction cannot be reached by claiming an administrator identity; adversarial UPDATE-privileged and unprivileged roles are refused; the permitted path is audited with the authenticated database role (real PostgreSQL) | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.pg.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-077 | ENQ-DB | Conditional remediation S1-13: a database shaped like the earlier Stage 1 0009 is detected by the read-only verification, which issues only SELECT statements | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-078 | ENQ-DB | Conditional remediation S1-18: the application-role verification passes a least-privilege role and fails an over-privileged role, a superuser, the owner, an owner-role member and an unsafe name | - | DATABASE | AUTOMATED | src/lib/enquiry/schema.pg.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
| TC-ENQ-079 | ENQ-DB | Conditional remediation S1-14: the default unit-test concurrency is bounded by free memory and CPUs (at most 4); explicit serial, fixed and unlimited modes remain; real failures still fail the run | - | DATABASE | AUTOMATED | src/lib/testing/test-concurrency.test.ts | EXECUTED | PASS | a113628 | 2026-11-30 |
