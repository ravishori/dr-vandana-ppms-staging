import os from "node:os";

/**
 * How many test FILES run at the same time.
 *
 * Why a default cap exists: every database-backed test file starts its own in-memory PostgreSQL (PGlite, roughly 250-300 MB
 * each). Node's own default runs (available CPUs - 1) files at once, which on a developer machine with other applications
 * open exhausts memory and kills test processes ("Fatal process out of memory"). Those crashes are environmental, but they
 * make the plain `npm test` look like a real failure. The default is therefore bounded by free memory and CPUs, never
 * above 4 (the value CI uses and that passed repeatedly), never below 1. Nothing is skipped or reduced: only the number of
 * simultaneously running files changes, and any real test failure still fails the run.
 *
 * Explicit choices always win:  TEST_CONCURRENCY=N  |  --concurrency=N  |  --serial (1)  |  --unlimited (Node's default).
 */
export const MAX_DEFAULT = 4;
const GB_PER_FILE = 2.5;

export function parseCli(argv) {
  let mode = null;
  for (const arg of argv) {
    if (arg === "--serial") mode = { kind: "fixed", value: 1 };
    else if (arg === "--unlimited") mode = { kind: "unlimited" };
    else if (/^--concurrency=[1-9][0-9]?$/.test(arg)) mode = { kind: "fixed", value: Number(arg.split("=")[1]) };
    else throw new Error(`unknown argument: ${arg}`);
  }
  return mode;
}

/** Returns { args, value, source }. Throws on an invalid TEST_CONCURRENCY. */
export function resolveTestConcurrency(env = process.env, cli = null, system = { freeBytes: os.freemem(), cpus: os.availableParallelism() }) {
  if (cli?.kind === "unlimited") return { args: [], value: null, source: "--unlimited (Node default)" };
  if (cli?.kind === "fixed") return { args: [`--test-concurrency=${cli.value}`], value: cli.value, source: "command line" };
  const cap = env.TEST_CONCURRENCY;
  if (cap !== undefined && cap !== "") {
    if (!/^[1-9][0-9]?$/.test(cap)) throw new Error("TEST_CONCURRENCY must be a whole number from 1 to 99.");
    return { args: [`--test-concurrency=${cap}`], value: Number(cap), source: "TEST_CONCURRENCY" };
  }
  const byMemory = Math.floor(system.freeBytes / 1024 ** 3 / GB_PER_FILE);
  const byCpu = system.cpus - 1;
  const value = Math.max(1, Math.min(MAX_DEFAULT, byMemory, byCpu));
  return { args: [`--test-concurrency=${value}`], value, source: "default (free memory and CPUs, at most 4)" };
}
