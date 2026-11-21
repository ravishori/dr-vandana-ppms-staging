import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { evaluateIdentityRateLimitReadiness } from "@/config/rate-limit-readiness";
import { validateServerConfigAtStartup } from "@/config/validate-server-config";
import { evaluateProductionReadinessGates } from "@/lib/identity/operator-production-gates";
import { evaluateIdentityProductionGates, formatIdentityProductionGates } from "@/lib/identity/production-readiness";
import { probeIdentityRateLimitStore } from "@/lib/identity/rate-limit-probe";

const GOOD = {
  NODE_ENV: "production",
  APPOINTMENT_RATE_LIMIT_STORE: "upstash",
  UPSTASH_REDIS_REST_URL: "https://example.invalid",
  UPSTASH_REDIS_REST_TOKEN: "t".repeat(20),
  AUTH_SESSION_SECRET: "s".repeat(40),
};

describe("identity rate-limit readiness", () => {
  it("is not required outside production builds", () => {
    assert.equal(evaluateIdentityRateLimitReadiness({ NODE_ENV: "development" }).status, "NOT_REQUIRED");
    assert.equal(evaluateIdentityRateLimitReadiness({}).status, "NOT_REQUIRED");
  });

  it("is ready for a complete production configuration", () => {
    assert.equal(evaluateIdentityRateLimitReadiness(GOOD).status, "READY");
  });

  it("flags every missing piece in a production build, naming variables but never values", () => {
    const cases: [Record<string, string>, RegExp][] = [
      [{ ...GOOD, APPOINTMENT_RATE_LIMIT_STORE: "memory" }, /APPOINTMENT_RATE_LIMIT_STORE=upstash/],
      [{ ...GOOD, APPOINTMENT_RATE_LIMIT_STORE: "" }, /APPOINTMENT_RATE_LIMIT_STORE=upstash/],
      [{ ...GOOD, UPSTASH_REDIS_REST_URL: "" }, /UPSTASH_REDIS_REST_URL/],
      [{ ...GOOD, UPSTASH_REDIS_REST_TOKEN: "  " }, /UPSTASH_REDIS_REST_TOKEN/],
      [{ ...GOOD, AUTH_SESSION_SECRET: "short" }, /AUTH_SESSION_SECRET/],
      [{ NODE_ENV: "production" }, /APPOINTMENT_RATE_LIMIT_STORE=upstash/],
    ];
    for (const [env, pattern] of cases) {
      const r = evaluateIdentityRateLimitReadiness(env);
      assert.equal(r.status, "MISCONFIGURED", JSON.stringify(env));
      assert.match(r.message, pattern);
      assert.match(r.message, /refused/);
      for (const value of [GOOD.UPSTASH_REDIS_REST_TOKEN, GOOD.AUTH_SESSION_SECRET, "example.invalid"]) {
        assert.ok(!r.message.includes(value));
      }
    }
  });
});

describe("startup, gates and probe surface a misconfiguration", () => {
  const KEYS = Object.keys(GOOD).concat(["PSYCHOLOGIST_MFA_MODE", "APP_ENVIRONMENT"]);
  const saved: Record<string, string | undefined> = {};
  const logs: string[] = [];
  const original = { error: console.error, warn: console.warn, info: console.info };
  beforeEach(() => {
    for (const k of KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    logs.length = 0;
    console.error = console.warn = console.info = (m: unknown) => void logs.push(String(m));
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    Object.assign(console, original);
  });

  it("startup logs IDENTITY_RATE_LIMIT_UNAVAILABLE for a misconfigured production build and keeps the site up", () => {
    Object.assign(process.env, { NODE_ENV: "production", PSYCHOLOGIST_MFA_MODE: "password_only", AUTH_SESSION_SECRET: GOOD.AUTH_SESSION_SECRET });
    assert.doesNotThrow(() => validateServerConfigAtStartup());
    const joined = logs.join("\n");
    assert.match(joined, /"code":"IDENTITY_RATE_LIMIT_UNAVAILABLE"/);
    assert.ok(!joined.includes(GOOD.AUTH_SESSION_SECRET));
  });

  it("startup is quiet about it when the store is configured", () => {
    Object.assign(process.env, GOOD, { PSYCHOLOGIST_MFA_MODE: "password_only" });
    validateServerConfigAtStartup();
    assert.ok(!logs.join("\n").includes("IDENTITY_RATE_LIMIT_UNAVAILABLE"));
  });

  it("the readiness report and operator gates show the status", () => {
    Object.assign(process.env, { NODE_ENV: "production", PSYCHOLOGIST_MFA_MODE: "password_only" });
    const report = evaluateIdentityProductionGates();
    assert.equal(report.identityRateLimitReady, "NO");
    assert.match(formatIdentityProductionGates(report), /Identity rate limit store ready: NO/);
    const gate = evaluateProductionReadinessGates().gates.find((g) => g.gate === "identity rate limit store (Upstash)");
    assert.equal(gate?.status, "FAIL");

    Object.assign(process.env, GOOD);
    assert.equal(evaluateIdentityProductionGates().identityRateLimitReady, "YES");
    const ok = evaluateProductionReadinessGates().gates.find((g) => g.gate === "identity rate limit store (Upstash)");
    assert.equal(ok?.status, "BLOCKED");
    assert.match(ok?.evidence ?? "", /live check/);
  });

  it("the live probe reports reachable only when the real limiter allows, and unreachable on any store failure", async () => {
    const base = { resolveMode: () => "upstash" as const, hasCredentials: () => true, secret: () => GOOD.AUTH_SESSION_SECRET };
    assert.deepEqual(await probeIdentityRateLimitStore({ ...base, upstash: async () => ({ ok: true, allowed: true }) }), { ok: true });
    assert.deepEqual(await probeIdentityRateLimitStore({ ...base, upstash: async () => ({ ok: false, reason: "store_error" }) }), { ok: false });
    assert.deepEqual(await probeIdentityRateLimitStore({ ...base, upstash: async () => { throw new Error("x"); } }), { ok: false });
  });
});
