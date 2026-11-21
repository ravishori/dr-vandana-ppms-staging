/**
 * Operator-only identity production-gate snapshot.
 * Prints YES/NO only. Never prints secret values.
 * Do not expose this as a public HTTP route.
 */

import {
  evaluateIdentityProductionGates,
  formatIdentityProductionGates,
} from "../src/lib/identity/production-readiness";

async function main() {
  const report = evaluateIdentityProductionGates();
  process.stdout.write(`${formatIdentityProductionGates(report)}\n`);
  // Optional live check (operator opt-in): one bounded limiter call against the configured store.
  if (process.env.CHECK_UPSTASH_LIVE === "true") {
    const { probeIdentityRateLimitStore } = await import("../src/lib/identity/rate-limit-probe");
    const live = await probeIdentityRateLimitStore();
    process.stdout.write(`Identity rate limit store reachable: ${live.ok ? "YES" : "NO"}\n`);
  }
}

main().catch(() => {
  process.stdout.write("Readiness check failed to run.\n");
  process.exit(1);
});
