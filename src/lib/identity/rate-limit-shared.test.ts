import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createIdentityRateLimiter } from "@/lib/identity/rate-limit";

describe("identity rate limiter outside Upstash", () => {
  it("shares counters between instances, so per-request contexts cannot reset the limit", async () => {
    const saved = { STORE: process.env.APPOINTMENT_RATE_LIMIT_STORE };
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
    }
  });
});
