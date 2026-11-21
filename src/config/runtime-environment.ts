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
