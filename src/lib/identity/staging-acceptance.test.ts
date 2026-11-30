import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  assertRuntimeEnvironmentSafe,
  effectivePsychologistMfaMode,
  isHostedProduction,
  isMfaRequiredForRole,
  runtimeEnvironmentProblems,
} from "@/config/runtime-environment";
import { validateServerConfigAtStartup } from "@/config/validate-server-config";
import {
  consumeFreshPasswordGrant,
  FRESH_PASSWORD_GRANT_TTL_MS,
  issueFreshPasswordGrant,
  SENSITIVE_OPERATIONS,
  type SensitiveOperation,
} from "@/lib/identity/fresh-password";
import { provisionPrivilegedUser } from "@/lib/identity/provision";
import { createIdentityTestWorld, type IdentityTestWorld } from "@/lib/identity/test-harness";
import { generateTestPassword } from "@/lib/testing/credentials";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

const PASSWORD = generateTestPassword("staging-acceptance");
const prod = (extra: Record<string, string> = {}) => ({ NODE_ENV: "production", ...extra });
const codes = (env: Record<string, string>) => runtimeEnvironmentProblems(env).map((p) => p.code);

describe("production PSYCHOLOGIST_MFA_MODE must be explicit and valid", () => {
  it("hosted production with a missing or blank setting is an error and keeps MFA required", () => {
    for (const env of [
      prod(),
      prod({ PSYCHOLOGIST_MFA_MODE: "" }),
      prod({ PSYCHOLOGIST_MFA_MODE: "   " }),
      prod({ APP_ENVIRONMENT: "production" }),
      prod({ APP_ENVIRONMENT: "typo" }),
    ]) {
      assert.equal(isHostedProduction(env), true, JSON.stringify(env));
      assert.ok(codes(env).includes("PSYCHOLOGIST_MFA_MODE_REQUIRED_IN_PRODUCTION"), JSON.stringify(env));
      assert.throws(() => assertRuntimeEnvironmentSafe(env), /PSYCHOLOGIST_MFA_MODE_REQUIRED_IN_PRODUCTION/);
      // Fail safe even if startup validation were bypassed.
      assert.equal(effectivePsychologistMfaMode(env), "required");
      assert.equal(isMfaRequiredForRole("PSYCHOLOGIST", env), true);
    }
  });

  it("invalid production values fail startup and keep MFA required", () => {
    for (const value of ["off", "Password_Only", "PASSWORD_ONLY", "true", "none", "password-only"]) {
      const env = prod({ PSYCHOLOGIST_MFA_MODE: value });
      assert.ok(codes(env).includes("PSYCHOLOGIST_MFA_MODE_INVALID"), value);
      assert.throws(() => assertRuntimeEnvironmentSafe(env), /PSYCHOLOGIST_MFA_MODE_INVALID/, value);
      assert.equal(isMfaRequiredForRole("PSYCHOLOGIST", env), true, value);
    }
  });

  it("deferred stays forbidden in production", () => {
    const env = prod({ PSYCHOLOGIST_MFA_MODE: "deferred" });
    assert.ok(codes(env).includes("PSYCHOLOGIST_MFA_DEFERRAL_FORBIDDEN"));
    assert.throws(() => assertRuntimeEnvironmentSafe(env), /PSYCHOLOGIST_MFA_DEFERRAL_FORBIDDEN/);
    assert.equal(isMfaRequiredForRole("PSYCHOLOGIST", env), true);
  });

  it("explicit password_only (the approved mode) and required are accepted in production", () => {
    const passwordOnly = prod({ PSYCHOLOGIST_MFA_MODE: "password_only" });
    assert.deepEqual(codes(passwordOnly), []);
    assert.equal(isMfaRequiredForRole("PSYCHOLOGIST", passwordOnly), false);
    const required = prod({ PSYCHOLOGIST_MFA_MODE: "required" });
    assert.deepEqual(codes(required), []);
    assert.equal(isMfaRequiredForRole("PSYCHOLOGIST", required), true);
  });

  it("staging and local builds may rely on the password_only default", () => {
    for (const environment of ["staging", "local"]) {
      const env = prod({ APP_ENVIRONMENT: environment });
      assert.equal(isHostedProduction(env), false);
      assert.deepEqual(codes(env), []);
      assert.equal(effectivePsychologistMfaMode(env), "password_only");
    }
  });

  it("application startup throws for missing or invalid production configuration and passes when explicit", () => {
    const keys = ["NODE_ENV", "APP_ENVIRONMENT", "PSYCHOLOGIST_MFA_MODE", "CLINICAL_ACCESS_ENABLED", "PATIENT_REGISTRATION_ENABLED"];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    const logs: string[] = [];
    const original = { error: console.error, warn: console.warn, info: console.info };
    console.error = console.warn = console.info = (m: unknown) => void logs.push(String(m));
    try {
      for (const k of keys) delete process.env[k];
      Object.assign(process.env, { NODE_ENV: "production" });
      assert.throws(() => validateServerConfigAtStartup(), /PSYCHOLOGIST_MFA_MODE_REQUIRED_IN_PRODUCTION/);
      process.env.PSYCHOLOGIST_MFA_MODE = "nonsense";
      assert.throws(() => validateServerConfigAtStartup(), /PSYCHOLOGIST_MFA_MODE_INVALID/);
      process.env.PSYCHOLOGIST_MFA_MODE = "password_only";
      assert.doesNotThrow(() => validateServerConfigAtStartup());
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
      Object.assign(console, original);
    }
  });

  it(".env.example documents the production requirement", () => {
    const env = read(".env.example");
    assert.match(env, /^PSYCHOLOGIST_MFA_MODE=\s*$/m);
    assert.match(env, /production must set/i);
  });
});

describe("fresh-password boundaries and replay protection", () => {
  const worlds: IdentityTestWorld[] = [];
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    saved.MODE = process.env.PSYCHOLOGIST_MFA_MODE;
  });
  afterEach(async () => {
    while (worlds.length) await worlds.pop()?.close();
    if (saved.MODE === undefined) delete process.env.PSYCHOLOGIST_MFA_MODE;
    else process.env.PSYCHOLOGIST_MFA_MODE = saved.MODE;
  });

  async function setup() {
    const w = await createIdentityTestWorld();
    worlds.push(w);
    const psy = await provisionPrivilegedUser(w.ctx, {
      role: "PSYCHOLOGIST",
      email: "fresh@example.test",
      password: PASSWORD,
      displayName: "Synthetic Psychologist",
    });
    assert.equal(psy.ok, true);
    if (!psy.ok) throw new Error("provision failed");
    return { w, userId: psy.userId, sessionId: "00000000-0000-4000-8000-000000000001" };
  }

  it("covers exactly the approved operation list", () => {
    assert.deepEqual(Object.keys(SENSITIVE_OPERATIONS).sort(), [
      "CHANGE_EMAIL",
      "CHANGE_PASSWORD",
      "DEACTIVATE_ACCOUNT",
      "EXPORT_ACCOUNT_DATA",
      "EXPORT_CLINICAL_RECORDS",
      "MANAGE_SESSIONS",
    ]);
    // Only change-password exists today; the rest are enforced when those features are built.
    const implemented = Object.entries(SENSITIVE_OPERATIONS).filter(([, v]) => v.implemented).map(([k]) => k);
    assert.deepEqual(implemented, ["CHANGE_PASSWORD"]);
  });

  it("does not guard routine appointment management or the dashboard", () => {
    const files = [
      ...walk(join(ROOT, "src/app/psychologist/practice/appointments")),
      ...walk(join(ROOT, "src/app/patient/appointments")),
      join(ROOT, "src/app/psychologist/practice/page.tsx"),
    ].filter((f) => /\.tsx?$/.test(f));
    for (const f of files) {
      assert.ok(!/fresh-password|FreshPassword/.test(readFileSync(f, "utf8")), f);
    }
  });

  it("change-password verifies the current password inside the library (existing enforcement)", () => {
    assert.match(read("src/lib/identity/password-change.ts"), /verifyPassword\(/);
  });

  it("a wrong password yields no grant", async () => {
    const { w, userId, sessionId } = await setup();
    const r = await issueFreshPasswordGrant(w.ctx, { userId, sessionId, password: "wrong", ip: "203.0.113.1", operation: "CHANGE_PASSWORD" });
    assert.equal(r.ok, false);
  });

  it("a grant is accepted once for its own user, session and operation, then refused (replay)", async () => {
    const { w, userId, sessionId } = await setup();
    const issued = await issueFreshPasswordGrant(w.ctx, { userId, sessionId, password: PASSWORD, ip: "203.0.113.2", operation: "CHANGE_EMAIL" });
    assert.ok(issued.ok);
    if (!issued.ok) return;
    const ok = await consumeFreshPasswordGrant(w.ctx, { grant: issued.grant, userId, sessionId, operation: "CHANGE_EMAIL" });
    assert.equal(ok.ok, true);
    const replay = await consumeFreshPasswordGrant(w.ctx, { grant: issued.grant, userId, sessionId, operation: "CHANGE_EMAIL" });
    assert.equal(replay.ok, false);
  });

  it("a grant is bound to its operation, user and session", async () => {
    const { w, userId, sessionId } = await setup();
    const make = async (operation: SensitiveOperation, ip: string) => {
      const r = await issueFreshPasswordGrant(w.ctx, { userId, sessionId, password: PASSWORD, ip, operation });
      assert.ok(r.ok);
      if (!r.ok) throw new Error("no grant");
      return r.grant;
    };
    const exportGrant = await make("EXPORT_ACCOUNT_DATA", "203.0.113.3");
    assert.equal((await consumeFreshPasswordGrant(w.ctx, { grant: exportGrant, userId, sessionId, operation: "DEACTIVATE_ACCOUNT" })).ok, false, "other operation");
    assert.equal((await consumeFreshPasswordGrant(w.ctx, { grant: exportGrant, userId: "11111111-1111-4111-8111-111111111111", sessionId, operation: "EXPORT_ACCOUNT_DATA" })).ok, false, "other user");
    assert.equal((await consumeFreshPasswordGrant(w.ctx, { grant: exportGrant, userId, sessionId: "22222222-2222-4222-8222-222222222222", operation: "EXPORT_ACCOUNT_DATA" })).ok, false, "other session");
    // A refused attempt must not burn the grant for its rightful use.
    assert.equal((await consumeFreshPasswordGrant(w.ctx, { grant: exportGrant, userId, sessionId, operation: "EXPORT_ACCOUNT_DATA" })).ok, true);
  });

  it("rejects tampered, malformed and expired grants", async () => {
    const { w, userId, sessionId } = await setup();
    const issued = await issueFreshPasswordGrant(w.ctx, { userId, sessionId, password: PASSWORD, ip: "203.0.113.4", operation: "MANAGE_SESSIONS" });
    assert.ok(issued.ok);
    if (!issued.ok) return;
    const [body, sig] = issued.grant.split(".");
    const forgedBody = Buffer.from(JSON.stringify({ u: userId, s: sessionId, o: "MANAGE_SESSIONS", e: Date.now() + 1e12, n: "x" })).toString("base64url");
    for (const bad of ["", "garbage", `${body}.`, `.${sig}`, `${forgedBody}.${sig}`, `${body}.${sig}extra`, `${body}.${sig}.more`]) {
      const r = await consumeFreshPasswordGrant(w.ctx, { grant: bad, userId, sessionId, operation: "MANAGE_SESSIONS" });
      assert.equal(r.ok, false, bad);
    }
    w.advanceMs(FRESH_PASSWORD_GRANT_TTL_MS + 1000);
    const late = await consumeFreshPasswordGrant(w.ctx, { grant: issued.grant, userId, sessionId, operation: "MANAGE_SESSIONS" });
    assert.equal(late.ok, false, "expired");
  });

  it("a grant is not authority: it contains no role or permission and the module never calls RBAC bypasses", () => {
    const src = read("src/lib/identity/fresh-password.ts");
    assert.ok(!/roles|permission|canAccess/.test(src.replace(/^\s*(\*|\/\/).*$/gm, "")));
  });
});

describe("MFA preservation regression", () => {
  const exists = (p: string) => {
    try {
      return statSync(join(ROOT, p)).isFile();
    } catch {
      return false;
    }
  };

  it("keeps every preserved MFA implementation, page, schema, migration and test file", () => {
    for (const f of [
      "src/lib/identity/mfa.ts",
      "src/lib/identity/identity.test.ts",
      "src/lib/identity/password-reset-mobile.test.ts",
      "src/lib/identity/psychologist-mfa-mode.test.ts",
      "src/app/psychologist/practice/mfa/page.tsx",
      "src/lib/practice/page-session.ts",
      "docs/ppms/MFA_DORMANT_CAPABILITY.md",
    ]) {
      assert.equal(exists(f), true, f);
    }
    const mfa = read("src/lib/identity/mfa.ts");
    for (const name of ["beginMfaEnrollment", "confirmMfaEnrollment", "verifyMfaChallenge", "consumeRecoveryCode", "generateTotpCodeForTests", "roleRequiresMfa"]) {
      assert.match(mfa, new RegExp(`export (async )?function ${name}\\b`), name);
    }
    const actions = read("src/app/practice-auth/actions.ts");
    for (const name of ["startMfaEnrollmentAction", "confirmMfaEnrollmentAction", "verifyMfaAction"]) {
      assert.match(actions, new RegExp(`export async function ${name}\\b`), name);
    }
    assert.match(read("src/components/identity/PracticeAuthForms.tsx"), /export function MfaForm\b/);
    const schema = read("src/lib/identity/schema.ts");
    assert.match(schema, /mfa_credentials/);
    assert.match(schema, /mfa_recovery_codes/);
    assert.match(schema, /mfa_completed_at/);
    const migrations = readdirSync(join(ROOT, "drizzle")).filter((n) => n.endsWith(".sql"));
    assert.ok(migrations.length >= 7);
    assert.ok(migrations.some((n) => /^0001/.test(n)));
    assert.match(read("src/lib/identity/constants.ts"), /MFA_REQUIRED_ROLES/);
  });

  it("mode=required reactivates the MFA gates (login result, authorization), password_only does not", async () => {
    const previous = process.env.PSYCHOLOGIST_MFA_MODE;
    const w = await createIdentityTestWorld();
    try {
      await provisionPrivilegedUser(w.ctx, { role: "PSYCHOLOGIST", email: "regress@example.test", password: PASSWORD, displayName: "Synthetic" });
      const { loginWithPassword } = await import("@/lib/identity/authentication");
      for (const [mode, expected] of [["password_only", false], ["required", true]] as const) {
        process.env.PSYCHOLOGIST_MFA_MODE = mode;
        w.advanceMs(60 * 60 * 1000);
        const r = await loginWithPassword(w.ctx, { email: "regress@example.test", password: PASSWORD, ip: `203.0.113.${mode.length}`, expectedRole: "PSYCHOLOGIST" });
        assert.ok(r.ok, mode);
        if (r.ok) assert.equal(r.mfaRequired, expected, mode);
      }
    } finally {
      if (previous === undefined) delete process.env.PSYCHOLOGIST_MFA_MODE;
      else process.env.PSYCHOLOGIST_MFA_MODE = previous;
      await w.close();
    }
  });
});
