/**
 * Runtime environment and clinical-access switches (PPMS Phase 1, component 3).
 *
 * Fail-closed rules (owner-approved):
 *  - `APP_ENVIRONMENT` is one of `local`, `staging`, `production` (exact, lower case).
 *    Missing, empty or any other value is treated as `production`.
 *  - `CLINICAL_ACCESS_ENABLED` is on only when its trimmed value is exactly `true`.
 *    Unset, empty or anything else is off.
 *  - Clinical access is not available in this release: setting the flag to `true`
 *    makes application startup fail. The Phase 2 real-data gate removes this lock.
 *
 * Psychologist MFA mode (component 9):
 *  - `PSYCHOLOGIST_MFA_MODE` is `password_only` (default in local/staging when unset), `required`
 *    or `deferred`. Hosted production MUST set it explicitly: a missing value stops startup and,
 *    if startup validation were bypassed, MFA stays required. `password_only` is the approved current policy: psychologists and
 *    patients sign in with email and password. The existing TOTP / recovery-code
 *    implementation is PRESERVED and dormant; setting `required` re-activates it for
 *    psychologists with no rebuild (see docs/ppms/MFA_DORMANT_CAPABILITY.md).
 *    Any other value (including a different case) is invalid and stops startup.
 *  - `deferred` is honoured only when ALL hold: APP_ENVIRONMENT is explicitly `local` or
 *    `staging`, clinical access is off, patient registration is off, and no account-level MFA
 *    exemption exists (none is supported). Otherwise startup fails and MFA stays required.
 *  - SUPER_ADMIN always requires MFA. Clinical access always requires MFA.
 *
 * `NODE_ENV` cannot identify staging (hosting builds use `production`), which is why
 * `APP_ENVIRONMENT` exists. Nothing here reads secrets.
 */
export const APP_ENVIRONMENTS = ["local", "staging", "production"] as const;
export type AppEnvironment = (typeof APP_ENVIRONMENTS)[number];

type Env = Record<string, string | undefined>;

export type AppEnvironmentResolution = {
  environment: AppEnvironment;
  /** A non-empty value was provided. */
  explicit: boolean;
  /** The provided value was one of the three allowed values. */
  recognised: boolean;
};

/** Set to true only by the Phase 2 real-data gate change, never by configuration. */
export const CLINICAL_ACCESS_AVAILABLE_IN_THIS_RELEASE = false;

export function resolveAppEnvironment(env: Env = process.env): AppEnvironmentResolution {
  const raw = env.APP_ENVIRONMENT?.trim();
  if (!raw) {
    return { environment: "production", explicit: false, recognised: true };
  }
  if ((APP_ENVIRONMENTS as readonly string[]).includes(raw)) {
    return { environment: raw as AppEnvironment, explicit: true, recognised: true };
  }
  return { environment: "production", explicit: true, recognised: false };
}

/** True only for an explicit, recognised `local` or `staging`. */
export function isExplicitLocalOrStaging(env: Env = process.env): boolean {
  const resolved = resolveAppEnvironment(env);
  return (
    resolved.explicit &&
    resolved.recognised &&
    (resolved.environment === "local" || resolved.environment === "staging")
  );
}

export function isClinicalAccessEnabled(env: Env = process.env): boolean {
  return env.CLINICAL_ACCESS_ENABLED?.trim() === "true";
}

export function isPatientRegistrationEnabled(env: Env = process.env): boolean {
  return env.PATIENT_REGISTRATION_ENABLED?.trim() === "true";
}

export const PSYCHOLOGIST_MFA_MODES = ["password_only", "required", "deferred"] as const;
export type PsychologistMfaMode = (typeof PSYCHOLOGIST_MFA_MODES)[number];

/**
 * Account-level MFA exemptions are not supported and must not be added. Kept as a constant
 * so the deferral condition names it explicitly; a source test asserts no mechanism exists.
 */
export const ACCOUNT_LEVEL_MFA_WAIVERS_SUPPORTED = false;

export type PsychologistMfaModeResolution = {
  /** The configured mode; `password_only` when unset or empty (the approved release policy). */
  requested: PsychologistMfaMode;
  /** False when a non-empty value is not exactly `required` or `deferred`. */
  valid: boolean;
};

export function resolvePsychologistMfaMode(env: Env = process.env): PsychologistMfaModeResolution {
  const raw = env.PSYCHOLOGIST_MFA_MODE?.trim();
  if (!raw) {
    return { requested: "password_only", valid: true };
  }
  if ((PSYCHOLOGIST_MFA_MODES as readonly string[]).includes(raw)) {
    return { requested: raw as PsychologistMfaMode, valid: true };
  }
  return { requested: "required", valid: false };
}

/**
 * Hosted production: a production build (NODE_ENV=production) whose APP_ENVIRONMENT is
 * production, explicitly or by default. Staging/local builds are not production.
 */
export function isHostedProduction(env: Env = process.env): boolean {
  return env.NODE_ENV === "production" && resolveAppEnvironment(env).environment === "production";
}

/** Reasons a `deferred` request is not permitted in this environment (empty = permitted). */
export function psychologistMfaDeferralBlockers(env: Env = process.env): string[] {
  const blockers: string[] = [];
  if (!isExplicitLocalOrStaging(env)) {
    blockers.push("APP_ENVIRONMENT must be exactly local or staging");
  }
  if (isClinicalAccessEnabled(env)) {
    blockers.push("CLINICAL_ACCESS_ENABLED must be off");
  }
  if (isPatientRegistrationEnabled(env)) {
    blockers.push("PATIENT_REGISTRATION_ENABLED must be off");
  }
  if (ACCOUNT_LEVEL_MFA_WAIVERS_SUPPORTED) {
    blockers.push("account-level MFA exemptions must not exist");
  }
  return blockers;
}

/** The mode actually applied: `deferred` only for a valid request with no blockers. */
export function effectivePsychologistMfaMode(env: Env = process.env): PsychologistMfaMode {
  const resolved = resolvePsychologistMfaMode(env);
  const explicit = Boolean(env.PSYCHOLOGIST_MFA_MODE?.trim());
  // Hosted production never falls back to a default: a missing setting means MFA stays required.
  if (!explicit && isHostedProduction(env)) {
    return "required";
  }
  if (resolved.valid && resolved.requested === "password_only") {
    return "password_only";
  }
  if (resolved.valid && resolved.requested === "deferred" && psychologistMfaDeferralBlockers(env).length === 0) {
    return "deferred";
  }
  // `required`, an invalid value, or a forbidden deferral: fail closed to MFA.
  return "required";
}

/**
 * Whether a role must complete MFA. SUPER_ADMIN always does; PSYCHOLOGIST does unless the
 * guarded deferral applies; other roles follow MFA_REQUIRED_ROLES (patients: no).
 * Clinical access always requires MFA (it also blocks deferral and stops startup).
 */
export function isMfaRequiredForRole(role: string, env: Env = process.env): boolean {
  // Mandatory for every internal role, no exemption (decision DEC-022).
  if (role === "SUPER_ADMIN" || role === "ADMIN" || role === "STAFF") {
    return true;
  }
  if (role === "PSYCHOLOGIST") {
    return effectivePsychologistMfaMode(env) === "required";
  }
  return false;
}

export type RuntimeEnvironmentProblem = {
  severity: "ERROR" | "WARNING";
  code: string;
  message: string;
};

function ambiguousFlag(value: string | undefined): boolean {
  const v = value?.trim();
  return v !== undefined && v !== "" && v !== "true" && v !== "false";
}

/** Pure check; the caller decides how to report. ERROR problems must stop startup. */
export function runtimeEnvironmentProblems(env: Env = process.env): RuntimeEnvironmentProblem[] {
  const problems: RuntimeEnvironmentProblem[] = [];
  const resolved = resolveAppEnvironment(env);
  if (!resolved.recognised) {
    problems.push({
      severity: "WARNING",
      code: "APP_ENVIRONMENT_UNRECOGNISED",
      message:
        "APP_ENVIRONMENT must be local, staging or production. The value was not recognised and is treated as production.",
    });
  }
  if (ambiguousFlag(env.CLINICAL_ACCESS_ENABLED)) {
    problems.push({
      severity: "WARNING",
      code: "CLINICAL_ACCESS_FLAG_AMBIGUOUS",
      message:
        "CLINICAL_ACCESS_ENABLED must be exactly true or false. Any other value is treated as disabled.",
    });
  }
  if (ambiguousFlag(env.PATIENT_REGISTRATION_ENABLED)) {
    problems.push({
      severity: "WARNING",
      code: "PATIENT_REGISTRATION_FLAG_AMBIGUOUS",
      message:
        "PATIENT_REGISTRATION_ENABLED must be exactly true or false. Any other value is treated as disabled.",
    });
  }
  if (isClinicalAccessEnabled(env) && !CLINICAL_ACCESS_AVAILABLE_IN_THIS_RELEASE) {
    problems.push({
      severity: "ERROR",
      code: "CLINICAL_ACCESS_NOT_AVAILABLE",
      message:
        "CLINICAL_ACCESS_ENABLED=true is refused: clinical access is not available until the Phase 2 real-data gate is passed and approved.",
    });
  }
  const mfa = resolvePsychologistMfaMode(env);
  if (isHostedProduction(env) && !env.PSYCHOLOGIST_MFA_MODE?.trim()) {
    problems.push({
      severity: "ERROR",
      code: "PSYCHOLOGIST_MFA_MODE_REQUIRED_IN_PRODUCTION",
      message:
        "Production must set PSYCHOLOGIST_MFA_MODE explicitly (approved current mode: password_only).",
    });
  }
  if (!mfa.valid) {
    problems.push({
      severity: "ERROR",
      code: "PSYCHOLOGIST_MFA_MODE_INVALID",
      message: "PSYCHOLOGIST_MFA_MODE must be exactly password_only, required or deferred (or unset for password_only).",
    });
  } else if (mfa.requested === "deferred") {
    const blockers = psychologistMfaDeferralBlockers(env);
    if (blockers.length > 0) {
      problems.push({
        severity: "ERROR",
        code: "PSYCHOLOGIST_MFA_DEFERRAL_FORBIDDEN",
        message: `PSYCHOLOGIST_MFA_MODE=deferred is refused: ${blockers.join("; ")}.`,
      });
    }
  }
  return problems;
}

/** Throws (stopping application startup) when a blocking problem exists. */
export function assertRuntimeEnvironmentSafe(env: Env = process.env): void {
  const blocking = runtimeEnvironmentProblems(env).filter((p) => p.severity === "ERROR");
  if (blocking.length > 0) {
    throw new Error(
      `Unsafe runtime configuration: ${blocking.map((p) => `${p.code}: ${p.message}`).join(" ")}`,
    );
  }
}
