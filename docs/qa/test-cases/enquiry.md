# Enquiry modules A and B test cases (TC-ENQ)

Source: `docs/project-control/ENQUIRY_MODULES_AB_TECHNICAL_DESIGN.md` section 10. **Every case is PLANNED: the enquiry functionality is not implemented, nothing has been run, and no result or commit is recorded.**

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
