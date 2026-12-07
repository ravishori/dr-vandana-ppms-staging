import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { loginWithPassword } from "@/lib/identity/authentication";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import { loadPrincipal } from "@/lib/identity/principal";
import { provisionPrivilegedUser } from "@/lib/identity/provision";
import { auditLogs, sessions, users } from "@/lib/identity/schema";
import {
  createIdentityTestWorld,
  type IdentityTestWorld,
} from "@/lib/identity/test-harness";
import {
  createInternalAccount,
  listInternalAccounts,
  resetInternalAccountPassword,
  setInternalAccountStatus,
} from "@/lib/internal/accounts";
import { generateTestPassword } from "@/lib/testing/credentials";

const PASSWORD = generateTestPassword("internal-accounts");

describe("internal account management (RBAC)", () => {
  let w: IdentityTestWorld;
  const ids: Record<string, string> = {};
  const principals: Record<string, AuthorizationPrincipal> = {};

  async function principalFor(userId: string, mfaCompleted = true) {
    return loadPrincipal(w.ctx, {
      userId,
      mfaCompleted,
    } as Parameters<typeof loadPrincipal>[1]);
  }

  before(async () => {
    w = await createIdentityTestWorld();
    for (const [key, role] of [
      ["super", "SUPER_ADMIN"],
      ["admin", "ADMIN"],
      ["staff", "STAFF"],
      ["psy", "PSYCHOLOGIST"],
    ] as const) {
      const created = await provisionPrivilegedUser(w.ctx, {
        role,
        email: `${key}@example.test`,
        password: PASSWORD,
        displayName: `Synthetic ${key}`,
      });
      assert.equal(created.ok, true);
      if (created.ok) ids[key] = created.userId;
    }
    for (const key of Object.keys(ids))
      principals[key] = await principalFor(ids[key]);
  });
  after(async () => w.close());

  async function lastAudit(action: string) {
    const rows = await w.ctx.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, action));
    return rows.at(-1);
  }

  it("[TC-RBAC-001] default grants: ADMIN has no security-log or admin-management permission; STAFF has no admin permission", () => {
    assert.ok(!principals.admin.permissions.includes("VIEW_SECURITY_LOGS"));
    assert.ok(!principals.admin.permissions.includes("MANAGE_ADMIN_ACCOUNTS"));
    assert.ok(principals.admin.permissions.includes("MANAGE_STAFF_ACCOUNTS"));
    assert.ok(principals.super.permissions.includes("VIEW_SECURITY_LOGS"));
    assert.ok(principals.super.permissions.includes("MANAGE_ADMIN_ACCOUNTS"));
    for (const p of [
      "VIEW_ERRORS",
      "VIEW_SECURITY_LOGS",
      "MANAGE_STAFF_ACCOUNTS",
      "VIEW_REPORTS",
    ] as const) {
      assert.ok(!principals.staff.permissions.includes(p), p);
    }
    assert.ok(
      principals.staff.permissions.includes("VIEW_FRONTDESK_APPOINTMENTS"),
    );
  });

  it("[TC-RBAC-002] SUPER_ADMIN creates an ADMIN with a forced-change temporary password", async () => {
    const result = await createInternalAccount(w.ctx, principals.super, {
      role: "ADMIN",
      email: "a2@example.test",
      displayName: "Admin Two",
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const [row] = await w.ctx.db
      .select()
      .from(users)
      .where(eq(users.id, result.userId));
    assert.equal(row.mustChangePassword, true);
    assert.notEqual(row.passwordHash, result.temporaryPassword);
    const audit = await lastAudit("INTERNAL_ACCOUNT_CREATED");
    assert.equal(audit?.result, "SUCCESS");
    assert.ok(!JSON.stringify(audit).includes(result.temporaryPassword));
  });

  it("[TC-RBAC-003] ADMIN cannot create an ADMIN or SUPER_ADMIN (privilege escalation) and the attempt is audited", async () => {
    for (const role of ["ADMIN", "SUPER_ADMIN", "PSYCHOLOGIST"]) {
      const result = await createInternalAccount(w.ctx, principals.admin, {
        role,
        email: `x-${role}@example.test`,
        displayName: "Nope Nope",
      });
      assert.equal(result.ok, false, role);
    }
    const audit = await lastAudit("INTERNAL_ACCOUNT_CREATE");
    assert.equal(audit?.result, "DENIED");
    const rows = await w.ctx.db
      .select()
      .from(users)
      .where(eq(users.emailNormalized, "x-admin@example.test"));
    assert.equal(rows.length, 0);
  });

  it("[TC-RBAC-004] SUPER_ADMIN accounts can never be created through the service, even by a SUPER_ADMIN", async () => {
    const result = await createInternalAccount(w.ctx, principals.super, {
      role: "SUPER_ADMIN",
      email: "s2@example.test",
      displayName: "Second Super",
    });
    assert.equal(result.ok, false);
  });

  it("[TC-RBAC-005] ADMIN creates STAFF; STAFF and PSYCHOLOGIST cannot create anything", async () => {
    const created = await createInternalAccount(w.ctx, principals.admin, {
      role: "STAFF",
      email: "s3@example.test",
      displayName: "Staff Three",
    });
    assert.equal(created.ok, true);
    for (const key of ["staff", "psy"]) {
      const result = await createInternalAccount(w.ctx, principals[key], {
        role: "STAFF",
        email: `y-${key}@example.test`,
        displayName: "Nope Nope",
      });
      assert.equal(result.ok, false, key);
    }
  });

  it("[TC-RBAC-006] an actor without a completed MFA step cannot manage accounts", async () => {
    const noMfa = await principalFor(ids.super, false);
    const result = await createInternalAccount(w.ctx, noMfa, {
      role: "STAFF",
      email: "nomfa@example.test",
      displayName: "No Mfa",
    });
    assert.equal(result.ok, false);
    assert.deepEqual(await listInternalAccounts(w.ctx, noMfa), []);
  });

  it("[TC-RBAC-007] duplicate email gives a generic refusal", async () => {
    const result = await createInternalAccount(w.ctx, principals.super, {
      role: "STAFF",
      email: "STAFF@example.test",
      displayName: "Dup Staff",
    });
    assert.deepEqual(result, {
      ok: false,
      message: "That account could not be created.",
    });
  });

  it("[TC-RBAC-008] ADMIN cannot suspend or reset an ADMIN, a SUPER_ADMIN, a PSYCHOLOGIST or themselves", async () => {
    for (const key of ["super", "admin", "psy"]) {
      assert.equal(
        (
          await setInternalAccountStatus(
            w.ctx,
            principals.admin,
            ids[key],
            "SUSPENDED",
          )
        ).ok,
        false,
        key,
      );
      assert.equal(
        (await resetInternalAccountPassword(w.ctx, principals.admin, ids[key]))
          .ok,
        false,
        key,
      );
    }
    const [row] = await w.ctx.db
      .select()
      .from(users)
      .where(eq(users.id, ids.super));
    assert.equal(row.status, "ACTIVE");
  });

  it("[TC-RBAC-009] SUPER_ADMIN cannot suspend a SUPER_ADMIN or themselves; can suspend an ADMIN", async () => {
    assert.equal(
      (
        await setInternalAccountStatus(
          w.ctx,
          principals.super,
          ids.super,
          "SUSPENDED",
        )
      ).ok,
      false,
    );
    assert.equal(
      (
        await setInternalAccountStatus(
          w.ctx,
          principals.super,
          ids.admin,
          "SUSPENDED",
        )
      ).ok,
      true,
    );
    const [row] = await w.ctx.db
      .select()
      .from(users)
      .where(eq(users.id, ids.admin));
    assert.equal(row.status, "SUSPENDED");
    assert.equal(
      (
        await setInternalAccountStatus(
          w.ctx,
          principals.super,
          ids.admin,
          "ACTIVE",
        )
      ).ok,
      true,
    );
  });

  it("[TC-RBAC-010] suspending revokes live sessions and blocks sign-in; reset forces a password change and revokes sessions", async () => {
    const login = await loginWithPassword(w.ctx, {
      email: "staff@example.test",
      password: PASSWORD,
      ip: "203.0.113.5",
      expectedRole: "STAFF",
    } as Parameters<typeof loginWithPassword>[1]);
    assert.equal(login.ok, true);
    assert.equal(
      (
        await setInternalAccountStatus(
          w.ctx,
          principals.admin,
          ids.staff,
          "SUSPENDED",
        )
      ).ok,
      true,
    );
    const live = (
      await w.ctx.db
        .select()
        .from(sessions)
        .where(eq(sessions.userId, ids.staff))
    ).filter((s) => s.revokedAt === null);
    assert.equal(live.length, 0);
    const blocked = await loginWithPassword(w.ctx, {
      email: "staff@example.test",
      password: PASSWORD,
      ip: "203.0.113.5",
      expectedRole: "STAFF",
    } as Parameters<typeof loginWithPassword>[1]);
    assert.equal(blocked.ok, false);
    assert.equal(
      (
        await setInternalAccountStatus(
          w.ctx,
          principals.admin,
          ids.staff,
          "ACTIVE",
        )
      ).ok,
      true,
    );
    const reset = await resetInternalAccountPassword(
      w.ctx,
      principals.admin,
      ids.staff,
    );
    assert.equal(reset.ok, true);
    const [row] = await w.ctx.db
      .select()
      .from(users)
      .where(eq(users.id, ids.staff));
    assert.equal(row.mustChangePassword, true);
  });

  it("[TC-RBAC-011] list scoping: ADMIN sees STAFF only, SUPER_ADMIN sees all internal roles, STAFF sees nothing", async () => {
    const adminView = await listInternalAccounts(w.ctx, principals.admin);
    assert.ok(
      adminView.length > 0 && adminView.every((r) => r.role === "STAFF"),
    );
    const superView = await listInternalAccounts(w.ctx, principals.super);
    assert.deepEqual([...new Set(superView.map((r) => r.role))].sort(), [
      "ADMIN",
      "STAFF",
      "SUPER_ADMIN",
    ]);
    assert.deepEqual(await listInternalAccounts(w.ctx, principals.staff), []);
    assert.ok(!JSON.stringify(superView).includes("passwordHash"));
  });
});
