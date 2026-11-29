/**
 * Live link check for the official evidence sources (needs internet). Run: npm run test:network
 * Fails (exit 1) if any URL does not resolve to an official host. Never skipped silently: this is its own command.
 *
 * Why this exists outside the unit suite: Node 24 gives every connection attempt only 250 ms by default
 * (net.setDefaultAutoSelectFamilyAttemptTimeout). nih.gov answers over IPv4 in roughly 0.9-1.4 s and IPv6 is unreachable on
 * many networks, so Node's fetch aborts the only viable attempt with ETIMEDOUT while curl simply waits. We raise the attempt
 * timeout here and retry once, so a slow-but-healthy site passes and a genuinely broken link still fails.
 */
import net from "node:net";

import {
  PHASE4_FINAL_HOST,
  PHASE4_SOURCE_URLS,
  PILOT_FINAL_HOST,
  PILOT_SOURCE_URLS,
  validateSourceUrl,
  type SourceUrlFetch,
} from "../src/data/ai/knowledge/source-urls";

net.setDefaultAutoSelectFamilyAttemptTimeout(5_000);

const liveFetch: SourceUrlFetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });

async function checkOnce(url: string, host: RegExp) {
  try {
    return await validateSourceUrl(url, host, liveFetch);
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause?.code ?? (error as Error).name;
    return { url, ok: false, reason: `network error ${cause}` };
  }
}

async function main() {
  const targets: [string, RegExp][] = [
    ...PILOT_SOURCE_URLS.map((u): [string, RegExp] => [u, PILOT_FINAL_HOST]),
    ...PHASE4_SOURCE_URLS.map((u): [string, RegExp] => [u, PHASE4_FINAL_HOST]),
  ];
  let failed = 0;
  for (const [url, host] of targets) {
    let result = await checkOnce(url, host);
    if (!result.ok) {
      result = await checkOnce(url, host);
    }
    console.log(`${result.ok ? "ok  " : "FAIL"} ${url}${result.reason ? ` (${result.reason})` : ""}`);
    if (!result.ok) failed += 1;
  }
  console.log(`${targets.length - failed}/${targets.length} sources resolved`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
