import { createIdentityRateLimiter, type IdentityRateLimiterDeps } from "@/lib/identity/rate-limit";

/**
 * One bounded limiter call through the real identity limiter and store. Used only by the operator
 * readiness script (opt-in) to prove the store is reachable. The key is a fixed non-identifying
 * label, hashed like every other key; nothing is returned except a boolean.
 */
export async function probeIdentityRateLimitStore(
  deps: IdentityRateLimiterDeps = {},
): Promise<{ ok: boolean }> {
  const limiter = createIdentityRateLimiter(deps);
  const result = await limiter.consume(`readiness-probe:${Date.now()}`, 1000, 60_000);
  return { ok: result.allowed };
}
