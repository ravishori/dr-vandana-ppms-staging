import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { loginWithPassword } from "@/lib/identity/authentication";
import { requestPasswordResetEmailOtp, verifyPasswordResetEmailOtp } from "@/lib/identity/password-reset";
import { provisionPrivilegedUser } from "@/lib/identity/provision";
import {
  createIdentityRateLimiter,
  privacySafeRateLimitKey,
  type IdentityRateLimiterDeps,
} from "@/lib/identity/rate-limit";
import { createIdentityTestWorld, type IdentityTestWorld } from "@/lib/identity/test-harness";
import {
  createIdentityRedis,
  enforceUpstashIdentityLimit,
  IDENTITY_UPSTASH_RETRIES,
  resetUpstashClientsForTests,
  setIdentityRedisForTests,
  type UpstashLimitResult,
} from "@/lib/rate-limit/upstash-store";
import { generateTestPassword } from "@/lib/testing/credentials";

const SECRET = "rate-limit-test-secret-0123456789abcdef";
const SAFE_KEY = /^[a-z0-9-]+:[0-9a-f]{32}$/;

describe("privacy-safe rate-limit keys", () => {
  it("keeps only the category readable and hashes the rest with a keyed HMAC", () => {
    const key = privacySafeRateLimitKey("login-email:dr.vandana@example.invalid", SECRET);
    assert.match(key ?? "", SAFE_KEY);
    assert.ok(key?.startsWith("login-email:"));
    for (const leak of ["vandana", "example", "invalid", "@"]) {
      assert.ok(!key?.includes(leak), leak);
    }
  });

  it("hides IP addresses and mobile numbers too, and is deterministic", () => {
    const ip = privacySafeRateLimitKey("login-ip:203.0.113.77", SECRET);
    assert.ok(!ip?.includes("203") && !ip?.includes("113"));
    assert.equal(ip, privacySafeRateLimitKey("login-ip:203.0.113.77", SECRET));
    const mobile = privacySafeRateLimitKey("reset-mobile:+919876543210", SECRET);
    assert.ok(!mobile?.includes("9876"));
  });

  it("differs per value, per category and per secret (so it cannot be looked up without the secret)", () => {
    const a = privacySafeRateLimitKey("login-email:a@example.invalid", SECRET);
    assert.notEqual(a, privacySafeRateLimitKey("login-email:b@example.invalid", SECRET));
    assert.notEqual(a, privacySafeRateLimitKey("reset-email:a@example.invalid", SECRET));
    assert.notEqual(a, privacySafeRateLimitKey("login-email:a@example.invalid", `${SECRET}-other`));
  });

  it("uses a neutral category for odd or unsafe prefixes", () => {
    for (const key of ["Login Email:a@b.c", "a@example.invalid", ":x", "x".repeat(60) + ":y"]) {
      assert.match(privacySafeRateLimitKey(key, SECRET) ?? "", /^k:[0-9a-f]{32}$/, key);
    }
  });

  it("refuses (null) without a usable secret", () => {
    for (const secret of [undefined, "", "short"]) {
      assert.equal(privacySafeRateLimitKey("login-ip:1.2.3.4", secret), null);
    }
  });
});

describe("identity limiter: fail-closed behaviour", () => {
  const allow = async (): Promise<UpstashLimitResult> => ({ ok: true, allowed: true });
  const make = (over: IdentityRateLimiterDeps = {}) =>
    createIdentityRateLimiter({
      resolveMode: () => "upstash",
      hasCredentials: () => true,
      secret: () => SECRET,
      upstash: allow,
      ...over,
    });
  const consume = (l: ReturnType<typeof make>) => l.consume("login-ip:203.0.113.5", 5, 60_000);

  it("allows when Upstash allows, and relays a denial with its retry time", async () => {
    assert.deepEqual(await consume(make()), { allowed: true });
    const denied = await consume(make({ upstash: async () => ({ ok: true, allowed: false, retryAfterSeconds: 42 }) }));
    assert.deepEqual(denied, { allowed: false, retryAfterSeconds: 42 });
  });

  it("denies when the store reports an error", async () => {
    const r = await consume(make({ upstash: async () => ({ ok: false, reason: "store_error" }) }));
    assert.equal(r.allowed, false);
  });

  it("denies when the store throws or rejects", async () => {
    const r = await consume(make({ upstash: async () => { throw new Error("boom"); } }));
    assert.equal(r.allowed, false);
  });

  it("denies in every misconfigured state, without calling the store", async () => {
    let calls = 0;
    const counting = async (): Promise<UpstashLimitResult> => { calls += 1; return { ok: true, allowed: true }; };
    assert.equal((await consume(make({ resolveMode: () => "misconfigured", upstash: counting }))).allowed, false);
    assert.equal((await consume(make({ hasCredentials: () => false, upstash: counting }))).allowed, false);
    assert.equal((await consume(make({ secret: () => undefined, upstash: counting }))).allowed, false);
    assert.equal((await consume(make({ secret: () => "short", upstash: counting }))).allowed, false);
    assert.equal(calls, 0);
  });

  it("never passes a raw identifier to the store", async () => {
    const seen: string[] = [];
    const l = make({ upstash: async (key) => { seen.push(key); return { ok: true, allowed: true }; } });
    await l.consume("login-email:dr.vandana@example.invalid", 8, 900_000);
    await l.consume("otp-send-dest:EMAIL:patient001@example.invalid", 5, 900_000);
    await l.consume("reset-mobile:+919876543210", 3, 900_000);
    assert.equal(seen.length, 3);
    for (const key of seen) {
      assert.match(key, SAFE_KEY);
      assert.ok(!/example|invalid|vandana|patient|9876|@/.test(key), key);
    }
  });
});

describe("identity limiter: shared across application instances", () => {
  /** A stand-in for one shared Redis: a fixed-window counter per key. */
  function sharedStore() {
    const counts = new Map<string, number>();
    const fn = async (key: string, max: number): Promise<UpstashLimitResult> => {
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return next > max ? { ok: true, allowed: false, retryAfterSeconds: 30 } : { ok: true, allowed: true };
    };
    return { fn, counts };
  }
  const instance = (store: ReturnType<typeof sharedStore>, secret = SECRET) =>
    createIdentityRateLimiter({ resolveMode: () => "upstash", hasCredentials: () => true, secret: () => secret, upstash: store.fn });

  it("two instances with the same secret enforce one combined limit", async () => {
    const store = sharedStore();
    const a = instance(store);
    const b = instance(store);
    const results: boolean[] = [];
    for (let i = 0; i < 8; i += 1) {
      results.push((await (i % 2 ? b : a).consume("login-email:victim@example.invalid", 5, 60_000)).allowed);
    }
    assert.deepEqual(results, [true, true, true, true, true, false, false, false]);
    assert.equal(store.counts.size, 1, "both instances addressed the same hashed key");
  });

  it("different accounts and categories stay independent", async () => {
    const store = sharedStore();
    const a = instance(store);
    const b = instance(store);
    for (let i = 0; i < 5; i += 1) await a.consume("login-email:one@example.invalid", 5, 60_000);
    assert.equal((await b.consume("login-email:one@example.invalid", 5, 60_000)).allowed, false);
    assert.equal((await b.consume("login-email:two@example.invalid", 5, 60_000)).allowed, true);
    assert.equal((await b.consume("reset-email:one@example.invalid", 5, 60_000)).allowed, true);
  });

  it("instances with DIFFERENT secrets do not share buckets (so AUTH_SESSION_SECRET must be identical everywhere)", async () => {
    const store = sharedStore();
    const a = instance(store, SECRET);
    const b = instance(store, `${SECRET}-different`);
    for (let i = 0; i < 5; i += 1) await a.consume("login-email:one@example.invalid", 5, 60_000);
    assert.equal((await b.consume("login-email:one@example.invalid", 5, 60_000)).allowed, true);
    assert.equal(store.counts.size, 2);
  });
});

describe("identity flows send only privacy-safe keys to the store", () => {
  const worlds: IdentityTestWorld[] = [];
  afterEach(async () => {
    while (worlds.length) await worlds.pop()?.close();
  });

  it("login, recovery request and OTP verification never expose email addresses or IPs", async () => {
    const w = await createIdentityTestWorld();
    worlds.push(w);
    const seen: string[] = [];
    const limiter = createIdentityRateLimiter({
      resolveMode: () => "upstash",
      hasCredentials: () => true,
      secret: () => SECRET,
      upstash: async (key) => {
        seen.push(key);
        return { ok: true, allowed: true };
      },
    });
    // The OTP service holds the same rateLimit object as the context, so patching it covers all paths.
    (w.ctx.rateLimit as { consume: typeof limiter.consume }).consume = limiter.consume.bind(limiter);

    const provisioned = await provisionPrivilegedUser(w.ctx, {
      role: "PSYCHOLOGIST",
      email: "privacy-psy@example.invalid",
      password: generateTestPassword("upstash-hardening"),
      displayName: "Synthetic Psychologist",
    });
    assert.equal(provisioned.ok, true);

    await loginWithPassword(w.ctx, { email: "privacy-psy@example.invalid", password: "wrong-password-1", ip: "203.0.113.200", expectedRole: "PSYCHOLOGIST" });
    await requestPasswordResetEmailOtp(w.ctx, { email: "privacy-psy@example.invalid", ip: "203.0.113.201" });
    await verifyPasswordResetEmailOtp(w.ctx, { email: "privacy-psy@example.invalid", code: "000000", ip: "203.0.113.202" });

    assert.ok(seen.length >= 6, `expected several limiter calls, saw ${seen.length}`);
    for (const key of seen) {
      assert.match(key, SAFE_KEY);
      assert.ok(!/privacy|example|invalid|203|113|@/.test(key), key);
    }
    const categories = new Set(seen.map((k) => k.split(":")[0]));
    for (const expected of ["login-ip", "login-email", "reset-ip", "reset-email", "reset-otp-verify-ip", "reset-otp-verify-email"]) {
      assert.ok(categories.has(expected), `category ${expected} used`);
    }
  });
});

describe("bounded, fail-closed Upstash client", () => {
  let server: Server;
  let url: string;
  let requests = 0;
  let behaviour: "hang" | "http500" | "garbage" = "hang";
  const logs: string[] = [];
  const original = { error: console.error, warn: console.warn, info: console.info };

  beforeEach(async () => {
    requests = 0;
    logs.length = 0;
    console.error = console.warn = console.info = (m: unknown) => void logs.push(String(m));
    server = createServer((req, res) => {
      requests += 1;
      req.resume();
      if (behaviour === "hang") return; // never answers
      if (behaviour === "http500") {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "ERR internal" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end("this is not json");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });
  afterEach(async () => {
    Object.assign(console, original);
    setIdentityRedisForTests(null);
    resetUpstashClientsForTests();
    server.closeAllConnections();
    await new Promise((r) => server.close(() => r(undefined)));
  });

  const useClient = (timeoutMs: number) =>
    setIdentityRedisForTests(createIdentityRedis({ url, token: "token-value-must-not-be-logged", timeoutMs }));

  it("a hanging Redis is cut off after the timeout and the request is DENIED (not allowed)", async () => {
    behaviour = "hang";
    useClient(150);
    const started = Date.now();
    const result = await enforceUpstashIdentityLimit("login-email:aaaaaaaaaaaaaaaa", 5, 60_000);
    const elapsed = Date.now() - started;
    assert.deepEqual(result, { ok: false, reason: "store_error" });
    assert.ok(elapsed >= 140, `aborted by the timeout, not instantly (${elapsed} ms)`);
    assert.ok(elapsed < 2500, `bounded: finished in ${elapsed} ms`);
    assert.ok(requests <= 1 + IDENTITY_UPSTASH_RETRIES, `at most one retry (${requests} requests)`);
  });

  it("an HTTP 500 from Redis is DENIED quickly", async () => {
    behaviour = "http500";
    useClient(500);
    const started = Date.now();
    const result = await enforceUpstashIdentityLimit("login-ip:bbbbbbbbbbbbbbbb", 5, 60_000);
    assert.deepEqual(result, { ok: false, reason: "store_error" });
    assert.ok(Date.now() - started < 2500);
    assert.ok(requests <= 1 + IDENTITY_UPSTASH_RETRIES);
  });

  it("a malformed 200 response is DENIED", async () => {
    behaviour = "garbage";
    useClient(500);
    assert.deepEqual(await enforceUpstashIdentityLimit("login-ip:cccccccccccccccc", 5, 60_000), { ok: false, reason: "store_error" });
  });

  it("missing credentials are DENIED without any request", async () => {
    const saved = { url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN };
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    try {
      resetUpstashClientsForTests();
      assert.deepEqual(await enforceUpstashIdentityLimit("login-ip:dddddddddddddddd", 5, 60_000), { ok: false, reason: "store_error" });
      assert.equal(requests, 0);
    } finally {
      if (saved.url !== undefined) process.env.UPSTASH_REDIS_REST_URL = saved.url;
      if (saved.token !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = saved.token;
    }
  });

  it("errors are logged with a fixed code only: no key, token or URL", async () => {
    behaviour = "http500";
    useClient(300);
    await enforceUpstashIdentityLimit("login-email:eeeeeeeeeeeeeeee", 5, 60_000);
    const joined = logs.join("\n");
    assert.match(joined, /UPSTASH_STORE_ERROR/);
    for (const leak of ["eeeeeeee", "token-value-must-not-be-logged", "127.0.0.1", "login-email"]) {
      assert.ok(!joined.includes(leak), leak);
    }
  });

  it("the end-to-end limiter denies while Redis hangs", async () => {
    behaviour = "hang";
    useClient(150);
    const limiter = createIdentityRateLimiter({ resolveMode: () => "upstash", hasCredentials: () => true, secret: () => SECRET });
    const started = Date.now();
    const result = await limiter.consume("login-email:victim@example.invalid", 8, 900_000);
    assert.equal(result.allowed, false);
    assert.ok(Date.now() - started < 2500);
  });

  it("the library's own 5 s fail-open timer is disabled and a 'timeout' result would still be treated as an error", () => {
    const src = readFileSync(join(process.cwd(), "src/lib/rate-limit/upstash-store.ts"), "utf8");
    const identity = src.slice(src.indexOf("export async function enforceUpstashIdentityLimit"));
    assert.match(identity.slice(0, 1200), /timeout:\s*0/);
    assert.match(identity, /result\.reason === "timeout"/);
    // The public enquiry and AI limiters keep using the original shared client.
    assert.match(src, /redisClient = Redis\.fromEnv\(\)/);
  });
});
