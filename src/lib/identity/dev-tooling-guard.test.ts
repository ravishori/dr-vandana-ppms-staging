import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { evaluateIdentityRateLimitReadiness } from "@/config/rate-limit-readiness";

const root = process.cwd();

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      sourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

describe("development-only tooling cannot run in staging or production", () => {
  for (const env of [
    { APP_ENVIRONMENT: "staging" },
    { APP_ENVIRONMENT: "production" },
    { NODE_ENV: "production" },
  ]) {
    it(`the local mail sink refuses to start with ${JSON.stringify(env)}`, () => {
      const result = spawnSync(process.execPath, [path.join(root, "scripts", "dev-smtp-sink.mjs")], {
        env: { ...process.env, SMTP_SINK_PORT: "0", SMTP_SINK_HTTP_PORT: "0", ...env } as NodeJS.ProcessEnv,
        encoding: "utf8",
        timeout: 15_000,
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /refuses to run/);
    });
  }

  it("application code never imports the sink or the test OTP provider outside the guarded selector, seed library and test harness", () => {
    const allowedTestProvider = new Set(["otp.ts", "select.ts", "staging-seed.ts", "test-harness.ts"]);
    for (const file of sourceFiles(path.join(root, "src"))) {
      const text = readFileSync(file, "utf8");
      assert.equal(/dev-smtp-sink/.test(text), false, file);
      if (/createTestOtpProvider/.test(text)) {
        assert.equal(allowedTestProvider.has(path.basename(file)), true, file);
      }
    }
  });

  it("any production build without a distributed rate-limit store is reported as misconfigured (identity fails closed)", () => {
    const missing = evaluateIdentityRateLimitReadiness({ NODE_ENV: "production", AUTH_SESSION_SECRET: "x".repeat(40) });
    assert.equal(missing.status, "MISCONFIGURED");
    const hostedStaging = evaluateIdentityRateLimitReadiness({
      NODE_ENV: "production",
      APP_ENVIRONMENT: "staging",
      AUTH_SESSION_SECRET: "x".repeat(40),
    });
    assert.equal(hostedStaging.status, "MISCONFIGURED");
    assert.equal(evaluateIdentityRateLimitReadiness({ NODE_ENV: "development" }).status, "NOT_REQUIRED");
  });
});
