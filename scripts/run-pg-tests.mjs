/**
 * Runs every `*.pg.test.ts` file serially against the database in APPOINTMENT_PG_URL.
 *   npm run test:pg
 * Fails (exit 1) when the URL is missing, when no file is discovered, or when any file reports zero tests, a skip or a
 * failure. The destructive-test guard inside each file still refuses any database that is not a disposable local
 * `ppms_local_*` database or the exact CI service container.
 */
import { spawnSync } from "node:child_process";

import { REPORTER_ARGS, discoverPgTests, evaluate, summarize } from "./lib/pg-test-runner.mjs";

const root = process.cwd();
const files = discoverPgTests(root);
const results = [];
// a runner started from inside another node:test process would inherit this and emit a non-TAP stream
const childEnv = { ...process.env };
delete childEnv.NODE_TEST_CONTEXT;

// presence check only: the connection itself is made, and guarded, inside each *.pg.test.ts
const { APPOINTMENT_PG_URL: pgUrl } = process.env;
if (!pgUrl) {
  console.error("test:pg FAILED: APPOINTMENT_PG_URL is not set. PostgreSQL tests are never skipped silently.");
  process.exit(1);
}

for (const file of files) {
  const run = spawnSync(process.execPath, ["--import", "tsx", "--test", ...REPORTER_ARGS, "--test-concurrency=1", file], {
    cwd: root,
    encoding: "utf8",
    env: childEnv,
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  const summary = summarize(output);
  results.push({ file, exitCode: run.status ?? 1, summary });
  console.log(`${file}: tests ${summary.tests} pass ${summary.pass} fail ${summary.fail} skipped ${summary.skipped} cancelled ${summary.cancelled} (${summary.format ?? "unparsed"}) exit ${run.status}`);
  if (run.status !== 0) process.stderr.write(output.split("\n").slice(-60).join("\n"));
}

const problems = evaluate(files, results);
if (problems.length > 0) {
  console.error(`test:pg FAILED (${problems.length}):`);
  for (const problem of problems) console.error(` - ${problem}`);
  process.exit(1);
}
const total = results.reduce((sum, r) => sum + (r.summary.tests ?? 0), 0);
console.log(`test:pg OK: ${files.length} files, ${total} tests, 0 skipped, 0 failed.`);
