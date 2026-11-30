import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { FIXED_SEARCH_PATH_FUNCTIONS, verifyEnquirySchema } from "@/lib/enquiry/schema-verification";
import { createTestEnquiryKeyring, insertSql, validRequestRow, type Row } from "@/lib/enquiry/test-support";
import { appendAuditLog } from "@/lib/identity/audit";
import { createQaWorld, type QaWorld } from "@/lib/testing/factories";

type Client = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; exec: (sql: string) => Promise<unknown> };

const ring = createTestEnquiryKeyring();
const sqlFile = (name: string) => readFileSync(join(process.cwd(), "drizzle", name), "utf8");
const UP = "0011_s2a_audit_metadata_identity_hardening.sql";
const DOWN = "0011_s2a_audit_metadata_identity_hardening.down.sql";
const T1 = "2026-11-30T10:00:00+00:00";
const T2 = "2026-11-30T11:00:00+00:00";
const SECRET = "SYNTHETIC_SECRET_VALUE";

let world: QaWorld | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});

async function setup() {
  world = await createQaWorld();
  const client = (world.ctx.db as unknown as { $client: Client }).$client;
  const insert = (table: string, row: Row) => {
    const q = insertSql(table, row);
    return client.query(q.text, q.values);
  };
  return { w: world, client, insert };
}

async function refused(promise: Promise<unknown>, pattern: RegExp | string) {
  await assert.rejects(promise, (error: Error) => (typeof pattern === "string" ? error.message.includes(pattern) : pattern.test(error.message)));
}

const ins = (client: Client, tag: string, actor: string | null, source: string | null, metadata: unknown = undefined) =>
  client.query(
    "INSERT INTO audit_logs (id, actor_user_id, action, result, created_at, metadata, actor_identity_source) VALUES ($1, $2, $3, 'SUCCESS', now(), $4::jsonb, $5)",
    [randomUUID(), actor, tag, metadata === undefined ? null : JSON.stringify(metadata), source],
  );
const stored = async (client: Client, tag: string) =>
  (await client.query("SELECT actor_user_id, actor_identity_source, actor_db_role FROM audit_logs WHERE action = $1", [tag])).rows;

describe("S2-A hardening (migration 0011, PGlite): database-derived identity source", () => {
  it("[TC-ENQ-089] the identity source is derived by the database; a caller-supplied different value is refused and nothing is stored", async () => {
    const { w, client } = await setup();
    const admin = w.administrator.userId;
    await ins(client, "S2A_SRC_1", admin, null);
    assert.deepEqual((await stored(client, "S2A_SRC_1")).map((r) => r.actor_identity_source), ["application_asserted"]);
    await ins(client, "S2A_SRC_2", admin, "application_asserted");
    assert.deepEqual((await stored(client, "S2A_SRC_2")).map((r) => r.actor_identity_source), ["application_asserted"]);
    const cases: [string, string | null, string | null][] = [
      ["S2A_SRC_3", admin, "system"],
      ["S2A_SRC_4", admin, "database_session"],
      ["S2A_SRC_5", null, "application_asserted"],
      ["S2A_SRC_6", null, "database_session"],
      ["S2A_SRC_8", admin, "root"],
      ["S2A_SRC_9", null, "root"],
    ];
    for (const [tag, actor, source] of cases) {
      await refused(ins(client, tag, actor, source), /derived by the database and cannot be supplied/);
      assert.deepEqual(await stored(client, tag), [], `${tag}: nothing persisted`);
    }
    await ins(client, "S2A_SRC_7", null, "system");
    await ins(client, "S2A_SRC_7B", null, null);
    assert.deepEqual((await stored(client, "S2A_SRC_7")).map((r) => r.actor_identity_source), ["system"]);
    assert.deepEqual((await stored(client, "S2A_SRC_7B")).map((r) => r.actor_identity_source), ["system"]);
    assert.equal((await stored(client, "S2A_SRC_1"))[0].actor_db_role, "postgres", "the login role is still stamped independently");
    // attribution cannot be altered after insertion
    await refused(client.query("UPDATE audit_logs SET actor_identity_source = 'system' WHERE action = 'S2A_SRC_1'"), "audit_logs is append-only");
    await refused(client.query("UPDATE audit_logs SET actor_db_role = 'x', actor_user_id = NULL WHERE action = 'S2A_SRC_1'"), "audit_logs is append-only");
    assert.deepEqual((await stored(client, "S2A_SRC_1")).map((r) => [r.actor_user_id, r.actor_identity_source]), [[admin, "application_asserted"]]);
  });

  it("[TC-ENQ-089] the existing writer is unchanged: an actor labels application_asserted, no actor labels system", async () => {
    const { w, client } = await setup();
    await appendAuditLog(w.ctx, { actorUserId: w.administrator.userId, action: "S2A_WRITER_USER", result: "SUCCESS" });
    await appendAuditLog(w.ctx, { action: "S2A_WRITER_SYSTEM", result: "SUCCESS" });
    assert.deepEqual((await stored(client, "S2A_WRITER_USER")).map((r) => r.actor_identity_source), ["application_asserted"]);
    assert.deepEqual((await stored(client, "S2A_WRITER_SYSTEM")).map((r) => r.actor_identity_source), ["system"]);
  });

  it("[TC-ENQ-089] confirmation-history attribution stays application_asserted with the database role recorded", async () => {
    const { w, client, insert } = await setup();
    const request = validRequestRow(ring);
    await insert("appointment_requests", request);
    const admin = w.administrator.userId;
    await client.query("UPDATE appointment_requests SET status = 'CONFIRMED', confirmed_at = $1, confirmed_by_user_id = $2, status_changed_at = $1, updated_at = $1 WHERE id = $3", [T1, admin, request.id]);
    await client.exec(`SELECT set_config('ppms.actor_user_id', '${admin}', false)`);
    await client.query("UPDATE appointment_requests SET status = 'CANCELLED', status_changed_at = $1, updated_at = $1 WHERE id = $2", [T2, request.id]);
    await client.exec("SELECT set_config('ppms.actor_user_id', '', false)");
    const rows = (await client.query("SELECT event_type, actor_identity_source, db_role, actor_user_id FROM appointment_request_confirmations WHERE appointment_request_id = $1 ORDER BY sequence_no", [request.id])).rows;
    assert.deepEqual(rows.map((r) => [r.event_type, r.actor_identity_source, r.db_role, r.actor_user_id]), [
      ["CONFIRMED", "application_asserted", "postgres", admin],
      ["CANCELLED", "application_asserted", "postgres", admin],
    ]);
  });
});

describe("S2-A hardening (migration 0011, PGlite): recursive metadata guard, fixed search paths, rollback", () => {
  it("[TC-ENQ-090] nested, array and deep sensitive metadata keys are refused by the database and the error carries no value", async () => {
    const { client } = await setup();
    const unsafe: [string, unknown][] = [
      ["top", { password: SECRET }],
      ["nested", { a: { b: { apiKey: SECRET } } }],
      ["array of objects", { a: [{ ok: 1 }, { otp: SECRET }] }],
      ["array of arrays", { a: [[{ token: SECRET }]] }],
      ["top-level array", [{ cookie: SECRET }]],
      ["top-level array of arrays", [[[{ authorization: SECRET }]]]],
      ["mixed safe and unsafe", { safe: { fine: [1, 2, { ok: true }] }, bad: { list: [{ note: SECRET }] } }],
      ["deep", { l1: { l2: { l3: { l4: { l5: [{ l6: { Recovery_Code: SECRET } }] } } } } }],
      ["case and separator variants", { x: { "E-Mail": SECRET } }],
      ["exact session key", { x: [{ SESSION: SECRET }] }],
      ["exact code key", { x: { Code: SECRET } }],
      ["full name", { x: { fullName: SECRET } }],
    ];
    for (const [label, metadata] of unsafe) {
      await assert.rejects(ins(client, "S2A_NEST", null, null, metadata), (error: Error) => {
        assert.match(error.message, /audit_logs_metadata_safe_check/, label);
        assert.ok(!error.message.includes(SECRET), `${label}: the error does not echo the value`);
        return true;
      });
    }
    assert.deepEqual(await stored(client, "S2A_NEST"), [], "nothing unsafe was persisted");
    const safe: unknown[] = [{ n: null, t: true, f: false, num: 3.5, text: "ordinary", list: [1, "two", null, { ok: false }], nested: { a: { b: [] } } }, {}, [], [[]], "just a string", 7, true, null];
    for (const metadata of safe) {
      await client.query("INSERT INTO audit_logs (id, action, result, created_at, metadata) VALUES ($1, 'S2A_NEST_OK', 'SUCCESS', now(), $2::jsonb)", [randomUUID(), JSON.stringify(metadata)]);
    }
    assert.equal((await stored(client, "S2A_NEST_OK")).length, safe.length);
  });

  it("[TC-ENQ-090] every S2-A function has the fixed search path and the metadata guard is verified by a behavioural probe", async () => {
    const { client } = await setup();
    const rows = (await client.query("SELECT proname AS n, coalesce(proconfig::text, '') AS c FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'public'")).rows;
    for (const name of FIXED_SEARCH_PATH_FUNCTIONS) {
      assert.match(String(rows.find((r) => r.n === name)?.c), /search_path=pg_catalog, pg_temp/, name);
    }
    const report = await verifyEnquirySchema(async (text) => (await client.query(text)).rows);
    assert.equal(report.checks.find((c) => c.name === "behaviour:audit-metadata-guard-is-recursive")?.status, "PASS");
    assert.equal(report.checks.find((c) => c.name === "function-search-path:appointment_requests_confirmation_history")?.status, "PASS");
    assert.equal(report.checks.find((c) => c.name === "function-search-path:enquiry_require_user")?.status, "PASS");
    // tampering: a function that searches public is detected
    await client.exec("ALTER FUNCTION audit_logs_integrity_insert() SET search_path = pg_catalog, public");
    const tampered = await verifyEnquirySchema(async (text) => (await client.query(text)).rows);
    assert.equal(tampered.checks.find((c) => c.name === "function-search-path:audit_logs_integrity_insert")?.status, "FAIL");
  });

  it("[TC-ENQ-086] 0011 refuses to apply without 0010; its down file restores the 0010 behaviour and loses no evidence; re-applying is safe", async () => {
    const { w, client } = await setup();
    await appendAuditLog(w.ctx, { actorUserId: w.administrator.userId, action: "S2A_KEEP", result: "SUCCESS" });
    const count = async () => Number((await client.query("SELECT count(*)::int n FROM audit_logs")).rows[0].n);
    const before = await count();
    await client.exec(sqlFile(DOWN));
    assert.equal(await count(), before, "no audit row is lost by the rollback");
    // 0010 behaviour (documented as the weaker one): a supplied label is kept and nested keys are not inspected
    await ins(client, "S2A_OLD", w.administrator.userId, "database_session", { a: { password: "x" } });
    assert.deepEqual((await stored(client, "S2A_OLD")).map((r) => r.actor_identity_source), ["database_session"]);
    // re-applying refuses while a legacy row would fail the stricter check (evidence is never rewritten)
    await refused(client.exec(sqlFile(UP)), /hold nested sensitive metadata keys/);
    assert.equal(await count(), before + 1);
  });

  it("[TC-ENQ-086] 0011 applies cleanly twice on a database that has 0010 and stops on a database without it", async () => {
    const { client } = await setup();
    await client.exec(sqlFile(UP));
    await client.exec(sqlFile(UP));
    const { PGlite } = await import("@electric-sql/pglite");
    const bare = new PGlite();
    try {
      await refused(bare.exec(sqlFile(UP)), /requires migration 0010/);
    } finally {
      await bare.close();
    }
  });
});
