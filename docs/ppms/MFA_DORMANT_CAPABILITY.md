# PPMS – MFA: preserved, dormant, ready for activation

**Status:** MFA development is *paused, not cancelled.* The release policy is email + password for
psychologists and patients (`PSYCHOLOGIST_MFA_MODE=password_only`, which hosted production must set explicitly). The existing MFA
implementation is intact, tested and can be activated by configuration.

## Policy switch

| `PSYCHOLOGIST_MFA_MODE` | Meaning |
|---|---|
| `password_only` | **Approved current mode.** Email + password only. Allowed in every environment. Local/staging also use it when the variable is unset. |
| unset / empty in hosted production | **Startup fails** (`PSYCHOLOGIST_MFA_MODE_REQUIRED_IN_PRODUCTION`); if validation were bypassed MFA stays required. Production must set the variable explicitly. |
| `required` | MFA re-activated for psychologists (TOTP, recovery codes). No code changes needed. |
| `deferred` | Guarded legacy mode: only `APP_ENVIRONMENT` local/staging with clinical access and patient registration off. |
| anything else | Invalid: application startup fails. |

`SUPER_ADMIN` always requires MFA (its portal is disabled and no accounts exist). Patients never use MFA.
There is no account-level MFA exemption and none may be added.

## Preserved MFA implementation (do not delete)

- `src/lib/identity/mfa.ts` – TOTP enrolment, verification, replay protection, lockout, recovery codes,
  encrypted secrets, `roleRequiresMfa`.
- `src/lib/identity/constants.ts` – `MFA_REQUIRED_ROLES` (the policy list, unchanged).
- Schema/migrations: `mfa_credentials`, recovery-code tables and `sessions.mfa_completed_at`
  (`src/lib/identity/schema.ts`, `drizzle/0001`–`0007`). No MFA data or migration was removed.
- `src/app/practice-auth/actions.ts` – `startMfaEnrollmentAction`, `confirmMfaEnrollmentAction`,
  `verifyMfaAction`, `requirePendingMfaSession`.
- UI: `MfaForm` in `src/components/identity/PracticeAuthForms.tsx`,
  `src/app/psychologist/practice/mfa/page.tsx`, `src/lib/practice/page-session.ts` (MFA stage gate).
- Server gates that already check `mfaCompleted`: `src/lib/practice/session.ts`,
  `src/lib/identity/authorization.ts` (`requiresMfa`).
- Tests: `identity.test.ts` (TOTP, recovery, lockout), `password-reset-mobile.test.ts`,
  `psychologist-mfa-mode.test.ts`, `auth-simplification.test.ts` (mode=required login still demands TOTP).
  The MFA-dependent suites run with `PSYCHOLOGIST_MFA_MODE=required`.

## What enforces MFA, and what changed to make the policy configurable

These files used the static `MFA_REQUIRED_ROLES` list; they now ask `isMfaRequiredForRole(role)`
(`src/config/runtime-environment.ts`), which reads `PSYCHOLOGIST_MFA_MODE`. The underlying MFA code is untouched.

1. `src/lib/identity/authentication.ts` – decides `mfaRequired` / `mfaCompleted` at sign-in.
2. `src/lib/identity/authorization.ts` – `requiresMfa` for the permission check.
3. `src/lib/identity/mfa.ts` – `roleRequiresMfa` helper only.
4. `src/app/practice-auth/actions.ts` – after sign-in, redirects to the MFA page when `mfaRequired`.

## Activating MFA later

1. Set `PSYCHOLOGIST_MFA_MODE=required` (and keep `MFA_ENCRYPTION_KEY` configured).
2. **No manual session revocation is needed.** Psychologist sessions created by password alone carry a marker
   (`mfa_completed_at` = Unix epoch, see `PASSWORD_ONLY_SESSION_MARKER` in `src/lib/identity/sessions.ts`). The
   moment the mode is `required`, `readSession` rejects and revokes them, so those users sign in again with their
   password and then complete TOTP (or enrolment). Revocation is permanent: switching back to `password_only`
   does not resurrect them. A session still waiting for MFA when the mode returns to `password_only` becomes usable.
   Patient sessions are never affected. Limitation: sessions created before this marker existed cannot be told apart
   from MFA-verified ones; none exist outside local development.
3. Existing psychologists enrol on their next sign-in (`/psychologist/practice/mfa?enroll=1`).
4. Clinical permissions additionally require `effectivePsychologistMfaMode() === "required"` once the Phase 2
   clinical lock is lifted.

## Clinical access

Clinical permissions are denied for every principal in this release (`CLINICAL_ACCESS_AVAILABLE_IN_THIS_RELEASE`
is `false`; `CLINICAL_ACCESS_ENABLED=true` stops startup). When that lock is eventually lifted they are only
available with MFA enforced.
