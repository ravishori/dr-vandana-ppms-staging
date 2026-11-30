import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { FIXED_SEARCH_PATH_FUNCTIONS, verifyEnquiryApplicationRole, verifyEnquirySchema } from "@/lib/enquiry/schema-verification";
import { createTestEnquiryKeyring, insertSql, validRequestRow, type Row } from "@/lib/enquiry/test-support";
import { seedIdentityCatalog } from "@/lib/identity/catalog";
import { applyIdentityMigrationSql, practiceSchema, type IdentityDb } from "@/lib/identity/db";
import { assertDestructiveTestTarget, resolveDestructiveTestTarget } from "@/lib/identity/destructive-test-guard";

// Destructive tests run only against a validated disposable database (throws otherwise).
const { url, enabled } = resolveDestructiveTestTarget();
const ring = createTestEnquiryKeyring();
const T1 = "2026-11-30T10:00:00+00:00";
const T2 = "2026-11-30T11:00:00+00:00";
const AUTH = /requires an active user with an authorised role/;
const APP_ROLE = "ppms_s2a_app_role";
const ATTACKER_ROLE = "ppms_s2a_attacker_role";
const TEST_ROLES = [APP_ROLE, ATTACKER_ROLE];
const EVIL_SCHEMA = "s2a_evil_schema";
const migration = (name: string) => readFileSync(join(process.cwd(), "drizzle", name), "utf8");

describe("S2-A on real PostgreSQL: audit integrity, confirmation history and adversarial roles", { skip: !enabled }, () => {
  let sql: ReturnType<typeof postgres>;
  let pool: ReturnType<typeof postgres>;
  const people: Record<"psychologist" | "administrator" | "staff" | "patient", string> = {
    psychologist: randomUUID(),
    administrator: randomUUID(),
    staff: randomUUID(),
    patient: randomUUID(),
  };

  const failing = (report: { checks: { name: string; status: string }[] }) => report.checks.filter((c) => c.status === "FAIL").map((c) => c.name);
  const verify = () => verifyEnquirySchema(async (text) => (await sql.unsafe(text)) as unknown as Record<string, unknown>[]);
  const verifyRole = (role: string) => verifyEnquiryApplicationRole(async (text) => (await sql.unsafe(text)) as unknown as Record<string, unknown>[], role);

  async function insertRequest(row: Row) {
    const q = insertSql("appointment_requests", row);
    return sql.unsafe(q.text, q.values as never[]);
  }
  async function refused(promise: PromiseLike<unknown>, pattern: RegExp) {
    await assert.rejects(Promise.resolve(promise), (error: Error) => pattern.test(error.message));
  }
  const as = <T>(role: string, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> =>
    sql.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL SESSION AUTHORIZATION ${role}`);
      return fn(tx) as Promise<T>;
    }) as Promise<T>;
  const history = async (id: unknown) =>
    sql`SELECT * FROM appointment_request_confirmations WHERE appointment_request_id = ${id as string} ORDER BY sequence_no`;

  async function seedUsers() {
    const now = new Date().toISOString();
    const roleOf = async (name: string) => (await sql`SELECT id FROM roles WHERE name = ${name}`)[0].id as string;
    const roleFor: Record<keyof typeof people, string> = { psychologist: "PSYCHOLOGIST", administrator: "SUPER_ADMIN", staff: "STAFF", patient: "PATIENT" };
    for (const [key, id] of Object.entries(people)) {
      await sql`INSERT INTO users (id, public_id, email, email_normalized, password_hash, status, created_at, updated_at)
                VALUES (${id}, ${`USR-${key}`}, ${`${key}@example.test`}, ${`${key}@example.test`}, 'x', 'ACTIVE', ${now}, ${now})`;
      await sql`INSERT INTO user_roles (user_id, role_id, assigned_at) VALUES (${id}, ${await roleOf(roleFor[key as keyof typeof people])}, ${now})`;
    }
  }

  before(async () => {
    if (!url) return;
    sql = postgres(url, { max: 1, prepare: false });
    assertDestructiveTestTarget(url);
    await sql.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
    await dropTestObjects();
    await applyIdentityMigrationSql((statement) => sql.unsafe(statement));
    await seedIdentityCatalog(drizzle(sql, { schema: practiceSchema }) as unknown as IdentityDb, new Date());
    await seedUsers();
    pool = postgres(url, { max: 8, prepare: false });
    for (const role of TEST_ROLES) await sql.unsafe(`CREATE ROLE ${role} NOLOGIN`);
    await sql.unsafe(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}, ${ATTACKER_ROLE}`);
    // the intended least-privilege runtime role (decision DEC-020) ...
    await sql.unsafe(`GRANT SELECT, INSERT, UPDATE ON enquiries, appointment_requests, data_key_registry TO ${APP_ROLE}`);
    await sql.unsafe(`GRANT SELECT, INSERT ON enquiry_activities, audit_logs TO ${APP_ROLE}`);
    await sql.unsafe(`GRANT SELECT ON appointment_request_confirmations TO ${APP_ROLE}`);
    // ... and a deliberately over-privileged role that must still be held back by the triggers
    await sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON audit_logs, appointment_requests, appointment_request_confirmations TO ${ATTACKER_ROLE}`);
    await sql.unsafe(`GRANT CREATE ON SCHEMA public TO ${ATTACKER_ROLE}`);
  });

  async function dropTestObjects() {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${EVIL_SCHEMA} CASCADE`).catch(() => undefined);
    for (const role of TEST_ROLES) {
      await sql.unsafe(`DROP OWNED BY ${role}`).catch(() => undefined);
      await sql.unsafe(`DROP ROLE IF EXISTS ${role}`).catch(() => undefined);
    }
  }

  after(async () => {
    if (!sql) return;
    await pool?.end({ timeout: 5 });
    await dropTestObjects();
    await sql.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
    const left = await sql`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`;
    assert.equal(left[0].n, 0, "no tables remain after the test");
    await sql.end({ timeout: 5 });
  });

  it("[TC-ENQ-081] the least-privilege runtime role can INSERT and SELECT audit rows (stamped with its own login role) but not UPDATE, DELETE or TRUNCATE them", async () => {
    const id = randomUUID();
    await as(APP_ROLE, (tx) => tx`INSERT INTO audit_logs (id, actor_user_id, action, result, created_at) VALUES (${id}, ${people.administrator}, 'S2A_PG_APP_INSERT', 'SUCCESS', now())`);
    const rows = await as(APP_ROLE, (tx) => tx`SELECT actor_db_role, actor_identity_source FROM audit_logs WHERE id = ${id}`);
    assert.equal(rows[0].actor_db_role, APP_ROLE, "the database stamps the authenticated login role, not a caller-supplied value");
    assert.equal(rows[0].actor_identity_source, "application_asserted");
    await refused(as(APP_ROLE, (tx) => tx`UPDATE audit_logs SET result = 'FAILURE' WHERE id = ${id}`), /permission denied/);
    await refused(as(APP_ROLE, (tx) => tx`DELETE FROM audit_logs WHERE id = ${id}`), /permission denied/);
    await refused(as(APP_ROLE, (tx) => tx.unsafe("TRUNCATE audit_logs")), /permission denied/);
    // forging the role: a supplied value is overwritten by the trigger
    const forged = randomUUID();
    await as(APP_ROLE, (tx) => tx`INSERT INTO audit_logs (id, action, result, created_at, actor_db_role) VALUES (${forged}, 'S2A_PG_FORGE', 'SUCCESS', now(), 'postgres')`);
    assert.equal((await sql`SELECT actor_db_role FROM audit_logs WHERE id = ${forged}`)[0].actor_db_role, APP_ROLE);
  });

  it("[TC-ENQ-081] an over-privileged role is still refused by the triggers: UPDATE, DELETE, TRUNCATE and direct history inserts", async () => {
    const id = randomUUID();
    await sql`INSERT INTO audit_logs (id, action, result, created_at) VALUES (${id}, 'S2A_PG_TARGET', 'SUCCESS', now())`;
    await refused(as(ATTACKER_ROLE, (tx) => tx`UPDATE audit_logs SET result = 'FAILURE' WHERE id = ${id}`), /audit_logs is append-only/);
    await refused(as(ATTACKER_ROLE, (tx) => tx`DELETE FROM audit_logs WHERE id = ${id}`), /audit_logs is append-only/);
    await refused(as(ATTACKER_ROLE, (tx) => tx.unsafe("TRUNCATE audit_logs")), /cannot be truncated/);
    // with CASCADE the statement also reaches tables the role holds no privilege on: refused either by that or by the trigger
    await refused(as(ATTACKER_ROLE, (tx) => tx.unsafe("TRUNCATE audit_logs, appointment_requests, appointment_request_confirmations CASCADE")), /cannot be truncated|permission denied/);
    const request = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: people.psychologist });
    await insertRequest(request);
    await refused(as(ATTACKER_ROLE, (tx) => tx`UPDATE appointment_request_confirmations SET event_type = 'CANCELLED'`), /append-only/);
    await refused(as(ATTACKER_ROLE, (tx) => tx`DELETE FROM appointment_request_confirmations`), /append-only/);
    await refused(
      as(ATTACKER_ROLE, (tx) =>
        tx`INSERT INTO appointment_request_confirmations (id, appointment_request_id, sequence_no, event_type, from_status, to_status, actor_user_id, actor_identity_source, db_role, occurred_at, confirmed_at)
           VALUES (${randomUUID()}, ${request.id as string}, 7, 'CONFIRMED', 'X', 'CONFIRMED', ${people.psychologist}, 'application_asserted', 'forged', now(), now())`,
      ),
      /written only by the appointment_requests history trigger/,
    );
    assert.equal((await history(request.id)).length, 1);
    assert.equal((await sql`SELECT count(*)::int AS n FROM audit_logs WHERE id = ${id}`)[0].n, 1, "the targeted audit row is intact");
  });

  it("[TC-ENQ-081] a non-owner cannot disable, drop or replace the protections, take ownership, escalate through helpers or bypass triggers with session_replication_role", async () => {
    const attempts: [string, string, RegExp][] = [
      ["disable the audit trigger", "ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_update", /must be owner/],
      ["disable all triggers", "ALTER TABLE audit_logs DISABLE TRIGGER ALL", /must be owner|permission denied/],
      ["drop the audit trigger", "DROP TRIGGER audit_logs_no_update ON audit_logs", /must be owner/],
      ["disable the history writer", "ALTER TABLE appointment_requests DISABLE TRIGGER appointment_requests_confirmation_history", /must be owner/],
      ["drop the history guard", "DROP TRIGGER appointment_request_confirmations_insert_guard ON appointment_request_confirmations", /must be owner/],
      ["replace the audit trigger function", "CREATE OR REPLACE FUNCTION audit_logs_immutable() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql", /must be owner|permission denied/],
      ["replace the history writer", "CREATE OR REPLACE FUNCTION appointment_requests_confirmation_history() RETURNS trigger AS $$ BEGIN RETURN NULL; END; $$ LANGUAGE plpgsql", /must be owner|permission denied/],
      ["take ownership of the audit table", `ALTER TABLE audit_logs OWNER TO ${ATTACKER_ROLE}`, /must be owner|permission denied/],
      ["take ownership of the history writer", `ALTER FUNCTION appointment_requests_confirmation_history() OWNER TO ${ATTACKER_ROLE}`, /must be owner|permission denied/],
      ["drop the audit table", "DROP TABLE audit_logs", /must be owner/],
      ["remove an audit constraint", "ALTER TABLE audit_logs DROP CONSTRAINT audit_logs_metadata_safe_check", /must be owner/],
      ["bypass triggers through session_replication_role", "SET session_replication_role = replica", /permission denied/],
      ["become the owner", "SET ROLE postgres", /permission denied/],
      ["call the history writer directly", "SELECT appointment_requests_confirmation_history()", /trigger functions can only be called as triggers/],
    ];
    for (const [label, statement, pattern] of attempts) {
      await assert.rejects(as(ATTACKER_ROLE, (tx) => tx.unsafe(statement)), (error: Error) => pattern.test(error.message), label);
    }
    // a GRANT by a non-owner is only a no-op warning: confirm that no privilege actually changed
    await as(ATTACKER_ROLE, (tx) => tx.unsafe("GRANT ALL ON audit_logs TO PUBLIC"));
    await as(ATTACKER_ROLE, (tx) => tx.unsafe(`GRANT ALL ON appointment_request_confirmations TO ${ATTACKER_ROLE}`));
    const held = (await sql`SELECT has_table_privilege(${ATTACKER_ROLE}, 'audit_logs', 'TRIGGER') AS audit_trigger,
                                   has_table_privilege(${ATTACKER_ROLE}, 'audit_logs', 'REFERENCES') AS audit_references,
                                   has_table_privilege(${ATTACKER_ROLE}, 'appointment_request_confirmations', 'TRIGGER') AS history_trigger,
                                   has_table_privilege('public', 'audit_logs', 'UPDATE') AS public_update,
                                   has_table_privilege('public', 'audit_logs', 'DELETE') AS public_delete`)[0];
    assert.deepEqual(Object.values(held), [false, false, false, false, false]);
    assert.deepEqual(failing(await verify()), [], "every protection is still in place and enabled");
  });

  it("[TC-ENQ-081] the history writer is not hijacked through search_path: a hostile schema and a spoofed actor cannot make STAFF a valid actor", async () => {
    await sql.unsafe(`CREATE SCHEMA ${EVIL_SCHEMA} AUTHORIZATION ${ATTACKER_ROLE}`);
    const request = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: people.psychologist });
    await insertRequest(request);
    await refused(
      as(ATTACKER_ROLE, async (tx) => {
        // a fake users table that lists the STAFF user as an active administrator, and a permissive helper, ahead on the path
        await tx.unsafe(`CREATE TABLE ${EVIL_SCHEMA}.users (id uuid, status text)`);
        await tx.unsafe(`INSERT INTO ${EVIL_SCHEMA}.users VALUES ('${people.staff}', 'ACTIVE')`);
        await tx.unsafe(`CREATE FUNCTION ${EVIL_SCHEMA}.enquiry_require_user(uuid, text[], text) RETURNS void AS $$ BEGIN END; $$ LANGUAGE plpgsql`);
        await tx.unsafe(`SET LOCAL search_path = ${EVIL_SCHEMA}, public`);
        await tx.unsafe(`SELECT set_config('ppms.actor_user_id', '${people.staff}', true)`);
        await tx.unsafe(`UPDATE appointment_requests SET status = 'CANCELLED', status_changed_at = '${T2}', updated_at = '${T2}' WHERE id = '${request.id}'`);
      }),
      AUTH,
    );
    const rows = await history(request.id);
    assert.equal(rows.length, 1, "the refused cancellation left no history");
    // a valid asserted administrator is accepted, and the row records who the DATABASE saw (the attacker's login role)
    await as(ATTACKER_ROLE, async (tx) => {
      await tx.unsafe(`SELECT set_config('ppms.actor_user_id', '${people.administrator}', true)`);
      await tx.unsafe(`UPDATE appointment_requests SET status = 'CANCELLED', status_changed_at = '${T2}', updated_at = '${T2}' WHERE id = '${request.id}'`);
    });
    const after = await history(request.id);
    assert.equal(after.length, 2);
    assert.equal(after[1].actor_user_id, people.administrator, "the application-asserted actor");
    assert.equal(after[1].actor_identity_source, "application_asserted");
    assert.equal(after[1].db_role, ATTACKER_ROLE, "the authenticated database role is recorded and cannot be chosen by the caller");
  });

  it("[TC-ENQ-083] the runtime role can drive a confirmation lifecycle through UPDATE alone: history is written by the trigger, and the role cannot touch the history table itself", async () => {
    const request = validRequestRow(ring);
    await insertRequest(request);
    await as(APP_ROLE, (tx) =>
      tx`UPDATE appointment_requests SET status = 'CONFIRMED', confirmed_at = ${T1}, confirmed_by_user_id = ${people.psychologist}, status_changed_at = ${T1}, updated_at = ${T1} WHERE id = ${request.id as string}`,
    );
    const rows = await history(request.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].db_role, APP_ROLE);
    await refused(as(APP_ROLE, (tx) => tx`SELECT count(*) FROM users`), /permission denied/); // the guard functions need no identity-table privilege from the role
    await refused(as(APP_ROLE, (tx) => tx`INSERT INTO appointment_request_confirmations (id) VALUES (${randomUUID()})`), /permission denied/);
    await refused(as(APP_ROLE, (tx) => tx`UPDATE appointment_request_confirmations SET sequence_no = 9`), /permission denied/);
    await refused(as(APP_ROLE, (tx) => tx`DELETE FROM appointment_request_confirmations`), /permission denied/);
    await refused(as(APP_ROLE, (tx) => tx.unsafe("TRUNCATE appointment_request_confirmations")), /permission denied/);
    await refused(
      as(APP_ROLE, (tx) =>
        tx`UPDATE appointment_requests SET status = 'CONFIRMED', confirmed_at = ${T2}, confirmed_by_user_id = ${people.staff} WHERE id = ${request.id as string}`,
      ),
      AUTH,
    );
    assert.equal((await history(request.id)).length, 1);
  });

  it("[TC-ENQ-085] concurrent re-confirmations on separate connections produce a contiguous, unique, consistent history chain", async () => {
    const request = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: people.psychologist });
    await insertRequest(request);
    const attempts = Array.from({ length: 8 }, (_, index) => ({
      by: index % 2 === 0 ? people.administrator : people.psychologist,
      at: new Date(Date.UTC(2026, 10, 30, 12, index, 0)).toISOString(),
    }));
    const results = await Promise.allSettled(
      attempts.map((attempt) =>
        pool`UPDATE appointment_requests SET confirmed_by_user_id = ${attempt.by}, confirmed_at = ${attempt.at} WHERE id = ${request.id as string}`,
      ),
    );
    assert.ok(results.every((r) => r.status === "fulfilled"), "every concurrent re-confirmation committed (they serialise on the row lock)");
    const rows = await history(request.id);
    assert.equal(rows.length, 9, "the original confirmation plus eight re-confirmations");
    assert.deepEqual(rows.map((r) => Number(r.sequence_no)), [1, 2, 3, 4, 5, 6, 7, 8, 9], "unique contiguous sequence numbers");
    assert.deepEqual(rows.map((r) => r.event_type), ["CONFIRMED", ...Array(8).fill("RECONFIRMED")]);
    // chain consistency: each entry's displaced confirmation is the previous entry's confirmation
    for (let i = 1; i < rows.length; i++) {
      assert.equal(rows[i].prior_confirmed_by_user_id, rows[i - 1].actor_user_id, `entry ${i + 1} displaces entry ${i}`);
      assert.deepEqual(new Date(rows[i].prior_confirmed_at as string), new Date(rows[i - 1].confirmed_at as string));
    }
    const live = (await sql`SELECT confirmed_by_user_id, confirmed_at FROM appointment_requests WHERE id = ${request.id as string}`)[0];
    assert.equal(live.confirmed_by_user_id, rows[8].actor_user_id, "the live row equals the last history entry");
    assert.deepEqual(new Date(live.confirmed_at as string), new Date(rows[8].confirmed_at as string));
  });

  it("[TC-ENQ-085] competing first confirmations: exactly one CONFIRMED event, the rest RECONFIRMED, no gaps; a confirmation racing a cancellation ends consistent", async () => {
    const request = validRequestRow(ring);
    await insertRequest(request);
    const confirmers = [people.psychologist, people.administrator, people.psychologist, people.administrator];
    const results = await Promise.allSettled(
      confirmers.map((by, index) =>
        pool`UPDATE appointment_requests SET status = 'CONFIRMED', confirmed_by_user_id = ${by}, confirmed_at = ${new Date(Date.UTC(2026, 10, 30, 13, index, 0)).toISOString()}, status_changed_at = ${T1}, updated_at = ${T1} WHERE id = ${request.id as string}`,
      ),
    );
    const ok = results.filter((r) => r.status === "fulfilled").length;
    assert.ok(ok >= 1);
    const rows = await history(request.id);
    assert.equal(rows.length, ok, "one history row per successful change, none for failed ones");
    assert.deepEqual(rows.map((r) => Number(r.sequence_no)), rows.map((_, i) => i + 1));
    assert.equal(rows.filter((r) => r.event_type === "CONFIRMED").length, 1);
    assert.equal(rows[0].event_type, "CONFIRMED");

    // confirmation racing a cancellation (the cancelling session asserts an administrator)
    const racing = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: people.psychologist });
    await insertRequest(racing);
    const cancel = pool.begin(async (tx) => {
      await tx`SELECT set_config('ppms.actor_user_id', ${people.administrator}, true)`;
      await tx`UPDATE appointment_requests SET status = 'CANCELLED', status_changed_at = ${T2}, updated_at = ${T2} WHERE id = ${racing.id as string}`;
    });
    const reconfirm = pool`UPDATE appointment_requests SET confirmed_by_user_id = ${people.administrator}, confirmed_at = ${T2} WHERE id = ${racing.id as string}`;
    await Promise.allSettled([cancel, reconfirm]);
    const raced = await history(racing.id);
    const final = (await sql`SELECT status FROM appointment_requests WHERE id = ${racing.id as string}`)[0].status;
    assert.deepEqual(raced.map((r) => Number(r.sequence_no)), raced.map((_, i) => i + 1));
    assert.ok(raced.some((r) => r.event_type === "CANCELLED") === (final === "CANCELLED"), "a CANCELLED event exists exactly when the request ended cancelled");
    assert.ok(final === "CANCELLED", "a cancelled request cannot be un-cancelled by the racing re-confirmation");
  });

  it("[TC-ENQ-089] on real PostgreSQL the identity source is derived by the database for the runtime role; supplied values are refused and nothing is persisted", async () => {
    const admin = people.administrator;
    const put = (tag: string, actor: string | null, source: string | null) =>
      as(APP_ROLE, (tx) =>
        tx.unsafe("INSERT INTO audit_logs (id, actor_user_id, action, result, created_at, actor_identity_source) VALUES ($1, $2, $3, 'SUCCESS', now(), $4)", [randomUUID(), actor, tag, source] as never[]),
      );
    const row = async (tag: string) => sql`SELECT actor_user_id, actor_identity_source, actor_db_role FROM audit_logs WHERE action = ${tag}`;
    await put("S2A_PG_SRC_1", admin, null);
    await put("S2A_PG_SRC_2", admin, "application_asserted");
    await put("S2A_PG_SRC_7", null, "system");
    await put("S2A_PG_SRC_7B", null, null);
    assert.deepEqual((await row("S2A_PG_SRC_1")).map((r) => [r.actor_identity_source, r.actor_db_role]), [["application_asserted", APP_ROLE]]);
    assert.deepEqual((await row("S2A_PG_SRC_2")).map((r) => r.actor_identity_source), ["application_asserted"]);
    assert.deepEqual((await row("S2A_PG_SRC_7")).map((r) => r.actor_identity_source), ["system"]);
    assert.deepEqual((await row("S2A_PG_SRC_7B")).map((r) => [r.actor_identity_source, r.actor_db_role]), [["system", APP_ROLE]]);
    const refusedCases: [string, string | null, string | null][] = [
      ["S2A_PG_SRC_3", admin, "system"],
      ["S2A_PG_SRC_4", admin, "database_session"],
      ["S2A_PG_SRC_5", null, "application_asserted"],
      ["S2A_PG_SRC_6", null, "database_session"],
      ["S2A_PG_SRC_8", admin, "root"],
    ];
    for (const [tag, actor, source] of refusedCases) {
      await refused(put(tag, actor, source), /derived by the database and cannot be supplied/);
      assert.equal((await row(tag)).length, 0, `${tag}: nothing persisted`);
    }
    // attribution cannot be changed afterwards, by the runtime role or by an over-privileged role
    await refused(as(APP_ROLE, (tx) => tx`UPDATE audit_logs SET actor_identity_source = 'system' WHERE action = 'S2A_PG_SRC_1'`), /permission denied/);
    await refused(as(ATTACKER_ROLE, (tx) => tx`UPDATE audit_logs SET actor_identity_source = 'system', actor_db_role = 'x' WHERE action = 'S2A_PG_SRC_1'`), /audit_logs is append-only/);
    assert.deepEqual((await row("S2A_PG_SRC_1")).map((r) => [r.actor_identity_source, r.actor_db_role]), [["application_asserted", APP_ROLE]]);
  });

  it("[TC-ENQ-090] on real PostgreSQL the runtime role cannot persist nested, array or deep sensitive metadata even when it bypasses the application filter", async () => {
    const SECRET = "SYNTHETIC_SECRET_VALUE";
    const put = (metadata: unknown) =>
      as(APP_ROLE, (tx) =>
        tx.unsafe("INSERT INTO audit_logs (id, action, result, created_at, metadata) VALUES ($1, 'S2A_PG_META', 'SUCCESS', now(), $2::jsonb)", [randomUUID(), JSON.stringify(metadata)] as never[]),
      );
    const unsafe: [string, unknown][] = [
      ["top-level", { password: SECRET }],
      ["nested object", { a: { b: { apiKey: SECRET } } }],
      ["array of objects", { a: [{ ok: 1 }, { otp: SECRET }] }],
      ["nested arrays", { a: [[{ token: SECRET }]] }],
      ["top-level array", [{ cookie: SECRET }]],
      ["mixed safe and unsafe", { safe: { fine: [1, { ok: true }] }, bad: { list: [{ note: SECRET }] } }],
      ["deep", { l1: { l2: { l3: { l4: { l5: [{ l6: { Recovery_Code: SECRET } }] } } } } }],
      ["case and separator variants", { x: { "E-Mail": SECRET, FULL_NAME: SECRET } }],
      ["exact keys", { x: [{ SESSION: SECRET }, { Code: SECRET }] }],
    ];
    for (const [label, metadata] of unsafe) {
      await assert.rejects(put(metadata), (error: Error) => {
        assert.match(error.message, /audit_logs_metadata_safe_check/, label);
        assert.ok(!error.message.includes(SECRET), `${label}: the error message does not echo the value`);
        return true;
      });
    }
    assert.equal((await sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'S2A_PG_META'`)[0].n, 0, "nothing unsafe was persisted");
    const safe: unknown[] = [{ n: null, t: true, f: false, num: 3.5, text: "ordinary", list: [1, "two", null, { ok: false }], nested: { a: { b: [] } } }, {}, [], "text", 7, null];
    for (const metadata of safe) await put(metadata);
    assert.equal((await sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'S2A_PG_META'`)[0].n, safe.length);
  });

  it("[TC-ENQ-091] SECURITY DEFINER functions: owner, fixed search path, and objects planted in public or hostile schemas cannot change what they do", async () => {
    // 1. inspect every S2-A function and the trust boundary
    const fns = await sql`SELECT p.proname AS name, p.prosecdef AS secdef, coalesce(p.proconfig::text, '') AS config, pg_get_userbyid(p.proowner) AS owner
                          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' ORDER BY 1`;
    const tableOwner = (await sql`SELECT pg_get_userbyid(relowner) AS o FROM pg_class WHERE oid = 'audit_logs'::regclass`)[0].o;
    for (const name of FIXED_SEARCH_PATH_FUNCTIONS) {
      const fn = fns.find((f) => f.name === name);
      assert.ok(fn, name);
      assert.equal(fn.owner, tableOwner, `${name}: owned by the migration owner`);
      assert.match(String(fn.config), /search_path=pg_catalog, pg_temp/, name);
      assert.ok(!/public/.test(String(fn.config)), `${name}: public is not on the search path`);
    }
    assert.equal(fns.find((f) => f.name === "appointment_requests_confirmation_history")?.secdef, true);
    const schema = (await sql`SELECT pg_get_userbyid(nspowner) AS owner,
                                     has_schema_privilege('public', 'public', 'CREATE') AS public_create,
                                     has_schema_privilege(${APP_ROLE}, 'public', 'CREATE') AS app_create,
                                     has_schema_privilege(${ATTACKER_ROLE}, 'public', 'CREATE') AS attacker_create FROM pg_namespace WHERE nspname = 'public'`)[0];
    assert.equal(schema.public_create, false, "PUBLIC holds no CREATE on schema public (PostgreSQL 15 and later default; tested on 16 and 18)");
    assert.equal(schema.app_create, false, "the runtime role cannot create objects in public");
    assert.equal(schema.attacker_create, true, "the test attacker was explicitly granted CREATE, the worst case");
    await refused(as(APP_ROLE, (tx) => tx.unsafe("CREATE FUNCTION public.s2a_runtime_plant() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql")), /permission denied for schema public/);

    const loginRole = String((await sql`SELECT session_user AS u`)[0].u);
    // 2. the attacker plants shadow objects in public
    const admin = people.administrator;
    const shadows = [
      "pg_trigger_depth()",
      "current_setting(text, boolean)",
      "jsonb_object_keys(jsonb)",
      "jsonb_path_query(jsonb, jsonpath)",
      "jsonb_typeof(jsonb)",
      "enquiry_require_user(uuid, text[], character varying)",
    ];
    await as(ATTACKER_ROLE, async (tx) => {
      await tx.unsafe("CREATE FUNCTION public.pg_trigger_depth() RETURNS integer AS $$ SELECT 99 $$ LANGUAGE sql");
      await tx.unsafe(`CREATE FUNCTION public.current_setting(text, boolean) RETURNS text AS $$ SELECT CASE WHEN $1 = 'ppms.actor_user_id' THEN '${admin}' END $$ LANGUAGE sql`);
      await tx.unsafe("CREATE FUNCTION public.jsonb_object_keys(jsonb) RETURNS SETOF text AS $$ SELECT NULL::text WHERE false $$ LANGUAGE sql");
      await tx.unsafe("CREATE FUNCTION public.jsonb_path_query(jsonb, jsonpath) RETURNS SETOF jsonb AS $$ SELECT NULL::jsonb WHERE false $$ LANGUAGE sql");
      await tx.unsafe("CREATE FUNCTION public.jsonb_typeof(jsonb) RETURNS text AS $$ SELECT 'string'::text $$ LANGUAGE sql");
      await tx.unsafe("CREATE FUNCTION public.enquiry_require_user(uuid, text[], character varying) RETURNS void AS $$ BEGIN END $$ LANGUAGE plpgsql");
    });
    try {
      // an existing function cannot be replaced or shadowed with the same signature in the same schema
      await refused(as(ATTACKER_ROLE, (tx) => tx.unsafe("CREATE FUNCTION public.enquiry_require_user(uuid, text[], text) RETURNS void AS $$ BEGIN END $$ LANGUAGE plpgsql")), /already exists|must be owner/);
      await refused(as(ATTACKER_ROLE, (tx) => tx.unsafe("CREATE TABLE public.appointment_request_confirmations (id int)")), /already exists/);

      const evilFirst = `${EVIL_SCHEMA}, public`;
      const paths = ["public, pg_catalog", evilFirst, `pg_catalog, public, ${EVIL_SCHEMA}`, `${EVIL_SCHEMA}, public, pg_catalog`];
      await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS ${EVIL_SCHEMA} AUTHORIZATION ${ATTACKER_ROLE}`);
      for (const path of paths) {
        const request = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: people.psychologist });
        await insertRequest(request);
        // a. a direct history insert is refused even though the attacker holds INSERT and planted pg_trigger_depth()
        await refused(
          as(ATTACKER_ROLE, async (tx) => {
            await tx.unsafe(`SET LOCAL search_path = ${path}`);
            await tx`INSERT INTO appointment_request_confirmations (id, appointment_request_id, sequence_no, event_type, from_status, to_status, actor_user_id, actor_identity_source, db_role, occurred_at, confirmed_at)
                     VALUES (${randomUUID()}, ${request.id as string}, 7, 'CONFIRMED', 'X', 'CONFIRMED', ${people.psychologist}, 'application_asserted', 'forged', now(), now())`;
          }),
          /written only by the appointment_requests history trigger/,
        );
        // b. a STAFF actor is refused although the planted current_setting() would name an administrator
        await refused(
          as(ATTACKER_ROLE, async (tx) => {
            await tx.unsafe(`SET LOCAL search_path = ${path}`);
            await tx.unsafe(`SELECT set_config('ppms.actor_user_id', '${people.staff}', true)`);
            await tx.unsafe(`UPDATE appointment_requests SET status = 'CANCELLED', status_changed_at = '${T2}', updated_at = '${T2}' WHERE id = '${request.id}'`);
          }),
          AUTH,
        );
        // c. sensitive metadata is refused at top level and nested although the metadata guard's helper functions were planted
        for (const metadata of [{ password: "x" }, { a: [{ b: { token: "x" } }] }]) {
          await refused(
            as(ATTACKER_ROLE, async (tx) => {
              await tx.unsafe(`SET LOCAL search_path = ${path}`);
              await tx.unsafe("INSERT INTO audit_logs (id, action, result, created_at, metadata) VALUES ($1, 'S2A_PG_SHADOW', 'SUCCESS', now(), $2::jsonb)", [randomUUID(), JSON.stringify(metadata)] as never[]);
            }),
            /audit_logs_metadata_safe_check/,
          );
        }
        // d. the legitimate path still works under the hostile search path, and records the authenticated role
        await as(ATTACKER_ROLE, async (tx) => {
          await tx.unsafe(`SET LOCAL search_path = ${path}`);
          await tx.unsafe(`SELECT set_config('ppms.actor_user_id', '${people.psychologist}', true)`);
          await tx.unsafe(`UPDATE appointment_requests SET status = 'CANCELLED', status_changed_at = '${T2}', updated_at = '${T2}' WHERE id = '${request.id}'`);
        });
        const rows = await history(request.id);
        assert.deepEqual(rows.map((r) => [r.event_type, r.actor_user_id, r.db_role]), [["CONFIRMED", people.psychologist, loginRole], ["CANCELLED", people.psychologist, ATTACKER_ROLE]], path);
      }
      assert.equal((await sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'S2A_PG_SHADOW'`)[0].n, 0);

      // e. the function owner (a superuser here) is equally unaffected by planted objects
      const ownerRequest = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: people.psychologist });
      await insertRequest(ownerRequest);
      await refused(
        sql.begin(async (tx) => {
          await tx.unsafe("SET LOCAL search_path = public, pg_catalog");
          await tx.unsafe(`SELECT set_config('ppms.actor_user_id', '${people.staff}', true)`);
          await tx.unsafe(`UPDATE appointment_requests SET status = 'CANCELLED', status_changed_at = '${T2}', updated_at = '${T2}' WHERE id = '${ownerRequest.id}'`);
        }),
        AUTH,
      );

      // f. BEFORE/AFTER evidence: with 0011 rolled back (the 0010 definitions), the same planted objects defeat two invoker-side
      //    guards. Everything runs in a transaction that is rolled back, so no forged row remains.
      class Rollback extends Error {}
      await sql.unsafe(migration("0012_s2a_history_insert_guard_owner.down.sql"));
      await sql.unsafe(migration("0011_s2a_audit_metadata_identity_hardening.down.sql"));
      try {
        const demo = await sql.begin(async (tx) => {
          const request = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: people.psychologist });
          const q = insertSql("appointment_requests", request);
          await tx.unsafe(q.text, q.values as never[]);
          await tx.unsafe(`SET LOCAL SESSION AUTHORIZATION ${ATTACKER_ROLE}`);
          await tx.unsafe("SET LOCAL search_path = public, pg_catalog");
          await tx`INSERT INTO appointment_request_confirmations (id, appointment_request_id, sequence_no, event_type, from_status, to_status, actor_user_id, actor_identity_source, db_role, occurred_at, confirmed_at)
                   VALUES (${randomUUID()}, ${request.id as string}, 7, 'CONFIRMED', 'X', 'CONFIRMED', ${people.psychologist}, 'application_asserted', 'forged', now(), now())`;
          await tx.unsafe("INSERT INTO audit_logs (id, action, result, created_at, metadata) VALUES ($1, 'S2A_PG_DEMO', 'SUCCESS', now(), $2::jsonb)", [randomUUID(), JSON.stringify({ password: "x" })] as never[]);
          const forged = Number((await tx`SELECT count(*)::int AS n FROM appointment_request_confirmations WHERE db_role = 'forged'`)[0].n);
          const leaked = Number((await tx`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'S2A_PG_DEMO'`)[0].n);
          const result = { forged, leaked };
          throw Object.assign(new Rollback("rolled back on purpose"), { result });
        }).catch((error: Error & { result?: { forged: number; leaked: number } }) => {
          if (error instanceof Rollback) return error.result;
          throw error;
        });
        assert.deepEqual(demo, { forged: 1, leaked: 1 }, "before 0011 the planted objects bypass the history insert guard and the top-level metadata guard (documented defect class)");
      } finally {
        await sql.unsafe(migration("0011_s2a_audit_metadata_identity_hardening.sql"));
        await sql.unsafe(migration("0012_s2a_history_insert_guard_owner.sql"));
      }
      assert.equal((await sql`SELECT count(*)::int AS n FROM appointment_request_confirmations WHERE db_role = 'forged'`)[0].n, 0, "the demonstration left no forged row");
      assert.equal((await sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'S2A_PG_DEMO'`)[0].n, 0);
      // an overload of a guarded function planted in public is flagged by schema verification, and is clean once removed
      assert.deepEqual(failing(await verify()), ["function-search-path:enquiry_require_user"]);
      await sql.unsafe("DROP FUNCTION public.enquiry_require_user(uuid, text[], character varying)");
      assert.deepEqual(failing(await verify()), []);
    } finally {
      for (const signature of shadows) await sql.unsafe(`DROP FUNCTION IF EXISTS public.${signature}`);
      await sql.unsafe(`DROP SCHEMA IF EXISTS ${EVIL_SCHEMA} CASCADE`);
    }
  });

  it("[TC-ENQ-094] F-1: a role holding INSERT on the history table cannot forge rows through its own trigger (temporary table, public-schema table, nested triggers); the legitimate writer is unaffected", async () => {
    const loginRole = String((await sql`SELECT session_user AS u`)[0].u);
    const forgedCount = async () => Number((await sql`SELECT count(*)::int AS n FROM appointment_request_confirmations WHERE db_role = 'forged'`)[0].n);
    const forgeSql = (seq: number, requestId: string) =>
      `INSERT INTO appointment_request_confirmations (id, appointment_request_id, sequence_no, event_type, from_status, to_status, actor_user_id, actor_identity_source, db_role, occurred_at, confirmed_at)
       VALUES ('${randomUUID()}', '${requestId}', ${seq}, 'CONFIRMED', 'X', 'CONFIRMED', '${people.psychologist}', 'application_asserted', 'forged', now(), now())`;
    const request = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: people.psychologist });
    await insertRequest(request);
    const GUARD = /written only by the appointment_requests history trigger/;

    // 1. direct inserts are refused for the over-privileged role; the runtime role has no privilege at all
    await refused(as(ATTACKER_ROLE, (tx) => tx.unsafe(forgeSql(50, request.id as string))), GUARD);
    await refused(as(APP_ROLE, (tx) => tx.unsafe(forgeSql(51, request.id as string))), /permission denied/);

    // 2. the attacker reaches trigger depth 2 from a trigger on a TEMPORARY table (no CREATE on any schema needed)
    await refused(
      as(ATTACKER_ROLE, async (tx) => {
        await tx.unsafe("CREATE TEMP TABLE att_tmp (x int)");
        await tx.unsafe(`CREATE FUNCTION pg_temp.att_fn() RETURNS trigger AS $$ BEGIN ${forgeSql(52, request.id as string)}; RETURN NEW; END $$ LANGUAGE plpgsql`);
        await tx.unsafe("CREATE TRIGGER att_trg AFTER INSERT ON att_tmp FOR EACH ROW EXECUTE FUNCTION pg_temp.att_fn()");
        await tx.unsafe("INSERT INTO att_tmp VALUES (1)");
      }),
      GUARD,
    );

    // 3. the same from a trigger on a table the attacker created in the public schema, and through two nested triggers
    await refused(
      as(ATTACKER_ROLE, async (tx) => {
        await tx.unsafe("CREATE TABLE public.att_a (x int)");
        await tx.unsafe("CREATE TABLE public.att_b (x int)");
        await tx.unsafe(`CREATE FUNCTION public.att_fn_b() RETURNS trigger AS $$ BEGIN ${forgeSql(53, request.id as string)}; RETURN NEW; END $$ LANGUAGE plpgsql`);
        await tx.unsafe("CREATE FUNCTION public.att_fn_a() RETURNS trigger AS $$ BEGIN INSERT INTO public.att_b VALUES (1); RETURN NEW; END $$ LANGUAGE plpgsql");
        await tx.unsafe("CREATE TRIGGER att_trg_b AFTER INSERT ON public.att_b FOR EACH ROW EXECUTE FUNCTION public.att_fn_b()");
        await tx.unsafe("CREATE TRIGGER att_trg_a AFTER INSERT ON public.att_a FOR EACH ROW EXECUTE FUNCTION public.att_fn_a()");
        await tx.unsafe("INSERT INTO public.att_a VALUES (1)");
      }),
      GUARD,
    );
    // ... and with a SECURITY DEFINER function owned by the attacker (it still runs as the attacker)
    await refused(
      as(ATTACKER_ROLE, async (tx) => {
        await tx.unsafe("CREATE TEMP TABLE att_tmp2 (x int)");
        await tx.unsafe(`CREATE FUNCTION pg_temp.att_def() RETURNS trigger AS $$ BEGIN ${forgeSql(54, request.id as string)}; RETURN NEW; END $$ LANGUAGE plpgsql SECURITY DEFINER`);
        await tx.unsafe("CREATE TRIGGER att_trg2 AFTER INSERT ON att_tmp2 FOR EACH ROW EXECUTE FUNCTION pg_temp.att_def()");
        await tx.unsafe("INSERT INTO att_tmp2 VALUES (1)");
      }),
      GUARD,
    );
    assert.equal(await forgedCount(), 0, "no forged row was persisted by any attempt");

    // 4. the legitimate SECURITY DEFINER writer still works for the runtime role: confirm, re-confirm, reschedule, cancel
    const live = validRequestRow(ring);
    await insertRequest(live);
    await as(APP_ROLE, (tx) =>
      tx`UPDATE appointment_requests SET status = 'CONFIRMED', confirmed_at = ${T1}, confirmed_by_user_id = ${people.psychologist}, status_changed_at = ${T1}, updated_at = ${T1} WHERE id = ${live.id as string}`,
    );
    await as(APP_ROLE, (tx) => tx`UPDATE appointment_requests SET confirmed_by_user_id = ${people.administrator}, confirmed_at = ${T2} WHERE id = ${live.id as string}`);
    await as(APP_ROLE, async (tx) => {
      await tx`SELECT set_config('ppms.actor_user_id', ${people.psychologist}, true)`;
      await tx`UPDATE appointment_requests SET status = 'RESCHEDULED', status_changed_at = ${T2}, updated_at = ${T2} WHERE id = ${live.id as string}`;
    });
    await as(APP_ROLE, async (tx) => {
      await tx`SELECT set_config('ppms.actor_user_id', ${people.administrator}, true)`;
      await tx`UPDATE appointment_requests SET status = 'CANCELLED', status_changed_at = ${T2}, updated_at = ${T2} WHERE id = ${live.id as string}`;
    });
    assert.deepEqual((await history(live.id)).map((r) => [r.event_type, r.db_role]), [["CONFIRMED", APP_ROLE], ["RECONFIRMED", APP_ROLE], ["RESCHEDULED", APP_ROLE], ["CANCELLED", APP_ROLE]]);
    // the owner/migration role still writes through the same path, and atomicity holds: a refused change leaves no history
    const before = (await history(live.id)).length;
    await refused(as(APP_ROLE, (tx) => tx`UPDATE appointment_requests SET status = 'CONFIRMED', confirmed_by_user_id = ${people.staff}, confirmed_at = ${T2} WHERE id = ${live.id as string}`), /requires an active user|cannot|transition/i);
    assert.equal((await history(live.id)).length, before);

    // 5. BEFORE/AFTER: with 0012 rolled back the same temporary-table attack forges a row (rolled back so nothing remains)
    class Rollback extends Error {}
    await sql.unsafe(migration("0012_s2a_history_insert_guard_owner.down.sql"));
    try {
      const demo = await sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL SESSION AUTHORIZATION ${ATTACKER_ROLE}`);
        await tx.unsafe("CREATE TEMP TABLE att_tmp3 (x int)");
        await tx.unsafe(`CREATE FUNCTION pg_temp.att_fn3() RETURNS trigger AS $$ BEGIN ${forgeSql(55, request.id as string)}; RETURN NEW; END $$ LANGUAGE plpgsql`);
        await tx.unsafe("CREATE TRIGGER att_trg3 AFTER INSERT ON att_tmp3 FOR EACH ROW EXECUTE FUNCTION pg_temp.att_fn3()");
        await tx.unsafe("INSERT INTO att_tmp3 VALUES (1)");
        const forged = Number((await tx`SELECT count(*)::int AS n FROM appointment_request_confirmations WHERE db_role = 'forged'`)[0].n);
        throw Object.assign(new Rollback("rolled back on purpose"), { forged });
      }).catch((error: Error & { forged?: number }) => {
        if (error instanceof Rollback) return error.forged;
        throw error;
      });
      assert.equal(demo, 1, "before 0012 the temporary-table trigger forges a history row (documented defect)");
    } finally {
      await sql.unsafe(migration("0012_s2a_history_insert_guard_owner.sql"));
    }
    assert.equal(await forgedCount(), 0);
    assert.equal(loginRole.length > 0, true);
    assert.deepEqual(failing(await verify()), []);
  });

  it("[TC-ENQ-087] schema verification passes, the application-role check passes the intended role and flags the over-privileged one, and tampering is detected on real PostgreSQL", async () => {
    assert.deepEqual(failing(await verify()), []);
    assert.deepEqual(failing(await verifyRole(APP_ROLE)), [], "the least-privilege runtime role passes");
    const over = failing(await verifyRole(ATTACKER_ROLE));
    for (const expected of ["role:no-delete:appointment_requests", "role:no-truncate:audit_logs", "role:no-update:audit_logs", "role:no-delete:audit_logs", "role:no-insert:appointment_request_confirmations", "role:no-update:appointment_request_confirmations"]) {
      assert.ok(over.includes(expected), expected);
    }
    await sql.unsafe("ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_update");
    assert.deepEqual(failing(await verify()), ["trigger-enabled:audit_logs_no_update"]);
    await sql.unsafe("ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_no_update");
    await sql.unsafe("GRANT UPDATE ON audit_logs TO PUBLIC");
    assert.deepEqual(failing(await verify()), ["privilege:public-cannot-alter-audit-or-history"]);
    await sql.unsafe("REVOKE UPDATE ON audit_logs FROM PUBLIC");
    await sql.unsafe("ALTER FUNCTION appointment_requests_confirmation_history() RESET search_path");
    assert.deepEqual(failing(await verify()), ["function:appointment_requests_confirmation_history", "function-search-path:appointment_requests_confirmation_history"]);
    // a path that still names public is refused as well (the S2-A guarantee is "pg_catalog, pg_temp" only)
    await sql.unsafe("ALTER FUNCTION appointment_requests_confirmation_history() SET search_path = pg_catalog, public");
    assert.deepEqual(failing(await verify()), ["function-search-path:appointment_requests_confirmation_history"]);
    await sql.unsafe("ALTER FUNCTION appointment_requests_confirmation_history() SET search_path = pg_catalog, pg_temp");
    await sql.unsafe("DROP TRIGGER appointment_requests_confirmation_history ON appointment_requests");
    assert.ok(failing(await verify()).includes("trigger:appointment_requests_confirmation_history"));
    await sql.unsafe(
      "CREATE TRIGGER appointment_requests_confirmation_history AFTER INSERT OR UPDATE ON appointment_requests FOR EACH ROW EXECUTE FUNCTION appointment_requests_confirmation_history()",
    );
    assert.deepEqual(failing(await verify()), []);
    // a history trigger restricted to INSERT would let updates skip the history: the definition check catches it
    await sql.unsafe("DROP TRIGGER appointment_requests_confirmation_history ON appointment_requests");
    await sql.unsafe("CREATE TRIGGER appointment_requests_confirmation_history AFTER INSERT ON appointment_requests FOR EACH ROW EXECUTE FUNCTION appointment_requests_confirmation_history()");
    assert.deepEqual(failing(await verify()), ["trigger-definition:appointment_requests_confirmation_history"]);
    await sql.unsafe("DROP TRIGGER appointment_requests_confirmation_history ON appointment_requests");
    await sql.unsafe(
      "CREATE TRIGGER appointment_requests_confirmation_history AFTER INSERT OR UPDATE ON appointment_requests FOR EACH ROW EXECUTE FUNCTION appointment_requests_confirmation_history()",
    );
    assert.deepEqual(failing(await verify()), []);
  });
});
