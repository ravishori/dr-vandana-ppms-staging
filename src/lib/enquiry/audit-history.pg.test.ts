import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { verifyEnquiryApplicationRole, verifyEnquirySchema } from "@/lib/enquiry/schema-verification";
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
    assert.deepEqual(failing(await verify()), ["function:appointment_requests_confirmation_history"]);
    await sql.unsafe("ALTER FUNCTION appointment_requests_confirmation_history() SET search_path = pg_catalog, public");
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
