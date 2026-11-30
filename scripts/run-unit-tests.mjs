/**
 * Discover and run unit tests without relying on shell globstar.
 * GitHub Actions bash does not expand recursive globs, so a quoted
 * recursive test pattern becomes a literal path and tsx exits 1.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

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

// Optional cap on parallel test files (TEST_CONCURRENCY=4). Default is unchanged (Node's own default). A cap avoids the
// occasional out-of-memory loss of a PGlite worker when the whole suite runs in parallel on a small machine.
const cap = process.env.TEST_CONCURRENCY;
if (cap !== undefined && !/^[1-9][0-9]?$/.test(cap)) {
  console.error("TEST_CONCURRENCY must be a whole number from 1 to 99.");
  process.exit(1);
}
const concurrencyArgs = cap ? [`--test-concurrency=${cap}`] : [];

const result = spawnSync(
  process.execPath,
  ["--import", "tsx", "--test", ...concurrencyArgs, ...files],
  {
    stdio: "inherit",
    env: process.env,
  },
);

process.exit(result.status === null ? 1 : result.status);
