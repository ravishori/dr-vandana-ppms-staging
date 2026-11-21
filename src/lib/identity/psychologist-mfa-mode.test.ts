import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  ACCOUNT_LEVEL_MFA_WAIVERS_SUPPORTED,
  assertRuntimeEnvironmentSafe,
  effectivePsychologistMfaMode,
  isMfaRequiredForRole,
  psychologistMfaDeferralBlockers,
  resolvePsychologistMfaMode,
  runtimeEnvironmentProblems,
} from "@/config/runtime-environment";
import { validateServerConfigAtStartup } from "@/config/validate-server-config";
import { authorizationService, type AuthorizationPrincipal } from "@/lib/identity/authorization";

const deferred = (extra: Record<string, string> = {}) => ({
  PSYCHOLOGIST_MFA_MODE: "deferred",
  APP_ENVIRONMENT: "staging",
  ...extra,
});
const codes = (env: Record<string, string>) => runtimeEnvironmentProblems(env).map((p) => p.code);

describe("PSYCHOLOGIST_MFA_MODE default and parsing", () => {
  it("defaults to password_only (the approved release policy) when unset, empty or whitespace", () => {
    for (const env of [{}, { PSYCHOLOGIST_MFA_MODE: "" }, { PSYCHOLOGIST_MFA_MODE: "   " }]) {
      assert.deepEqual(resolvePsychologistMfaMode(env), { requested: "password_only", valid: true });
      assert.equal(effectivePsychologistMfaMode(env), "password_only");
      assert.equal(isMfaRequiredForRole("PSYCHOLOGIST", env), false);
      assert.deepEqual(runtimeEnvironmentProblems(env), []);
    }
  });

  it("required re-activates the preserved MFA for psychologists in every environment", () => {
    for (const environment of ["local", "staging", "production", undefined]) {
      const env = { PSYCHOLOGIST_MFA_MODE: "required", ...(environment ? { APP_ENVIRONMENT: environment } : {}) };
      assert.equal(effectivePsychologistMfaMode(env), "required");
      assert.equal(isMfaRequiredForRole("PSYCHOLOGIST", env), true);
      assert.deepEqual(runtimeEnvironmentProblems(env), []);
    }
  });

  it("password_only is accepted in every environment, including production", () => {
    for (const environment of ["local", "staging", "production", undefined]) {
      const env = { PSYCHOLOGIST_MFA_MODE: "password_only", ...(environment ? { APP_ENVIRONMENT: environment } : {}) };
      assert.equal(effectivePsychologistMfaMode(env), "password_only");
      assert.deepEqual(runtimeEnvironmentProblems(env), []);
    }
  });

  it("accepts exactly password_only, required and deferred (trimmed)", () => {
    assert.equal(resolvePsychologistMfaMode({ PSYCHOLOGIST_MFA_MODE: " required " }).requested, "required");
    assert.deepEqual(resolvePsychologistMfaMode({ PSYCHOLOGIST_MFA_MODE: "deferred" }), {
      requested: "deferred",
      valid: true,
    });
  });

  it("rejects every other value as invalid, keeps MFA required and blocks startup", () => {
    for (const value of ["Deferred", "DEFERRED", "Required", "off", "none", "disabled", "optional", "true", "false", "0", "1", "skip", "defer"]) {
      const env = { PSYCHOLOGIST_MFA_MODE: value, APP_ENVIRONMENT: "staging" };
      assert.equal(resolvePsychologistMfaMode(env).valid, false, value);
      assert.equal(effectivePsychologistMfaMode(env), "required", value);
      assert.ok(codes(env).includes("PSYCHOLOGIST_MFA_MODE_INVALID"), value);
      assert.throws(() => assertRuntimeEnvironmentSafe(env), /PSYCHOLOGIST_MFA_MODE_INVALID/, value);
    }
  });
});

describe("valid deferred configurations (local and staging only)", () => {
  it("is applied for local and staging with clinical access and registration off", () => {
    for (const environment of ["local", "staging"]) {
      const extras: Record<string, string>[] = [
        {},
        { CLINICAL_ACCESS_ENABLED: "false", PATIENT_REGISTRATION_ENABLED: "false" },
        { CLINICAL_ACCESS_ENABLED: "", PATIENT_REGISTRATION_ENABLED: "" },
      ];
      for (const extra of extras) {
        const env = deferred({ APP_ENVIRONMENT: environment, ...extra });
        assert.deepEqual(psychologistMfaDeferralBlockers(env), []);
        assert.equal(effectivePsychologistMfaMode(env), "deferred");
        assert.deepEqual(runtimeEnvironmentProblems(env), []);
        assert.doesNotThrow(() => assertRuntimeEnvironmentSafe(env));
        assert.equal(isMfaRequiredForRole("PSYCHOLOGIST", env), false);
      }
    }
  });

  it("never relaxes SUPER_ADMIN, and patients stay without MFA", () => {
    const env = deferred();
    assert.equal(isMfaRequiredForRole("SUPER_ADMIN", env), true);
    assert.equal(isMfaRequiredForRole("PATIENT", env), false);
  });
});

describe("prohibited deferred configurations", () => {
  const cases: [string, Record<string, string>][] = [
    ["production", { PSYCHOLOGIST_MFA_MODE: "deferred", APP_ENVIRONMENT: "production" }],
    ["APP_ENVIRONMENT unset", { PSYCHOLOGIST_MFA_MODE: "deferred" }],
    ["APP_ENVIRONMENT empty", { PSYCHOLOGIST_MFA_MODE: "deferred", APP_ENVIRONMENT: "" }],
    ["APP_ENVIRONMENT unrecognised", { PSYCHOLOGIST_MFA_MODE: "deferred", APP_ENVIRONMENT: "Staging" }],
    ["APP_ENVIRONMENT dev", { PSYCHOLOGIST_MFA_MODE: "deferred", APP_ENVIRONMENT: "dev" }],
    ["NODE_ENV alone", { PSYCHOLOGIST_MFA_MODE: "deferred", NODE_ENV: "development" }],
    ["clinical access on (staging)", deferred({ CLINICAL_ACCESS_ENABLED: "true" })],
    ["clinical access on (local)", deferred({ APP_ENVIRONMENT: "local", CLINICAL_ACCESS_ENABLED: "true" })],
    ["registration on (staging)", deferred({ PATIENT_REGISTRATION_ENABLED: "true" })],
    ["registration on (local)", deferred({ APP_ENVIRONMENT: "local", PATIENT_REGISTRATION_ENABLED: "true" })],
    ["both on", deferred({ CLINICAL_ACCESS_ENABLED: "true", PATIENT_REGISTRATION_ENABLED: "true" })],
  ];

  for (const [name, env] of cases) {
    it(`${name}: MFA stays required, problem raised, startup blocked`, () => {
      assert.equal(effectivePsychologistMfaMode(env), "required");
      assert.equal(isMfaRequiredForRole("PSYCHOLOGIST", env), true);
      assert.ok(codes(env).includes("PSYCHOLOGIST_MFA_DEFERRAL_FORBIDDEN"));
      assert.throws(() => assertRuntimeEnvironmentSafe(env), /PSYCHOLOGIST_MFA_DEFERRAL_FORBIDDEN/);
    });
  }

  it("account-level exemptions are not supported and no mechanism exists in source or migrations", () => {
    assert.equal(ACCOUNT_LEVEL_MFA_WAIVERS_SUPPORTED, false);
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((n) => {
        const p = join(d, n);
        return statSync(p).isDirectory() ? (n === "node_modules" ? [] : walk(p)) : [p];
      });
    const files = [...walk(join(process.cwd(), "src")), ...walk(join(process.cwd(), "drizzle"))].filter(
      (f) => /\.(ts|tsx|sql)$/.test(f) && !/\.test\.tsx?$/.test(f),
    );
    for (const f of files) {
      assert.ok(!/mfa_?exempt|mfaExempt|mfa_exemption|skipMfa|bypassMfa/i.test(readFileSync(f, "utf8")), f);
    }
  });
});

describe("production policy", () => {
  it("production, unset and unrecognised environments use the password-only default, and still honour required", () => {
    for (const env of [{}, { APP_ENVIRONMENT: "production" }, { APP_ENVIRONMENT: "nonsense" }]) {
      assert.equal(isMfaRequiredForRole("PSYCHOLOGIST", env), false);
      assert.equal(isMfaRequiredForRole("PSYCHOLOGIST", { ...env, PSYCHOLOGIST_MFA_MODE: "required" }), true);
    }
  });

  it("SUPER_ADMIN always requires MFA whatever the mode", () => {
    for (const mode of ["password_only", "required", "deferred"]) {
      assert.equal(isMfaRequiredForRole("SUPER_ADMIN", { PSYCHOLOGIST_MFA_MODE: mode, APP_ENVIRONMENT: "staging" }), true, mode);
    }
  });
});

describe("clinical access always requires MFA", () => {
  const principal = (mfaCompleted: boolean): AuthorizationPrincipal => ({
    userId: "u1",
    roles: ["PSYCHOLOGIST"],
    permissions: ["VIEW_CLINICAL_RECORDS", "MANAGE_APPOINTMENT_SETTINGS"],
    mfaCompleted,
  });
  const keys = ["APP_ENVIRONMENT", "PSYCHOLOGIST_MFA_MODE", "CLINICAL_ACCESS_ENABLED", "PATIENT_REGISTRATION_ENABLED"];
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of keys) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("clinical access on forces required even for an otherwise valid deferral", () => {
    const env = deferred({ CLINICAL_ACCESS_ENABLED: "true" });
    assert.equal(effectivePsychologistMfaMode(env), "required");
    assert.equal(isMfaRequiredForRole("PSYCHOLOGIST", env), true);
  });

  it("a deferred-MFA session is never granted a clinical permission", () => {
    Object.assign(process.env, deferred());
    const decision = authorizationService.canAccess(principal(true), {
      roles: ["PSYCHOLOGIST"],
      permission: "VIEW_CLINICAL_RECORDS",
    });
    assert.equal(decision.allowed, false);
  });

  it("a password-only session is never granted a clinical permission, and clinical stays locked in this release", () => {
    for (const mode of ["password_only", "required"]) {
      process.env.PSYCHOLOGIST_MFA_MODE = mode;
      const decision = authorizationService.canAccess(principal(true), {
        roles: ["PSYCHOLOGIST"],
        permission: "VIEW_CLINICAL_RECORDS",
      });
      assert.equal(decision.allowed, false, mode);
    }
  });

  it("non-clinical practice permissions work in password_only and deferred modes without MFA", () => {
    process.env.PSYCHOLOGIST_MFA_MODE = "password_only";
    assert.equal(
      authorizationService.canAccess(principal(true), { roles: ["PSYCHOLOGIST"], permission: "MANAGE_APPOINTMENT_SETTINGS" }).allowed,
      true,
    );
    Object.assign(process.env, deferred());
    const decision = authorizationService.canAccess(principal(true), {
      roles: ["PSYCHOLOGIST"],
      permission: "MANAGE_APPOINTMENT_SETTINGS",
    });
    assert.equal(decision.allowed, true);
  });

  it("in required mode the MFA check is unchanged", () => {
    process.env.PSYCHOLOGIST_MFA_MODE = "required";
    const input = { roles: ["PSYCHOLOGIST" as const], permission: "MANAGE_APPOINTMENT_SETTINGS" as const };
    assert.deepEqual(authorizationService.canAccess(principal(false), input), {
      allowed: false,
      reason: "mfa_required",
    });
    assert.equal(authorizationService.canAccess(principal(true), input).allowed, true);
  });

  it("startup stops for an invalid mode and for deferred in production, and passes for valid deferred staging", () => {
    process.env.PSYCHOLOGIST_MFA_MODE = "maybe";
    assert.throws(() => validateServerConfigAtStartup(), /PSYCHOLOGIST_MFA_MODE_INVALID/);
    Object.assign(process.env, { PSYCHOLOGIST_MFA_MODE: "deferred", APP_ENVIRONMENT: "production" });
    assert.throws(() => validateServerConfigAtStartup(), /PSYCHOLOGIST_MFA_DEFERRAL_FORBIDDEN/);
    Object.assign(process.env, { PSYCHOLOGIST_MFA_MODE: "deferred", APP_ENVIRONMENT: "staging" });
    assert.doesNotThrow(() => validateServerConfigAtStartup());
  });
});

describe("configuration documentation", () => {
  it(".env.example documents the setting with no value", () => {
    assert.match(readFileSync(join(process.cwd(), ".env.example"), "utf8"), /^PSYCHOLOGIST_MFA_MODE=\s*$/m);
  });
});
