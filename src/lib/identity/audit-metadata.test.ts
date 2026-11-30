import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isSensitiveMetadataKey, MAX_METADATA_DEPTH, sanitizeMetadata } from "@/lib/identity/audit-metadata";

const audit = (m: Record<string, unknown>) => sanitizeMetadata(m, "audit");
const event = (m: Record<string, unknown>) => sanitizeMetadata(m, "security_event");

describe("recursive metadata filtering (S2-A hardening)", () => {
  it("[TC-ENQ-090] removes a sensitive top-level key", () => {
    assert.deepEqual(audit({ ok: 1, password: "x" }), { ok: 1 });
    assert.deepEqual(event({ ok: 1, otpCode: "x" }), { ok: 1 });
  });

  it("[TC-ENQ-090] removes the whole entry when a sensitive key is nested, in arrays, in arrays of arrays or deep", () => {
    assert.deepEqual(audit({ ok: 1, a: { b: { apiKey: "x" } } }), { ok: 1 });
    assert.deepEqual(audit({ ok: 1, a: [{ fine: 1 }, { token: "x" }] }), { ok: 1 });
    assert.deepEqual(audit({ ok: 1, a: [[{ otp: "x" }]] }), { ok: 1 });
    assert.deepEqual(audit({ ok: 1, a: [[[[{ deeper: { Authorization: "x" } }]]]] }), { ok: 1 });
    assert.deepEqual(event({ ok: 1, a: [{ nested: { recoveryCode: "x" } }] }), { ok: 1 });
  });

  it("[TC-ENQ-090] a mixed structure keeps the safe entries and drops only the entries that hold an unsafe subtree", () => {
    const result = audit({ keep1: { a: [1, 2, { b: "ok" }] }, drop: { a: { password: "x" }, b: 1 }, keep2: "text", drop2: [{ cookie: "c" }] });
    assert.deepEqual(result, { keep1: { a: [1, 2, { b: "ok" }] }, keep2: "text" });
  });

  it("[TC-ENQ-090] case and separator variations of the supported policy are caught", () => {
    for (const key of ["PASSWORD", "Password_Hash", "accessToken", "E-Mail", "email", "Full_Name", "fullName", "API_KEY", "ApiKey", "Recovery_Code", "SESSION", "Code", "COOKIE", "mfaSecret"]) {
      assert.deepEqual(audit({ keep: 1, x: { [key]: "v" } }), { keep: 1 }, key);
    }
    // the security-event list is the original one: mfaRequired and email are still ordinary there
    assert.deepEqual(event({ mfaRequired: true, email: "kept" }), { mfaRequired: true, email: "kept" });
    assert.equal(isSensitiveMetadataKey("mobile", "audit"), true);
    assert.equal(isSensitiveMetadataKey("mobile", "security_event"), false);
  });

  it("[TC-ENQ-090] safe metadata of every JSON type passes unchanged, including nulls, booleans and numbers", () => {
    const safe = { n: null, t: true, f: false, num: 3.5, zero: 0, text: "ordinary", list: [1, "two", null, { ok: false }], nested: { a: { b: [] } }, empty: {} };
    assert.deepEqual(audit(safe), safe);
    assert.deepEqual(event(safe), safe);
    assert.equal(audit(undefined as never), undefined);
  });

  it("[TC-ENQ-090] the string-length limit now applies at every depth, and over-deep or non-JSON values are dropped", () => {
    const long = "x".repeat(501);
    assert.deepEqual(audit({ ok: 1, long }), { ok: 1 });
    assert.deepEqual(audit({ ok: 1, a: { b: [long] } }), { ok: 1 });
    assert.deepEqual(audit({ edge: "x".repeat(500) }), { edge: "x".repeat(500) });
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < MAX_METADATA_DEPTH + 2; i++) deep = { n: deep };
    assert.deepEqual(audit({ ok: 1, deep }), { ok: 1 });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    assert.deepEqual(audit({ ok: 1, cyclic }), { ok: 1 });
    assert.deepEqual(audit({ ok: 1, fn: () => 1, big: BigInt(1) }), { ok: 1 });
  });

  it("[TC-ENQ-090] removed values are never echoed: the filter returns data only and has no logging side effect", () => {
    const original = console.log;
    const seen: unknown[] = [];
    console.log = (...args: unknown[]) => seen.push(args);
    try {
      audit({ a: { password: "SYNTHETIC_SECRET_VALUE" } });
    } finally {
      console.log = original;
    }
    assert.equal(seen.length, 0);
  });
});

describe("custom serialisation cannot introduce sensitive keys (S2-A final remediation F-3)", () => {
  class WithToJson {
    visible = 1;
    constructor(private readonly produced: unknown) {}
    toJSON() {
      return this.produced;
    }
  }
  const SECRET = "SYNTHETIC_SECRET_VALUE";

  it("[TC-ENQ-092] a toJSON() that returns sensitive keys is removed, for every supported key family, in both policies", () => {
    for (const key of ["password", "token", "otp", "secret", "Authorization", "recoveryCode", "cookie", "session", "code"]) {
      for (const policy of ["audit", "security_event"] as const) {
        const result = sanitizeMetadata({ keep: 1, entry: new WithToJson({ [key]: SECRET }) }, policy);
        assert.deepEqual(result, { keep: 1 }, `${policy}/${key}`);
      }
    }
  });

  it("[TC-ENQ-092] nested toJSON() objects, arrays of them, and toJSON() returning arrays or long strings are caught after normalisation", () => {
    assert.deepEqual(audit({ keep: 1, a: { b: new WithToJson({ token: SECRET }) } }), { keep: 1 });
    assert.deepEqual(audit({ keep: 1, a: [1, new WithToJson([[{ otp: SECRET }]])] }), { keep: 1 });
    assert.deepEqual(audit({ keep: 1, a: new WithToJson("x".repeat(501)) }), { keep: 1 });
    assert.deepEqual(audit({ keep: 1, a: new WithToJson({ nested: { deeper: [{ Password: SECRET }] } }) }), { keep: 1 });
    // a toJSON() that returns something safe is stored as that safe value
    assert.deepEqual(audit({ a: new WithToJson({ count: 2 }) }), { a: { count: 2 } });
  });

  it("[TC-ENQ-092] what is stored is the normalised plain data: Date becomes its ISO string, undefined and function members disappear", () => {
    const result = audit({ when: new Date(0), gone: undefined, nested: { fn: () => 1, ok: true, undef: undefined } });
    assert.deepEqual(result, { when: "1970-01-01T00:00:00.000Z", nested: { ok: true } });
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result, "stored form equals filtered form");
  });

  it("[TC-ENQ-092] unserialisable values are dropped without leaking: throwing toJSON, throwing getter, cycle, cycle through toJSON, BigInt", () => {
    const messages: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => messages.push(args.join(" "));
    try {
      const throwing = { toJSON() { throw new Error(SECRET); } };
      const getter = Object.defineProperty({}, "x", { enumerable: true, get() { throw new Error(SECRET); } });
      const cyclic: Record<string, unknown> = {};
      cyclic.self = { inner: cyclic };
      const viaToJson = { toJSON() { return cyclic; } };
      assert.deepEqual(audit({ keep: 1, throwing, getter, cyclic, viaToJson, big: BigInt(1) }), { keep: 1 });
    } finally {
      console.error = original;
    }
    assert.deepEqual(messages, []);
  });

  it("[TC-ENQ-092] the depth limit, the 500-character limit and ordinary safe metadata are unchanged", () => {
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < MAX_METADATA_DEPTH + 2; i++) deep = { n: deep };
    assert.deepEqual(audit({ ok: 1, deep }), { ok: 1 });
    assert.deepEqual(audit({ ok: 1, long: "x".repeat(501), edge: "x".repeat(500) }), { ok: 1, edge: "x".repeat(500) });
    const safe = { n: null, t: true, num: 3.5, text: "ordinary", list: [1, "two", null, { ok: false }], nested: { a: { b: [] } } };
    assert.deepEqual(audit(safe), safe);
    assert.deepEqual(event({ mfaRequired: true, reason: "rate_limited" }), { mfaRequired: true, reason: "rate_limited" });
  });
});
