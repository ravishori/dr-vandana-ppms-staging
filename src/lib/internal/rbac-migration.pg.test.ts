import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { seedIdentityCatalog } from "@/lib/identity/catalog";
import { applyIdentityMigrationSql, practiceSchema, type IdentityDb } from "@/lib/identity/db";
import { assertDestructiveTestTarget, resolveDestructiveTestTarget } from "@/lib/identity/destructive-test-guard";

// Destructive test: runs only against a validated disposable database (throws otherwise).
const { url, enabled } = resolveDestructiveTestTarget();
const sqlFile = (name: string) => readFileSync(join(process.cwd(), "drizzle", name), "utf8");

describe("RBAC migration 0014 on real PostgreSQL", { skip: !enabled }, () => {
  let admin: ReturnType<typeof postgres>;

  before(async () => {
    if (!url) return;
    admin = postgres(url, { max: 1, prepare: false });
    assertDestructiveTestTarget(url);
    await admin.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
    await applyIdentityMigrationSql((statement) => admin.unsafe(statement));
  });
  after(async () => {
    await admin?.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;").catch(() => undefined);
    await admin?.end({ timeout: 5 });
  });

  const grants = async () =>
    Object.fromEntries(
      (await admin`select r.name, count(*)::int as n from roles r join role_permissions rp on rp.role_id = r.id group by r.name order by 1`).map((row) => [row.name, row.n]),
    );

  it("[TC-RBAC-030] on a fresh database the seed gives every role its default grants; re-running changes nothing", async () => {
    const db = drizzle(admin, { schema: practiceSchema }) as unknown as IdentityDb;
    await seedIdentityCatalog(db, new Date());
    const first = await grants();
    assert.equal(first.SUPER_ADMIN, 22);
    assert.equal(first.ADMIN, 7);
    assert.equal(first.STAFF, 2);
    assert.equal(first.PSYCHOLOGIST, 6);
    await seedIdentityCatalog(db, new Date());
    assert.deepEqual(await grants(), first);
  });

  it("[TC-RBAC-031] edits made by a SUPER_ADMIN survive a re-seed and a re-applied migration", async () => {
    const db = drizzle(admin, { schema: practiceSchema }) as unknown as IdentityDb;
    await admin`delete from role_permissions where role_id = (select id from roles where name = 'STAFF') and permission_id = (select id from permissions where name = 'VIEW_MESSAGE_STATUS')`;
    await admin.unsafe(sqlFile("0014_admin_rbac.sql"));
    await seedIdentityCatalog(db, new Date());
    assert.equal((await grants()).STAFF, 1, "the revoked grant stays revoked");
  });

  it("[TC-RBAC-032] system_settings refuses a bad key and an over-long value; the down migration refuses while an ADMIN account exists, then removes the role and table", async () => {
    await assert.rejects(admin`insert into system_settings (key, value, updated_at) values ('Bad Key', '1', now())`);
    await assert.rejects(admin`insert into system_settings (key, value, updated_at) values ('ok_key', ${"x".repeat(201)}, now())`);
    await admin`insert into system_settings (key, value, updated_at) values ('error_retention_closed_days', '45', now())`;

    const userId = (await admin`insert into users (id, public_id, email, email_normalized, password_hash, status, must_change_password, created_at, updated_at)
      values (gen_random_uuid(), 'ADM-TEST000001', 'a@example.test', 'a@example.test', 'x', 'ACTIVE', false, now(), now()) returning id`)[0].id;
    await admin`insert into user_roles (user_id, role_id, assigned_at) select ${userId}, id, now() from roles where name = 'ADMIN'`;
    await assert.rejects(admin.unsafe(sqlFile("0014_admin_rbac.down.sql")), /refusing to remove the ADMIN role/);

    await admin`delete from user_roles where user_id = ${userId}`;
    await admin.unsafe(sqlFile("0014_admin_rbac.down.sql"));
    assert.equal((await admin`select count(*)::int as n from roles where name = 'ADMIN'`)[0].n, 0);
    assert.equal((await admin`select to_regclass('public.system_settings') as t`)[0].t, null);
    await admin.unsafe(sqlFile("0014_admin_rbac.sql"));
    assert.equal((await admin`select count(*)::int as n from roles where name = 'ADMIN'`)[0].n, 1);
  });
});
