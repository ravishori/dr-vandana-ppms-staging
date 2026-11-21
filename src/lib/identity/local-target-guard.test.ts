import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { assertLocalDisposableTarget } from "@/lib/identity/local-target-guard";
import { assertStagingMigrateTarget } from "@/lib/identity/migrate-target-guard";

const ok = (url: string) => assertLocalDisposableTarget(url);
const refused = (url: string | undefined) => {
  const r = assertLocalDisposableTarget(url);
  assert.equal(r.ok, false, `should refuse: ${url}`);
  return r.ok ? "" : r.reason;
};

describe("local disposable database guard", () => {
  it("accepts only loopback hosts on an explicit non-5432 port with a ppms_local_ database", () => {
    for (const url of [
      "postgres://tester@localhost:54329/ppms_local_a1b2",
      "postgresql://tester:pw@127.0.0.1:50123/ppms_local_acceptance_01",
      "postgres://tester@[::1]:50123/ppms_local_x",
    ]) {
      const r = ok(url);
      assert.equal(r.ok, true, url);
    }
    const r = ok("postgres://tester@localhost:54329/ppms_local_a1b2");
    assert.ok(r.ok && r.database === "ppms_local_a1b2" && r.port === 54329);
  });

  it("refuses every Neon endpoint, including a ppms_local_ database name", () => {
    for (const url of [
      "postgres://u:p@ep-cool-123.ap-southeast-1.aws.neon.tech:5432/ppms_staging",
      "postgres://u:p@ep-cool-123.ap-southeast-1.aws.neon.tech:5433/ppms_local_x",
      "postgres://u:p@ep-cool-123-pooler.ap-southeast-1.aws.neon.tech:6543/ppms_local_x",
      "postgres://u:p@ep-cool-123.us-east-2.aws.neon.tech:6000/ppms_local_x",
      "postgres://u:p@neon.tech:6000/ppms_local_x",
    ]) {
      assert.match(refused(url), /hosted|localhost/i, url);
    }
  });

  it("refuses production hosts and production-like database names", () => {
    refused("postgres://u:p@pg-dr-vandana-prod.postgres.database.azure.com:6000/ppms_local_x");
    for (const name of ["dr_vandana_db", "ppms_local_prod", "ppms_local_production_copy", "ppms_local_PROD", "prod", "ppms_prod_local_x"]) {
      refused(`postgres://u@localhost:54329/${name}`);
    }
  });

  it("refuses ppms_staging and every database name that is not ppms_local_<suffix>", () => {
    for (const name of ["ppms_staging", "postgres", "template1", "ppms_local_", "ppms_local", "ppms", "ppms_local_UPPER", "ppms_local_a-b", "ppms_local_a b", "other_db", `ppms_local_${"x".repeat(41)}`]) {
      refused(`postgres://u@localhost:54329/${encodeURIComponent(name)}`);
    }
    refused("postgres://u@localhost:54329/");
    refused("postgres://u@localhost:54329");
  });

  it("refuses the system PostgreSQL port 5432, whether explicit or implied", () => {
    assert.match(refused("postgres://u@localhost:5432/ppms_local_x"), /5432/);
    assert.match(refused("postgres://u@localhost/ppms_local_x"), /port/i);
    assert.match(refused("postgres://u@127.0.0.1/ppms_local_x"), /port/i);
  });

  it("refuses remote and look-alike hosts", () => {
    for (const url of [
      "postgres://u@192.0.2.10:54329/ppms_local_x",
      "postgres://u@10.0.0.5:54329/ppms_local_x",
      "postgres://u@0.0.0.0:54329/ppms_local_x",
      "postgres://u@db.example.test:54329/ppms_local_x",
      "postgres://u@localhost.evil.test:54329/ppms_local_x",
      "postgres://localhost@evil.test:54329/ppms_local_x",
      "postgres://u@127.0.0.1.evil.test:54329/ppms_local_x",
    ]) {
      refused(url);
    }
  });

  it("refuses connection-string overrides that could redirect the connection", () => {
    for (const q of ["host=ep-x.ap-southeast-1.aws.neon.tech", "hostaddr=203.0.113.9", "port=5432", "dbname=ppms_staging", "database=dr_vandana_db", "service=prod", "options=-c%20search_path%3Dx", "user=other"]) {
      refused(`postgres://u@localhost:54329/ppms_local_x?${q}`);
    }
  });

  it("refuses missing, blank, malformed and non-postgres URLs", () => {
    for (const url of [undefined, "", "   ", "not a url", "postgres://", "mysql://u@localhost:54329/ppms_local_x", "http://localhost:54329/ppms_local_x", "localhost:54329/ppms_local_x"]) {
      refused(url);
    }
  });

  it("the existing Neon staging guard is unchanged and still refuses local databases", () => {
    for (const url of ["postgres://u@localhost:54329/ppms_local_x", "postgres://u@127.0.0.1:5432/ppms_staging"]) {
      assert.equal(assertStagingMigrateTarget(url).ok, false, url);
    }
    assert.equal(
      assertStagingMigrateTarget("postgres://u:p@ep-cool-123.ap-southeast-1.aws.neon.tech:5432/ppms_staging").ok,
      true,
    );
    assert.equal(assertLocalDisposableTarget("postgres://u:p@ep-cool-123.ap-southeast-1.aws.neon.tech:5432/ppms_staging").ok, false);
  });
});

describe("scripts apply the local guard before any connection", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

  for (const script of ["scripts/migrate-local.ts", "scripts/provision-identity-user.ts"]) {
    it(`${script} calls assertLocalDisposableTarget before opening a connection`, () => {
      const src = read(script);
      const guard = src.indexOf("assertLocalDisposableTarget(process.env.DATABASE_URL)");
      const connect = src.indexOf("postgres(");
      assert.ok(guard > 0, "guard call present");
      assert.ok(connect > guard, "guard runs before postgres()");
      assert.match(src, /APP_ENVIRONMENT/);
    });
  }

  it("scripts/migrate-identity.ts still uses only the Neon staging guard", () => {
    const src = read("scripts/migrate-identity.ts");
    assert.match(src, /assertStagingMigrateTarget\(process\.env\.DATABASE_URL\)/);
    assert.ok(!/assertLocalDisposableTarget/.test(src));
  });

  it("package.json exposes the local migration script", () => {
    assert.match(read("package.json"), /"db:migrate:local":\s*"tsx scripts\/migrate-local\.ts"/);
  });
});
