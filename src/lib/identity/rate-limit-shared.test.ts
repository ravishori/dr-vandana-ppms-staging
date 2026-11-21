import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createIdentityRateLimiter } from "@/lib/identity/rate-limit";

describe("identity rate limiter outside Upstash", () => {
  it("shares counters between instances, so per-request contexts cannot reset the limit", async () => {
    const saved = { STORE: process.env.APPOINTMENT_RATE_LIMIT_STORE, SECRET: process.env.AUTH_SESSION_SECRET };
    process.env.AUTH_SESSION_SECRET = "shared-limiter-test-secret-0123456789abcdef";
    delete process.env.APPOINTMENT_RATE_LIMIT_STORE;
    try {
      const key = `shared-test:${Date.now()}`;
      const first = createIdentityRateLimiter();
      const second = createIdentityRateLimiter();
      for (let i = 0; i < 3; i += 1) {
        assert.equal((await (i % 2 ? second : first).consume(key, 3, 60_000)).allowed, true);
      }
      assert.equal((await first.consume(key, 3, 60_000)).allowed, false);
      assert.equal((await createIdentityRateLimiter().consume(key, 3, 60_000)).allowed, false);
    } finally {
      if (saved.STORE !== undefined) process.env.APPOINTMENT_RATE_LIMIT_STORE = saved.STORE;
      if (saved.SECRET === undefined) delete process.env.AUTH_SESSION_SECRET;
      else process.env.AUTH_SESSION_SECRET = saved.SECRET;
    }
  });
});
