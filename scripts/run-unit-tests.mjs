/**
 * Discover and run unit tests without relying on shell globstar.
 * GitHub Actions bash does not expand recursive globs, so a quoted
 * recursive test pattern becomes a literal path and tsx exits 1.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { parseCli, resolveTestConcurrency } from "./lib/test-concurrency.mjs";

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      walk(path, acc);
    } else if (name.endsWith(".test.ts")) {
      acc.push(path);
    }
  }
  return acc;
}

// src/data holds the Ask AI knowledge tests that production already ran.
const files = [
  ...walk(join(process.cwd(), "src/lib")),
  ...walk(join(process.cwd(), "src/data")),
].sort();
if (files.length === 0) {
  console.error("No unit test files found under src/lib or src/data");
  process.exit(1);
}

// Number of test files run in parallel: see scripts/lib/test-concurrency.mjs (bounded default, explicit overrides).
let plan;
try {
  plan = resolveTestConcurrency(process.env, parseCli(process.argv.slice(2)));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
console.log(`unit tests: ${files.length} files, concurrency ${plan.value ?? "unlimited"} (${plan.source})`);
const concurrencyArgs = plan.args;

const result = spawnSync(
  process.execPath,
  ["--import", "tsx", "--test", ...concurrencyArgs, ...files],
  {
    stdio: "inherit",
    env: process.env,
  },
);

process.exit(result.status === null ? 1 : result.status);
