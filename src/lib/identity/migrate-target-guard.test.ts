import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { assertStagingMigrateTarget } from "@/lib/identity/migrate-target-guard";

const FAKE_USER = "USER";
const FAKE_PASSWORD = "PASSWORD";
const STAGING_HOST = "ep-synthetic-staging-123456.ap-southeast-1.aws.neon.tech";

function buildUrl(host: string, database: string): string {
  return `postgresql://${FAKE_USER}:${FAKE_PASSWORD}@${host}:5432/${database}`;
}

describe("identity migrate staging target guard (Neon Singapore, direct endpoint)", () => {
  it("fails when DATABASE_URL is missing", () => {
    const missing = assertStagingMigrateTarget(undefined);
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.match(missing.reason, /missing/i);
    assert.equal(assertStagingMigrateTarget("   ").ok, false);
  });

  it("fails when DATABASE_URL is malformed or not postgres", () => {
    assert.equal(assertStagingMigrateTarget("https://example.com/db").ok, false);
    assert.equal(assertStagingMigrateTarget("postgresql://%").ok, false);
  });

  it("fails for the legacy production hostname", () => {
    const result = assertStagingMigrateTarget(
      buildUrl("pg-dr-vandana-prod.postgres.database.azure.com", "ppms_staging"),
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.reason, /production/i);
      assert.match(result.reason, /pg-dr-vandana-prod/);
    }
  });

  it("fails for production-looking database names", () => {
    for (const db of ["dr_vandana_db", "ppms_production", "ppms_prod", "PPMS_PROD_COPY"]) {
      const result = assertStagingMigrateTarget(buildUrl(STAGING_HOST, db));
      assert.equal(result.ok, false, db);
      if (!result.ok) assert.match(result.reason, /production|looks like production/i);
    }
  });

  it("fails for the pooled endpoint (migrations need the direct endpoint)", () => {
    const result = assertStagingMigrateTarget(
      buildUrl("ep-synthetic-staging-123456-pooler.ap-southeast-1.aws.neon.tech", "ppms_staging"),
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.reason, /direct|pooler/i);
  });

  it("passes for the Neon Singapore direct endpoint with database ppms_staging", () => {
    const result = assertStagingMigrateTarget(buildUrl(STAGING_HOST, "ppms_staging"));
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.hostname, STAGING_HOST);
      assert.equal(result.database, "ppms_staging");
    }
  });

  it("fails for wrong environment combinations", () => {
    // staging host, other database
    assert.equal(assertStagingMigrateTarget(buildUrl(STAGING_HOST, "some_other_db")).ok, false);
    // staging database, unknown or local host
    assert.equal(assertStagingMigrateTarget(buildUrl("localhost", "ppms_staging")).ok, false);
    // Neon in another region
    assert.equal(
      assertStagingMigrateTarget(
        buildUrl("ep-synthetic-1.us-east-2.aws.neon.tech", "ppms_staging"),
      ).ok,
      false,
    );
    // the old Azure staging names are no longer accepted
    assert.equal(
      assertStagingMigrateTarget(
        buildUrl("pg-dr-vandana-staging.postgres.database.azure.com", "dr_vandana_db_staging"),
      ).ok,
      false,
    );
    // look-alike host that merely contains the suffix text
    assert.equal(
      assertStagingMigrateTarget(buildUrl("evil.example.com/.ap-southeast-1.aws.neon.tech", "ppms_staging")).ok,
      false,
    );
  });
});
