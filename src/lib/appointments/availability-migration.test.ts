import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { createBookingTestWorld, type BookingTestWorld } from "@/lib/appointments/test-support";

type Client = {
  exec: (sql: string) => Promise<unknown>;
  query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
};

const UP = readFileSync(join(process.cwd(), "drizzle", "0008_availability_constraints.sql"), "utf8");
const DOWN = readFileSync(join(process.cwd(), "drizzle", "0008_availability_constraints.down.sql"), "utf8");

const CONSTRAINTS = [
  "availability_exceptions_shape_check",
  "appointment_types_duration_bounds_check",
  "appointment_types_buffer_bounds_check",
  "practice_settings_granularity_bounds_check",
  "practice_settings_advance_bounds_check",
];
const INDEX = "availability_exceptions_full_day_uidx";

describe("migration 0008 availability constraints (PGlite, real PostgreSQL semantics)", () => {
  const worlds: BookingTestWorld[] = [];
  afterEach(async () => {
    while (worlds.length > 0) {
      await worlds.pop()?.close();
    }
  });

  async function setup() {
    const w = await createBookingTestWorld();
    worlds.push(w);
    const client = (w.ctx.db as unknown as { $client: Client }).$client;
    return { w, client, user: w.psychologistUserId };
  }

  async function rejects(client: Client, sql: string, params: unknown[], constraint: string) {
    await assert.rejects(client.query(sql, params), (error: Error) => {
      assert.match(error.message, new RegExp(constraint));
      return true;
    });
  }

  const insertException = `insert into availability_exceptions
    (id, psychologist_user_id, kind, local_date, starts_at, ends_at, opens_local, closes_local, note, created_at)
    values (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, 'test', now())`;

  async function present(client: Client) {
    const constraints = await client.query<{ conname: string; convalidated: boolean }>(
      "select conname, convalidated from pg_constraint where conname = any($1)",
      [CONSTRAINTS],
    );
    const indexes = await client.query<{ indexname: string }>("select indexname from pg_indexes where indexname = $1", [INDEX]);
    return { constraints: constraints.rows, index: indexes.rows.length === 1 };
  }

  it("is applied, validated, and the closure index exists after the normal migration chain", async () => {
    const { client } = await setup();
    const state = await present(client);
    assert.equal(state.constraints.length, CONSTRAINTS.length);
    assert.ok(state.constraints.every((row) => row.convalidated));
    assert.equal(state.index, true);
  });

  it("rejects malformed exceptions and out-of-bounds configuration, and accepts valid ones", async () => {
    const { client, user } = await setup();
    const shape = "availability_exceptions_shape_check";
    await rejects(client, insertException, [user, "FULL_DAY_CLOSURE", null, null, null, null, null], shape);
    await rejects(client, insertException, [user, "CUSTOM_AVAILABILITY", "2026-12-25", null, null, null, null], shape);
    await rejects(client, insertException, [user, "CUSTOM_AVAILABILITY", "2026-12-25", null, null, "17:00", "09:00"], shape);
    await rejects(client, insertException, [user, "CUSTOM_AVAILABILITY", "2026-12-25", null, null, "09:00", "09:00"], shape);
    await rejects(client, insertException, [user, "UNAVAILABLE_PERIOD", null, null, null, null, null], shape);
    await rejects(
      client,
      insertException,
      [user, "UNAVAILABLE_PERIOD", null, "2026-12-25T10:00:00Z", "2026-12-25T10:00:00Z", null, null],
      shape,
    );
    await rejects(client, insertException, [user, "NOT_A_KIND", "2026-12-25", null, null, null, null], "availability_exceptions_kind_check");

    await client.query(insertException, [user, "FULL_DAY_CLOSURE", "2026-12-25", null, null, null, null]);
    await client.query(insertException, [user, "CUSTOM_AVAILABILITY", "2026-12-26", null, null, "10:00", "12:00"]);
    await client.query(insertException, [user, "CUSTOM_AVAILABILITY", "2026-12-26", null, null, "14:00", "16:00"]);
    await client.query(insertException, [user, "UNAVAILABLE_PERIOD", null, "2026-12-27T04:00:00Z", "2026-12-27T05:00:00Z", null, null]);

    const type = `insert into appointment_types
      (id, public_id, psychologist_user_id, name, description, duration_minutes, buffer_before_minutes, buffer_after_minutes, active, created_at, updated_at)
      values (gen_random_uuid(), $1, $2, 'T', 'd', $3, $4, $5, true, now(), now())`;
    await rejects(client, type, ["ATY-BOUNDS01", user, 4, 0, 0], "appointment_types_duration_bounds_check");
    await rejects(client, type, ["ATY-BOUNDS02", user, 481, 0, 0], "appointment_types_duration_bounds_check");
    await rejects(client, type, ["ATY-BOUNDS03", user, 30, 241, 0], "appointment_types_buffer_bounds_check");
    await rejects(client, type, ["ATY-BOUNDS04", user, 30, 0, 241], "appointment_types_buffer_bounds_check");
    await client.query(type, ["ATY-EDGE0005", user, 5, 0, 240]);
    await client.query(type, ["ATY-EDGE0480", user, 480, 240, 0]);

    const setting = "update practice_appointment_settings set slot_granularity_minutes = $1, maximum_advance_days = $2 where psychologist_user_id = $3";
    await rejects(client, setting, [4, 14, user], "practice_settings_granularity_bounds_check");
    await rejects(client, setting, [121, 14, user], "practice_settings_granularity_bounds_check");
    await rejects(client, setting, [15, 731, user], "practice_settings_advance_bounds_check");
    await client.query(setting, [5, 730, user]);
    await client.query(setting, [120, 1, user]);
  });

  it("allows only one full-day closure per psychologist and date, but several custom windows or periods", async () => {
    const { client, user } = await setup();
    await client.query(insertException, [user, "FULL_DAY_CLOSURE", "2026-12-25", null, null, null, null]);
    await rejects(client, insertException, [user, "FULL_DAY_CLOSURE", "2026-12-25", null, null, null, null], INDEX);
    await client.query(insertException, [user, "FULL_DAY_CLOSURE", "2026-12-26", null, null, null, null]);
    await client.query(insertException, [user, "CUSTOM_AVAILABILITY", "2026-12-25", null, null, "10:00", "11:00"]);
  });

  it("down removes exactly what 0008 added and leaves data untouched; up is idempotent and reversible again", async () => {
    const { client, user } = await setup();
    await client.query(insertException, [user, "FULL_DAY_CLOSURE", "2026-12-25", null, null, null, null]);
    const count = async () =>
      Number((await client.query<{ n: string }>("select (select count(*) from availability_exceptions) + (select count(*) from appointment_types) + (select count(*) from practice_hours) as n")).rows[0].n);
    const before = await count();

    await client.exec(DOWN);
    const afterDown = await present(client);
    assert.equal(afterDown.constraints.length, 0);
    assert.equal(afterDown.index, false);
    assert.equal(await count(), before);
    await client.exec(DOWN); // down is idempotent too
    // With 0008 removed, a malformed row is accepted by the database again (proves the constraints were the only guard).
    await client.query(insertException, [user, "CUSTOM_AVAILABILITY", "2026-12-30", null, null, null, null]);
    await client.query("delete from availability_exceptions where local_date = '2026-12-30'");

    await client.exec(UP);
    await client.exec(UP); // idempotent
    const afterUp = await present(client);
    assert.equal(afterUp.constraints.length, CONSTRAINTS.length);
    assert.ok(afterUp.constraints.every((row) => row.convalidated));
    assert.equal(afterUp.index, true);
    assert.equal(await count(), before);
  });

  it("fails closed when legacy rows violate a constraint, and succeeds once they are fixed (never silently accepts them)", async () => {
    const { client, user } = await setup();
    await client.exec(DOWN);
    await client.query(insertException, [user, "CUSTOM_AVAILABILITY", "2026-12-30", null, null, null, null]);
    await assert.rejects(client.exec(UP), /availability_exceptions_shape_check/);
    await client.query("delete from availability_exceptions where local_date = '2026-12-30'");
    await client.exec(DOWN);
    await client.exec(UP);
    assert.equal((await present(client)).constraints.length, CONSTRAINTS.length);
  });

  it("existing seeded practice configuration satisfies every new constraint", async () => {
    const { client, user } = await setup();
    const hours = await client.query("select count(*)::int as n from practice_hours where psychologist_user_id = $1", [user]);
    const types = await client.query("select count(*)::int as n from appointment_types where psychologist_user_id = $1", [user]);
    assert.ok((hours.rows[0] as { n: number }).n > 0);
    assert.ok((types.rows[0] as { n: number }).n > 0);
  });
});
