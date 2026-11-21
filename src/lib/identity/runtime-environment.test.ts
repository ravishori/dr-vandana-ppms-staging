import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  CLINICAL_ACCESS_AVAILABLE_IN_THIS_RELEASE,
  assertRuntimeEnvironmentSafe,
  isClinicalAccessEnabled,
  isExplicitLocalOrStaging,
  isPatientRegistrationEnabled,
  resolveAppEnvironment,
  runtimeEnvironmentProblems,
} from "@/config/runtime-environment";
import { validateServerConfigAtStartup } from "@/config/validate-server-config";

describe("APP_ENVIRONMENT (fail closed)", () => {
  it("treats missing, empty and whitespace values as production", () => {
    for (const env of [{}, { APP_ENVIRONMENT: "" }, { APP_ENVIRONMENT: "   " }]) {
      assert.deepEqual(resolveAppEnvironment(env), {
        environment: "production",
        explicit: false,
        recognised: true,
      });
    }
  });

  it("accepts only local, staging and production exactly (trimmed)", () => {
    assert.deepEqual(resolveAppEnvironment({ APP_ENVIRONMENT: "local" }), { environment: "local", explicit: true, recognised: true });
    assert.deepEqual(resolveAppEnvironment({ APP_ENVIRONMENT: " staging " }), { environment: "staging", explicit: true, recognised: true });
    assert.deepEqual(resolveAppEnvironment({ APP_ENVIRONMENT: "production" }), { environment: "production", explicit: true, recognised: true });
  });

  it("treats every other value as production and marks it unrecognised", () => {
    for (const value of ["Staging", "STAGING", "LOCAL", "dev", "development", "test", "prod", "stage", "preview", "true", "0"]) {
      const r = resolveAppEnvironment({ APP_ENVIRONMENT: value });
      assert.equal(r.environment, "production", value);
      assert.equal(r.recognised, false, value);
    }
  });

  it("is local-or-staging only when explicitly and exactly set", () => {
    assert.equal(isExplicitLocalOrStaging({ APP_ENVIRONMENT: "local" }), true);
    assert.equal(isExplicitLocalOrStaging({ APP_ENVIRONMENT: "staging" }), true);
    for (const env of [{}, { APP_ENVIRONMENT: "production" }, { APP_ENVIRONMENT: "Staging" }, { APP_ENVIRONMENT: "dev" }, { NODE_ENV: "development" }]) {
      assert.equal(isExplicitLocalOrStaging(env), false, JSON.stringify(env));
    }
  });
});

describe("clinical access and patient registration flags", () => {
  it("are disabled by default", () => {
    assert.equal(isClinicalAccessEnabled({}), false);
    assert.equal(isPatientRegistrationEnabled({}), false);
  });

  it("are on only for the exact string true", () => {
    assert.equal(isClinicalAccessEnabled({ CLINICAL_ACCESS_ENABLED: "true" }), true);
    assert.equal(isClinicalAccessEnabled({ CLINICAL_ACCESS_ENABLED: " true " }), true);
    assert.equal(isPatientRegistrationEnabled({ PATIENT_REGISTRATION_ENABLED: "true" }), true);
    for (const value of ["", "false", "TRUE", "True", "1", "yes", "on", "enabled"]) {
      assert.equal(isClinicalAccessEnabled({ CLINICAL_ACCESS_ENABLED: value }), false, value);
      assert.equal(isPatientRegistrationEnabled({ PATIENT_REGISTRATION_ENABLED: value }), false, value);
    }
  });

  it("clinical access is not available in this release", () => {
    assert.equal(CLINICAL_ACCESS_AVAILABLE_IN_THIS_RELEASE, false);
  });

  it(".env.example documents both flags as off", () => {
    const text = readFileSync(join(process.cwd(), ".env.example"), "utf8");
    assert.match(text, /^CLINICAL_ACCESS_ENABLED=false\s*$/m);
    assert.match(text, /^PATIENT_REGISTRATION_ENABLED=false\s*$/m);
    assert.match(text, /^APP_ENVIRONMENT=\s*$/m);
  });
});

describe("runtime environment problems", () => {
  it("raises no problems for safe or unset configuration", () => {
    assert.deepEqual(runtimeEnvironmentProblems({}), []);
    assert.deepEqual(
      runtimeEnvironmentProblems({ APP_ENVIRONMENT: "staging", CLINICAL_ACCESS_ENABLED: "false", PATIENT_REGISTRATION_ENABLED: "false" }),
      [],
    );
    assert.doesNotThrow(() => assertRuntimeEnvironmentSafe({}));
  });

  it("warns (without stopping startup) about unrecognised or ambiguous values", () => {
    const codes = (env: Record<string, string>) => runtimeEnvironmentProblems(env).map((p) => `${p.severity}:${p.code}`);
    assert.deepEqual(codes({ APP_ENVIRONMENT: "Staging" }), ["WARNING:APP_ENVIRONMENT_UNRECOGNISED"]);
    assert.deepEqual(codes({ CLINICAL_ACCESS_ENABLED: "yes" }), ["WARNING:CLINICAL_ACCESS_FLAG_AMBIGUOUS"]);
    assert.deepEqual(codes({ PATIENT_REGISTRATION_ENABLED: "1" }), ["WARNING:PATIENT_REGISTRATION_FLAG_AMBIGUOUS"]);
    assert.doesNotThrow(() => assertRuntimeEnvironmentSafe({ CLINICAL_ACCESS_ENABLED: "yes", APP_ENVIRONMENT: "nope" }));
  });

  it("refuses clinical access in every environment", () => {
    for (const environment of ["local", "staging", "production", undefined, "garbage"]) {
      const env = { CLINICAL_ACCESS_ENABLED: "true", ...(environment ? { APP_ENVIRONMENT: environment } : {}) };
      assert.throws(() => assertRuntimeEnvironmentSafe(env), /CLINICAL_ACCESS_NOT_AVAILABLE/, String(environment));
    }
  });
});

describe("startup validation (hand-merged)", () => {
  const keys = ["PSYCHOLOGIST_MFA_MODE", "APP_ENVIRONMENT", "CLINICAL_ACCESS_ENABLED", "PATIENT_REGISTRATION_ENABLED", "NODE_ENV", "OTP_PROVIDER", "APPOINTMENT_RATE_LIMIT_STORE", "SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM_EMAIL", "SMTP_PORT"];
  const saved: Record<string, string | undefined> = {};
  const lines: string[] = [];
  const original = { error: console.error, warn: console.warn, info: console.info };

  beforeEach(() => {
    for (const k of keys) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    lines.length = 0;
    console.error = (m: unknown) => void lines.push(String(m));
    console.warn = (m: unknown) => void lines.push(String(m));
    console.info = (m: unknown) => void lines.push(String(m));
  });
  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    console.error = original.error;
    console.warn = original.warn;
    console.info = original.info;
  });
  const logged = (code: string) => lines.some((l) => l.includes(`"code":"${code}"`));
  const setEnv = (env: Record<string, string>) => Object.assign(process.env, env);

  it("does not throw with safe or empty configuration", () => {
    assert.doesNotThrow(() => validateServerConfigAtStartup());
  });

  it("stops startup when clinical access is switched on", () => {
    setEnv({ CLINICAL_ACCESS_ENABLED: "true", APP_ENVIRONMENT: "staging" });
    assert.throws(() => validateServerConfigAtStartup(), /CLINICAL_ACCESS_NOT_AVAILABLE/);
  });

  it("logs an unrecognised environment value but keeps starting", () => {
    setEnv({ APP_ENVIRONMENT: "Staging" });
    assert.doesNotThrow(() => validateServerConfigAtStartup());
    assert.ok(logged("APP_ENVIRONMENT_UNRECOGNISED"));
  });

  it("still reports production's existing problems without throwing", () => {
    setEnv({ NODE_ENV: "production", APPOINTMENT_RATE_LIMIT_STORE: "memory", PSYCHOLOGIST_MFA_MODE: "password_only" });
    assert.doesNotThrow(() => validateServerConfigAtStartup());
    assert.ok(logged("SMTP_CONFIGURATION_ERROR"), "SMTP incomplete is still reported");
    assert.ok(logged("RATE_LIMIT_MISCONFIGURED"), "memory rate limiting is still rejected in production");
  });

  it("still flags patient registration and mock OTP in production", () => {
    setEnv({ NODE_ENV: "production", PATIENT_REGISTRATION_ENABLED: "true", OTP_PROVIDER: "mock", PSYCHOLOGIST_MFA_MODE: "password_only" });
    assert.doesNotThrow(() => validateServerConfigAtStartup());
    assert.ok(logged("IDENTITY_PRODUCTION_GATE"));
    assert.ok(logged("OTP_PRODUCTION_FORBIDDEN"));
  });

  it("logs nothing sensitive", () => {
    setEnv({ SMTP_HOST: "smtp.example.test", SMTP_USER: "user@example.test", SMTP_PASSWORD: "secret-value-xyz", NODE_ENV: "production", PSYCHOLOGIST_MFA_MODE: "password_only" });
    validateServerConfigAtStartup();
    assert.ok(lines.every((l) => !l.includes("secret-value-xyz") && !l.includes("user@example.test")));
  });
});
