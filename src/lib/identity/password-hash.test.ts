import assert from "node:assert/strict";
import { scryptSync } from "node:crypto";
import { describe, it } from "node:test";

import { hashPassword, verifyPassword } from "@/lib/identity/password-hash";

describe("identity password hashing (copied from the legacy portal helper)", () => {
  it("hashes and verifies, and rejects a wrong password", async () => {
    const hash = await hashPassword("synthetic-test-password-1");
    assert.match(hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    assert.equal(await verifyPassword("synthetic-test-password-1", hash), true);
    assert.equal(await verifyPassword("synthetic-test-password-2", hash), false);
  });

  it("uses a fresh salt for every hash", async () => {
    const a = await hashPassword("same-password");
    const b = await hashPassword("same-password");
    assert.notEqual(a, b);
    assert.equal(await verifyPassword("same-password", a), true);
    assert.equal(await verifyPassword("same-password", b), true);
  });

  it("stays compatible with existing stored hashes (independent scrypt computation)", async () => {
    const salt = "00112233445566778899aabbccddeeff";
    const derived = scryptSync("existing-synthetic-password", salt, 64, { N: 16384, r: 8, p: 1 });
    const stored = `scrypt$${salt}$${derived.toString("hex")}`;
    assert.equal(await verifyPassword("existing-synthetic-password", stored), true);
    assert.equal(await verifyPassword("other-password", stored), false);
  });

  it("rejects malformed stored values without throwing", async () => {
    for (const bad of ["", "plain", "scrypt$", "scrypt$abc", "scrypt$$ff", "argon2$aa$bb", "scrypt$aa$bb$cc"]) {
      assert.equal(await verifyPassword("x", bad), false, bad);
    }
    // wrong length digest is rejected
    assert.equal(await verifyPassword("x", "scrypt$00ff$00ff"), false);
  });
});
