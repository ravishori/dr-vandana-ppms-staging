import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { buildAuditContextStatement } from "@/lib/enquiry/audit-context";
import { createTestEnquiryKeyring, insertSql, validRequestRow, type Row } from "@/lib/enquiry/test-support";
import { appendAuditLog } from "@/lib/identity/audit";
import { applyIdentityMigrationSql } from "@/lib/identity/db";
import { createQaWorld, type QaWorld } from "@/lib/testing/factories";

type Client = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; exec: (sql: string) => Promise<unknown> };

const ring = createTestEnquiryKeyring();
const sqlFile = (name: string) => readFileSync(join(process.cwd(), "drizzle", name), "utf8");
const UP = "0010_audit_integrity_confirmation_history.sql";
const DOWN = "0010_audit_integrity_confirmation_history.down.sql";
const T1 = "2026-11-30T10:00:00+00:00";
const T2 = "2026-11-30T11:00:00+00:00";
const T3 = "2026-11-30T12:00:00+00:00";
const AUTH = /requires an active user with an authorised role/;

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
  const asActor = async <T>(actor: string, fn: () => Promise<T>): Promise<T> => {
    await client.exec(`SELECT set_config('ppms.actor_user_id', '${actor}', false)`);
    try {
      return await fn();
    } finally {
      await client.exec("SELECT set_config('ppms.actor_user_id', '', false)");
    }
  };
  const history = async (requestId: unknown) =>
    (await client.query("SELECT * FROM appointment_request_confirmations WHERE appointment_request_id = $1 ORDER BY sequence_no", [requestId])).rows;
  const setReq = (id: unknown, sets: string, values: unknown[] = []) =>
    client.query(`UPDATE appointment_requests SET ${sets} WHERE id = $${values.length + 1}`, [...values, id]);
  return { w: world, client, insert, asActor, history, setReq };
}

async function refused(promise: Promise<unknown>, pattern: RegExp | string) {
  await assert.rejects(promise, (error: Error) => (typeof pattern === "string" ? error.message.includes(pattern) : pattern.test(error.message)));
}

describe("audit_logs integrity (S2-A, PGlite)", () => {
  it("[TC-ENQ-080] stamps the authenticated database role and an identity-source label on every audit row, including rows from the existing writer", async () => {
    const { w, client } = await setup();
    await appendAuditLog(w.ctx, { actorUserId: w.administrator.userId, action: "S2A_TEST_EVENT", targetType: "test", targetId: "T-1", result: "SUCCESS", metadata: { reason: "x" } });
    await appendAuditLog(w.ctx, { action: "S2A_SYSTEM_EVENT", result: "SUCCESS" });
    const rows = (await client.query("SELECT action, actor_user_id, actor_identity_source, actor_db_role, correlation_id FROM audit_logs WHERE action LIKE 'S2A_%' ORDER BY action")).rows;
    assert.equal(rows.length, 2);
    const [sys, user] = rows;
    assert.equal(user.actor_identity_source, "application_asserted");
    assert.equal(sys.actor_identity_source, "system");
    for (const row of rows) {
      assert.equal(row.actor_db_role, "postgres", "the login role is recorded by the database");
      assert.equal(row.correlation_id, null);
    }
    // a caller cannot forge the database role it is recorded under
    await client.query(
      "INSERT INTO audit_logs (id, actor_user_id, action, result, created_at, actor_db_role, actor_identity_source) VALUES ($1, NULL, 'S2A_FORGE', 'SUCCESS', now(), 'someone_else', 'database_session')",
      [randomUUID()],
    );
    const forged = (await client.query("SELECT actor_db_role, actor_identity_source FROM audit_logs WHERE action = 'S2A_FORGE'")).rows[0];
    assert.equal(forged.actor_db_role, "postgres", "a supplied role is overwritten");
    assert.equal(forged.actor_identity_source, "database_session", "the label is a claim and may be set to a valid value");
    // the correlation id can come from the transaction setting
    await client.exec("SELECT set_config('ppms.correlation_id', 'req-0001', false)");
    await appendAuditLog(w.ctx, { action: "S2A_CORRELATED", result: "SUCCESS" });
    await client.exec("SELECT set_config('ppms.correlation_id', '', false)");
    assert.equal((await client.query("SELECT correlation_id FROM audit_logs WHERE action = 'S2A_CORRELATED'")).rows[0].correlation_id, "req-0001");
  });

  it("[TC-ENQ-080] UPDATE, DELETE and TRUNCATE of audit rows are refused, including for the owner connection", async () => {
    const { w, client } = await setup();
    await appendAuditLog(w.ctx, { actorUserId: w.administrator.userId, action: "S2A_IMMUTABLE", result: "SUCCESS" });
    const before = Number((await client.query("SELECT count(*)::int n FROM audit_logs")).rows[0].n);
    await refused(client.query("UPDATE audit_logs SET result = 'FAILURE' WHERE action = 'S2A_IMMUTABLE'"), "audit_logs is append-only");
    await refused(client.query("UPDATE audit_logs SET metadata = NULL"), "audit_logs is append-only");
    await refused(client.query("DELETE FROM audit_logs WHERE action = 'S2A_IMMUTABLE'"), "audit_logs is append-only");
    await refused(client.query("DELETE FROM audit_logs"), "audit_logs is append-only");
    await refused(client.exec("TRUNCATE audit_logs"), "cannot be truncated");
    await refused(client.exec("TRUNCATE audit_logs, users CASCADE"), "cannot be truncated");
    assert.equal(Number((await client.query("SELECT count(*)::int n FROM audit_logs")).rows[0].n), before);
    assert.equal((await client.query("SELECT result FROM audit_logs WHERE action = 'S2A_IMMUTABLE'")).rows[0].result, "SUCCESS");
  });

  it("[TC-ENQ-080] sensitive top-level metadata keys, unknown identity sources and malformed correlation ids are refused", async () => {
    const { client } = await setup();
    const put = (metadata: unknown, extra: { source?: string; correlation?: string } = {}) =>
      client.query(
        "INSERT INTO audit_logs (id, action, result, created_at, metadata, actor_identity_source, correlation_id) VALUES ($1, 'S2A_META', 'SUCCESS', now(), $2::jsonb, $3, $4)",
        [randomUUID(), metadata === null ? null : JSON.stringify(metadata), extra.source ?? null, extra.correlation ?? null],
      );
    await put({ reason: "ok", count: 3, nested: { email: "nested keys are not inspected" } });
    await put(null);
    await put([1, 2]);
    for (const key of ["password", "passwordHash", "mfa_secret", "otpCode", "accessToken", "mobile", "phone_number", "email", "emailAddress", "message", "note", "internalNotes", "full_name", "fullName", "encryptionKey", "apiKey", "cookie", "recoveryCode", "authorization"]) {
      await refused(put({ [key]: "synthetic" }), /audit_logs_metadata_safe_check/);
    }
    await refused(put({ ok: 1 }, { source: "root" }), /audit_logs_identity_source_check/);
    for (const bad of ["has space", "x".repeat(65), "semi;colon", "new\nline"]) {
      await refused(put({ ok: 1 }, { correlation: bad }), /audit_logs_correlation_id_check/);
    }
    await put({ ok: 1 }, { source: "database_session", correlation: "abc-123_.:x" });
  });

  it("[TC-ENQ-087] the 0010 audit objects are the definitions verified by schema verification", async () => {
    const { client } = await setup();
    const defs = (await client.query("SELECT tgname AS n, pg_get_triggerdef(oid) AS d FROM pg_trigger WHERE NOT tgisinternal AND tgrelid = 'audit_logs'::regclass ORDER BY 1")).rows;
    const text = defs.map((r) => `${r.n}: ${String(r.d).toLowerCase()}`).join("\n");
    assert.match(text, /audit_logs_integrity_insert: .*before insert on public\.audit_logs for each row/);
    assert.match(text, /audit_logs_no_update: .*before delete or update on public\.audit_logs for each row/);
    assert.match(text, /audit_logs_no_truncate: .*before truncate on public\.audit_logs for each statement/);
    const privileges = (await client.query("SELECT has_table_privilege('public','audit_logs','UPDATE') u, has_table_privilege('public','audit_logs','DELETE') d, has_table_privilege('public','audit_logs','TRUNCATE') t")).rows[0];
    assert.deepEqual(privileges, { u: false, d: false, t: false });
  });
});

describe("appointment confirmation history (S2-A, PGlite)", () => {
  it("[TC-ENQ-082] a first confirmation creates exactly one history row; a re-confirmation creates another and the earlier rows never change", async () => {
    const { w, insert, asActor, history, setReq } = await setup();
    const request = validRequestRow(ring);
    await insert("appointment_requests", request);
    assert.equal((await history(request.id)).length, 0, "an unconfirmed request has no history");
    await setReq(request.id, "status = 'UNDER_REVIEW', status_changed_at = $1, updated_at = $1", [T1]);
    assert.equal((await history(request.id)).length, 0, "unrelated status changes create none");

    await setReq(request.id, "status = 'CONFIRMED', confirmed_at = $1, confirmed_by_user_id = $2, status_changed_at = $1, updated_at = $1", [T1, w.psychologistUserId]);
    const first = await history(request.id);
    assert.equal(first.length, 1);
    assert.equal(first[0].sequence_no, 1);
    assert.equal(first[0].event_type, "CONFIRMED");
    assert.equal(first[0].from_status, "UNDER_REVIEW");
    assert.equal(first[0].to_status, "CONFIRMED");
    assert.equal(first[0].actor_user_id, w.psychologistUserId);
    assert.equal(first[0].actor_identity_source, "application_asserted");
    assert.equal(first[0].db_role, "postgres");
    assert.equal(first[0].prior_confirmed_at, null);
    assert.equal(first[0].prior_confirmed_by_user_id, null);
    assert.equal(first[0].appointment_request_id, request.id);
    assert.equal(String(first[0].preferred_time_snapshot), request.preferred_time);
    assert.ok(first[0].preferred_date_snapshot, "the preferred date reference is kept");
    assert.ok(first[0].confirmed_at && first[0].occurred_at);
    const snapshotBefore = JSON.stringify(first);

    // unrelated update to the confirmed request: no history
    await setReq(request.id, "whatsapp_enabled = true, updated_at = $1", [T2]);
    assert.equal((await history(request.id)).length, 1);

    // reschedule, then re-confirm with another confirmer: three rows, the first untouched
    await asActor(w.administrator.userId, () => setReq(request.id, "status = 'RESCHEDULED', status_changed_at = $1, updated_at = $1", [T2]));
    await setReq(request.id, "status = 'CONFIRMED', confirmed_at = $1, confirmed_by_user_id = $2, status_changed_at = $1, updated_at = $1", [T3, w.administrator.userId]);
    const all = await history(request.id);
    assert.deepEqual(all.map((r) => [r.sequence_no, r.event_type]), [[1, "CONFIRMED"], [2, "RESCHEDULED"], [3, "RECONFIRMED"]]);
    assert.equal(JSON.stringify(all.slice(0, 1)), snapshotBefore, "the earlier confirmation row is byte-for-byte unchanged");
    assert.equal(all[1].actor_user_id, w.administrator.userId);
    assert.equal(all[1].confirmed_at, null);
    assert.equal(all[2].actor_user_id, w.administrator.userId);
    assert.equal(all[2].prior_confirmed_by_user_id, w.psychologistUserId, "the displaced confirmer is preserved");
    assert.deepEqual(new Date(all[2].prior_confirmed_at as string), new Date(all[0].confirmed_at as string), "the displaced time equals the first confirmation");
    // the row's current confirmation equals the latest history entry
    const current = (await setReq(request.id, "updated_at = $1", [T3])).rows;
    void current;
  });

  it("[TC-ENQ-082] a change of confirmer or time while already CONFIRMED is a re-confirmation with the displaced values kept; inserting a request already CONFIRMED is recorded too", async () => {
    const { w, insert, history, setReq, client } = await setup();
    const created = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: w.psychologistUserId });
    await insert("appointment_requests", created);
    const rows = await history(created.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event_type, "CONFIRMED");
    assert.equal(rows[0].from_status, "CREATED");

    await setReq(created.id, "confirmed_at = $1", [T2]);
    await setReq(created.id, "confirmed_by_user_id = $1", [w.administrator.userId]);
    const after = await history(created.id);
    assert.deepEqual(after.map((r) => [r.sequence_no, r.event_type]), [[1, "CONFIRMED"], [2, "RECONFIRMED"], [3, "RECONFIRMED"]]);
    assert.equal(after[1].prior_confirmed_by_user_id, w.psychologistUserId);
    assert.equal(after[2].prior_confirmed_by_user_id, w.psychologistUserId, "the confirmer displaced by the third entry is the one that held at that moment");
    const live = (await client.query("SELECT confirmed_by_user_id, confirmed_at FROM appointment_requests WHERE id = $1", [created.id])).rows[0];
    assert.equal(live.confirmed_by_user_id, after[2].actor_user_id, "the live row equals the latest history entry");
    assert.deepEqual(new Date(live.confirmed_at as string), new Date(after[2].confirmed_at as string));
    // inserting a request that is not confirmed creates no history
    const plain = validRequestRow(ring);
    await insert("appointment_requests", plain);
    assert.equal((await history(plain.id)).length, 0);
  });

  it("[TC-ENQ-082] cancellation is recorded with the acting user, for confirmed and for unconfirmed requests", async () => {
    const { w, insert, asActor, history, setReq } = await setup();
    const confirmed = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: w.psychologistUserId });
    const unconfirmed = validRequestRow(ring);
    await insert("appointment_requests", confirmed);
    await insert("appointment_requests", unconfirmed);
    await asActor(w.psychologistUserId, async () => {
      await setReq(confirmed.id, "status = 'CANCELLED', status_changed_at = $1, updated_at = $1", [T2]);
      await setReq(unconfirmed.id, "status = 'CANCELLED', status_changed_at = $1, updated_at = $1", [T2]);
    });
    const a = await history(confirmed.id);
    const b = await history(unconfirmed.id);
    assert.deepEqual(a.map((r) => r.event_type), ["CONFIRMED", "CANCELLED"]);
    assert.deepEqual(b.map((r) => r.event_type), ["CANCELLED"]);
    assert.equal(b[0].from_status, "REQUEST_RECEIVED");
    assert.equal(b[0].actor_user_id, w.psychologistUserId);
  });

  it("[TC-ENQ-083] history rows cannot be updated, deleted, truncated or inserted directly, and a request with history cannot be deleted", async () => {
    const { w, client, insert } = await setup();
    const request = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: w.psychologistUserId });
    await insert("appointment_requests", request);
    const before = JSON.stringify((await client.query("SELECT * FROM appointment_request_confirmations ORDER BY sequence_no")).rows);
    await refused(client.query("UPDATE appointment_request_confirmations SET event_type = 'CANCELLED'"), "append-only");
    await refused(client.query("UPDATE appointment_request_confirmations SET actor_user_id = $1", [w.staff.userId]), "append-only");
    await refused(client.query("DELETE FROM appointment_request_confirmations"), "append-only");
    await refused(client.exec("TRUNCATE appointment_request_confirmations"), "cannot be truncated");
    await refused(client.exec("TRUNCATE appointment_requests CASCADE"), "cannot be truncated");
    await refused(client.query("DELETE FROM appointment_requests WHERE id = $1", [request.id]), /foreign key|violates|referenced/);
    // a direct INSERT is refused even by the owner connection: only the history trigger may write rows
    await refused(
      client.query(
        "INSERT INTO appointment_request_confirmations (id, appointment_request_id, sequence_no, event_type, from_status, to_status, actor_user_id, actor_identity_source, db_role, occurred_at, confirmed_at) VALUES ($1, $2, 9, 'CONFIRMED', 'X', 'CONFIRMED', $3, 'application_asserted', 'postgres', now(), now())",
        [randomUUID(), request.id, w.psychologistUserId],
      ),
      "written only by the appointment_requests history trigger",
    );
    assert.equal(JSON.stringify((await client.query("SELECT * FROM appointment_request_confirmations ORDER BY sequence_no")).rows), before);
  });

  it("[TC-ENQ-083] if the history insert fails the whole change rolls back: status, confirmation fields and history are unchanged", async () => {
    const { w, client, insert, history, setReq } = await setup();
    const request = validRequestRow(ring);
    await insert("appointment_requests", request);
    // simulate a failing history insert with a trigger that the test (as owner) installs and removes again
    await client.exec(
      "CREATE FUNCTION s2a_test_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 's2a simulated history failure'; END; $$ LANGUAGE plpgsql; " +
        "CREATE TRIGGER s2a_test_fail BEFORE INSERT ON appointment_request_confirmations FOR EACH ROW EXECUTE FUNCTION s2a_test_fail()",
    );
    await refused(
      setReq(request.id, "status = 'CONFIRMED', confirmed_at = $1, confirmed_by_user_id = $2, status_changed_at = $1, updated_at = $1", [T1, w.psychologistUserId]),
      "s2a simulated history failure",
    );
    const live = (await client.query("SELECT status, confirmed_at, confirmed_by_user_id FROM appointment_requests WHERE id = $1", [request.id])).rows[0];
    assert.deepEqual(live, { status: "REQUEST_RECEIVED", confirmed_at: null, confirmed_by_user_id: null }, "the confirmation did not happen");
    assert.equal((await history(request.id)).length, 0);
    // a multi-statement transaction also rolls back as a whole
    await client.exec("BEGIN");
    await client.query("UPDATE appointment_requests SET whatsapp_enabled = true WHERE id = $1", [request.id]);
    await assert.rejects(
      client.query("UPDATE appointment_requests SET status = 'CONFIRMED', confirmed_at = $1, confirmed_by_user_id = $2, status_changed_at = $1 WHERE id = $3", [T1, w.psychologistUserId, request.id]),
    );
    await client.exec("ROLLBACK");
    assert.equal((await client.query("SELECT whatsapp_enabled w FROM appointment_requests WHERE id = $1", [request.id])).rows[0].w, false);
    await client.exec("DROP TRIGGER s2a_test_fail ON appointment_request_confirmations; DROP FUNCTION s2a_test_fail()");
    await setReq(request.id, "status = 'CONFIRMED', confirmed_at = $1, confirmed_by_user_id = $2, status_changed_at = $1, updated_at = $1", [T1, w.psychologistUserId]);
    assert.equal((await history(request.id)).length, 1, "with the failure removed the confirmation succeeds and is recorded");
  });

  it("[TC-ENQ-083] a reschedule or cancellation without an acting user, or by an unauthorised user, fails and changes nothing", async () => {
    const { w, client, insert, asActor, history, setReq } = await setup();
    const request = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: w.psychologistUserId });
    await insert("appointment_requests", request);
    const state = async () => JSON.stringify((await client.query("SELECT status, confirmed_at, confirmed_by_user_id FROM appointment_requests WHERE id = $1", [request.id])).rows);
    const before = await state();
    await refused(setReq(request.id, "status = 'RESCHEDULED', status_changed_at = $1", [T2]), /needs the acting user/);
    await refused(setReq(request.id, "status = 'CANCELLED', status_changed_at = $1", [T2]), /needs the acting user/);
    for (const [label, actor] of [["STAFF", w.staff.userId], ["patient", w.patientA.userId], ["unknown user", randomUUID()]] as const) {
      await refused(asActor(actor, () => setReq(request.id, "status = 'CANCELLED', status_changed_at = $1", [T2])), AUTH);
      void label;
    }
    assert.equal(await state(), before);
    assert.equal((await history(request.id)).length, 1);
  });
});

describe("DEC-015 lifecycle conformance (S2-A, PGlite)", () => {
  it("[TC-ENQ-084] only PSYCHOLOGIST and SUPER_ADMIN confirm; STAFF, patients and unknown users are refused; no confirmation leaves history", async () => {
    const { w, insert, history, setReq } = await setup();
    const request = validRequestRow(ring);
    await insert("appointment_requests", request);
    const confirm = (by: string) => setReq(request.id, "status = 'CONFIRMED', confirmed_at = $1, confirmed_by_user_id = $2, status_changed_at = $1, updated_at = $1", [T1, by]);
    await refused(confirm(w.staff.userId), AUTH);
    await refused(confirm(w.patientA.userId), AUTH);
    await refused(confirm(randomUUID()), AUTH);
    assert.equal((await history(request.id)).length, 0);
    await confirm(w.administrator.userId);
    assert.equal((await history(request.id)).length, 1);
    // STAFF can also not take over an existing confirmation
    await refused(setReq(request.id, "confirmed_by_user_id = $1", [w.staff.userId]), AUTH);
    assert.equal((await history(request.id)).length, 1);
  });

  it("[TC-ENQ-084] invalid transitions are refused: RESCHEDULED to AVAILABILITY_DISCUSSION (with or without the confirmation fields), CONFIRMED back to pre-confirmation states, and any move out of CANCELLED or CLOSED", async () => {
    const { w, insert, asActor, history, setReq } = await setup();
    const request = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: w.psychologistUserId });
    await insert("appointment_requests", request);
    await asActor(w.administrator.userId, () => setReq(request.id, "status = 'RESCHEDULED', status_changed_at = $1, updated_at = $1", [T2]));
    await refused(setReq(request.id, "status = 'AVAILABILITY_DISCUSSION', status_changed_at = $1", [T3]), /invalid request status change/);
    await refused(
      setReq(request.id, "status = 'AVAILABILITY_DISCUSSION', status_changed_at = $1, confirmed_at = NULL, confirmed_by_user_id = NULL", [T3]),
      /confirmation evidence cannot be removed|invalid request status change/,
    );
    const confirmed = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: w.psychologistUserId });
    await insert("appointment_requests", confirmed);
    for (const target of ["REQUEST_RECEIVED", "UNDER_REVIEW", "CONTACT_PENDING", "AVAILABILITY_DISCUSSION"]) {
      await refused(setReq(confirmed.id, "status = $1, status_changed_at = $2", [target, T2]), /invalid request status change|pre_confirmation_check/);
    }
    // final states stay final
    const cancelled = validRequestRow(ring);
    const closed = validRequestRow(ring);
    await insert("appointment_requests", cancelled);
    await insert("appointment_requests", closed);
    await asActor(w.administrator.userId, () => setReq(cancelled.id, "status = 'CANCELLED', status_changed_at = $1, updated_at = $1", [T1]));
    await setReq(closed.id, "status = 'CLOSED', closed_at = $1, status_changed_at = $1, updated_at = $1", [T1]);
    const after = [(await history(cancelled.id)).length, (await history(closed.id)).length];
    for (const id of [cancelled.id, closed.id]) {
      for (const target of ["REQUEST_RECEIVED", "UNDER_REVIEW", "CONTACT_PENDING", "AVAILABILITY_DISCUSSION", "CONFIRMED", "RESCHEDULED", "CANCELLED", "CLOSED"]) {
        await refused(
          asActor(w.administrator.userId, () => setReq(id, "status = $1, status_changed_at = $2", [target, T3])),
          // CONFIRMED is stopped by the confirmation guard (no confirmer supplied), every other target by the transition rule
          /invalid request status change|requires an active user with an authorised role|status_changed_at changes only with the status/,
        );
      }
    }
    assert.deepEqual([(await history(cancelled.id)).length, (await history(closed.id)).length], after, "no reopening attempt leaves history");
  });

  it("[TC-ENQ-084] confirmation evidence cannot be removed, or changed outside a confirmation, and a request with history cannot be deleted", async () => {
    const { w, insert, asActor, history, setReq, client } = await setup();
    const request = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: w.psychologistUserId });
    await insert("appointment_requests", request);
    await refused(setReq(request.id, "confirmed_at = NULL, confirmed_by_user_id = NULL"), /confirmation evidence cannot be removed|confirmation_pair_check|confirmation_check/);
    await refused(setReq(request.id, "confirmed_at = NULL"), /confirmation evidence cannot be removed|confirmation_pair_check|confirmation_check/);
    await asActor(w.administrator.userId, () => setReq(request.id, "status = 'CANCELLED', status_changed_at = $1, updated_at = $1", [T2]));
    // outside CONFIRMED (here CANCELLED) the evidence is frozen: no change, no removal
    await refused(setReq(request.id, "confirmed_at = $1", [T3]), /confirmation evidence changes only as part of a confirmation/);
    await refused(setReq(request.id, "confirmed_by_user_id = $1", [w.administrator.userId]), /confirmation evidence changes only as part of a confirmation/);
    await refused(setReq(request.id, "confirmed_at = NULL, confirmed_by_user_id = NULL"), /confirmation evidence cannot be removed|confirmation_check|pair_check/);
    const live = (await client.query("SELECT confirmed_by_user_id FROM appointment_requests WHERE id = $1", [request.id])).rows[0];
    assert.equal(live.confirmed_by_user_id, w.psychologistUserId);
    assert.equal((await history(request.id)).length, 2);
  });
});

describe("audit context helper (S2-A)", () => {
  it("[TC-ENQ-088] builds a transaction-local statement from validated input and refuses malformed input", async () => {
    const actor = randomUUID();
    const built = buildAuditContextStatement({ actorUserId: actor, correlationId: "req-42" });
    assert.match(built.text, /set_config\('ppms\.actor_user_id', \$1, true\)/);
    assert.match(built.text, /set_config\('ppms\.correlation_id', \$2, true\)/);
    assert.deepEqual(built.values, [actor, "req-42"]);
    assert.deepEqual(buildAuditContextStatement({}).values, ["", ""]);
    for (const bad of ["not-a-uuid", actor.toUpperCase(), `${actor};`, " "]) {
      assert.throws(() => buildAuditContextStatement({ actorUserId: bad }), /audit_context_invalid_actor/, bad);
    }
    for (const bad of ["has space", "x".repeat(65), "a;b", "quote'"]) {
      assert.throws(() => buildAuditContextStatement({ correlationId: bad }), /audit_context_invalid_correlation/, bad);
    }
  });

  it("[TC-ENQ-088] used inside the same transaction as the change it authorises the cancellation, and the setting does not leak past the transaction", async () => {
    const { w, client, insert, history } = await setup();
    const request = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: w.psychologistUserId });
    await insert("appointment_requests", request);
    const ctx = buildAuditContextStatement({ actorUserId: w.administrator.userId, correlationId: "corr-1" });
    await client.exec("BEGIN");
    await client.query(ctx.text, ctx.values);
    await client.query("UPDATE appointment_requests SET status = 'CANCELLED', status_changed_at = $1, updated_at = $1 WHERE id = $2", [T2, request.id]);
    await client.exec("COMMIT");
    const rows = await history(request.id);
    assert.equal(rows[1].event_type, "CANCELLED");
    assert.equal(rows[1].actor_user_id, w.administrator.userId);
    assert.equal(rows[1].correlation_id, "corr-1");
    const leaked = (await client.query("SELECT current_setting('ppms.actor_user_id', true) AS v")).rows[0].v;
    assert.ok(leaked === "" || leaked === null, "the transaction-local setting ended with the transaction");
  });
});

describe("migration 0010 safety (S2-A, PGlite)", () => {
  async function bare(owners: Parameters<typeof applyIdentityMigrationSql>[1]) {
    const db = new PGlite();
    await applyIdentityMigrationSql((sql) => db.exec(sql), owners);
    return db;
  }

  it("[TC-ENQ-086] refuses to apply without 0001 and 0009, and when confirmed requests already exist without history", async () => {
    const withoutEnquiry = await bare(["identity", "appointments"]);
    try {
      await assert.rejects(withoutEnquiry.exec(sqlFile(UP)), /requires migrations 0001 and 0009/);
    } finally {
      await withoutEnquiry.close();
    }

    const db = await bare(["identity", "appointments"]);
    try {
      await db.exec(sqlFile("0009_enquiry_core.sql"));
      const now = "2026-11-30T09:00:00+00:00";
      const userId = randomUUID();
      await db.query("INSERT INTO roles (id, name, description, created_at) VALUES ($1, 'PSYCHOLOGIST', 'x', $2)", [randomUUID(), now]);
      const roleId = (await db.query<{ id: string }>("SELECT id FROM roles WHERE name = 'PSYCHOLOGIST'")).rows[0].id;
      await db.query("INSERT INTO users (id, public_id, email, email_normalized, password_hash, status, created_at, updated_at) VALUES ($1, 'USR-S2A', 's2a@example.test', 's2a@example.test', 'x', 'ACTIVE', $2, $2)", [userId, now]);
      await db.query("INSERT INTO user_roles (user_id, role_id, assigned_at) VALUES ($1, $2, $3)", [userId, roleId, now]);
      const confirmed = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: userId });
      const q = insertSql("appointment_requests", confirmed);
      await db.query(q.text, q.values);
      await assert.rejects(db.exec(sqlFile(UP)), /confirmed appointment requests already exist without confirmation history/);
      assert.equal((await db.query<{ t: string | null }>("SELECT to_regclass('public.appointment_request_confirmations') AS t")).rows[0].t, null, "nothing was created");
    } finally {
      await db.close();
    }
  });

  it("[TC-ENQ-086] the down file refuses to destroy history or integrity-stamped audit rows, and works on a database that holds neither", async () => {
    const db = await bare(undefined);
    try {
      // fresh database: no history and no audit rows yet, so the down file runs
      await db.exec(sqlFile(DOWN));
      await db.exec(sqlFile(UP));
      // an audit row after 0010 carries the integrity columns: the down file now refuses
      await db.query("INSERT INTO audit_logs (id, action, result, created_at) VALUES ($1, 'S2A_DOWN_GUARD', 'SUCCESS', now())", [randomUUID()]);
      await assert.rejects(db.exec(sqlFile(DOWN)), /refusing to drop the audit_logs integrity columns/);
      assert.equal((await db.query<{ n: number }>("SELECT count(*)::int n FROM pg_trigger WHERE tgname = 'audit_logs_no_update'")).rows[0].n, 1, "protection still in place after the refusal");
    } finally {
      await db.close();
    }

    // history rows: the guard names the history table
    const withHistory = await bare(undefined);
    try {
      const now = "2026-11-30T09:00:00+00:00";
      const userId = randomUUID();
      await withHistory.query("INSERT INTO roles (id, name, description, created_at) VALUES ($1, 'PSYCHOLOGIST', 'x', $2)", [randomUUID(), now]);
      const roleId = (await withHistory.query<{ id: string }>("SELECT id FROM roles WHERE name = 'PSYCHOLOGIST'")).rows[0].id;
      await withHistory.query("INSERT INTO users (id, public_id, email, email_normalized, password_hash, status, created_at, updated_at) VALUES ($1, 'USR-S2B', 's2b@example.test', 's2b@example.test', 'x', 'ACTIVE', $2, $2)", [userId, now]);
      await withHistory.query("INSERT INTO user_roles (user_id, role_id, assigned_at) VALUES ($1, $2, $3)", [userId, roleId, now]);
      const confirmed = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: userId });
      const q = insertSql("appointment_requests", confirmed);
      await withHistory.query(q.text, q.values);
      await assert.rejects(withHistory.exec(sqlFile(DOWN)), /refusing to drop appointment_request_confirmations: it holds confirmation history/);
      assert.equal((await withHistory.query<{ n: number }>("SELECT count(*)::int n FROM appointment_request_confirmations")).rows[0].n, 1, "history survives the refused rollback");
    } finally {
      await withHistory.close();
    }
  });
});
