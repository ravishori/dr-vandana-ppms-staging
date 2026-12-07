import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import { loadPrincipal } from "@/lib/identity/principal";
import { provisionPrivilegedUser } from "@/lib/identity/provision";
import { auditLogs, rolePermissions, roles } from "@/lib/identity/schema";
import {
  createIdentityTestWorld,
  type IdentityTestWorld,
} from "@/lib/identity/test-harness";
import {
  getAdminActivity,
  getErrorFor,
  getMessageStatus,
  getOperationalReport,
  getSecurityLog,
  getSystemDashboard,
  getSystemHealth,
  listAppointmentsForAdmin,
  listErrorsFor,
  listFrontDeskAppointments,
  resolveErrorFor,
} from "@/lib/internal/monitoring";
import { getRoleMatrix, setRolePermission } from "@/lib/internal/roles";
import {
  listSettings,
  readSettingNumbers,
  updateSetting,
} from "@/lib/internal/settings";
import { errorEvents } from "@/lib/observability/error-schema";
import { generateTestPassword } from "@/lib/testing/credentials";

const PASSWORD = generateTestPassword("rbac-monitoring");

describe("RBAC: monitoring, roles and settings are enforced on the server", () => {
  let w: IdentityTestWorld;
  const p: Record<string, AuthorizationPrincipal> = {};
  let errorId = "";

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
      if (created.ok)
        p[key] = await loadPrincipal(w.ctx, {
          userId: created.userId,
          mfaCompleted: true,
        } as Parameters<typeof loadPrincipal>[1]);
    }
    const now = w.ctx.now();
    const [row] = await w.ctx.db
      .insert(errorEvents)
      .values({
        id: crypto.randomUUID(),
        errorUuid: crypto.randomUUID(),
        correlationId: "REQ-TEST000001",
        fingerprint: "fp-test-1",
        environment: "test",
        component: "API",
        category: "APPLICATION",
        code: "API_EXCEPTION",
        severity: "ERROR",
        message: "An unexpected application error occurred.",
        exceptionType: "TypeError",
        sanitizedStackTrace: "at handler (src/app/api/x/route.ts:10:5)",
        sanitizedMetadata: { operation: "x" },
        occurrenceCount: 1,
        firstSeenAt: now,
        lastSeenAt: now,
        createdAt: now,
        resolutionStatus: "OPEN",
      })
      .returning({ id: errorEvents.id });
    errorId = row.id;
  });
  after(async () => w.close());

  it("[TC-RBAC-012] error monitoring: STAFF and PSYCHOLOGIST are refused; ADMIN sees rows without technical details; SUPER_ADMIN sees everything", async () => {
    for (const key of ["staff", "psy"]) {
      assert.equal((await listErrorsFor(w.ctx, p[key], {})).ok, false, key);
      assert.equal((await getErrorFor(w.ctx, p[key], errorId)).ok, false, key);
    }
    const adminList = await listErrorsFor(w.ctx, p.admin, {});
    assert.equal(adminList.ok, true);
    if (adminList.ok) {
      assert.equal(adminList.rows.length, 1);
      assert.equal(adminList.rows[0].sanitizedStackTrace, null);
      assert.equal(adminList.rows[0].sanitizedMetadata, null);
      assert.equal(adminList.rows[0].exceptionType, null);
    }
    const adminDetail = await getErrorFor(w.ctx, p.admin, errorId);
    assert.ok(
      adminDetail.ok &&
        "row" in adminDetail &&
        adminDetail.row.sanitizedStackTrace === null,
    );
    const superDetail = await getErrorFor(w.ctx, p.super, errorId);
    assert.ok(
      superDetail.ok &&
        "row" in superDetail &&
        superDetail.row.sanitizedStackTrace !== null &&
        superDetail.row.exceptionType === "TypeError",
    );
  });

  it("[TC-RBAC-013] an actor without completed MFA is refused everywhere", async () => {
    const noMfa = { ...p.super, mfaCompleted: false };
    assert.equal((await listErrorsFor(w.ctx, noMfa, {})).ok, false);
    assert.equal((await getSystemDashboard(w.ctx, noMfa)).ok, false);
    assert.equal((await getSecurityLog(w.ctx, noMfa, {})).ok, false);
    assert.equal((await listSettings(w.ctx, noMfa)).ok, false);
    assert.equal((await getRoleMatrix(w.ctx, noMfa)).ok, false);
    assert.equal((await listErrorsFor(w.ctx, null, {})).ok, false);
  });

  it("[TC-RBAC-014] ADMIN can resolve an error and the change is audited; STAFF cannot and the attempt is audited", async () => {
    const denied = await resolveErrorFor(w.ctx, p.staff, {
      id: errorId,
      status: "RESOLVED",
    });
    assert.equal(denied.ok, false);
    const deniedAudit = (
      await w.ctx.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, "ERROR_EVENT_UPDATED"))
    ).at(-1);
    assert.equal(deniedAudit?.result, "DENIED");
    const ok = await resolveErrorFor(w.ctx, p.admin, {
      id: errorId,
      status: "ACKNOWLEDGED",
      note: "Looking into it",
    });
    assert.equal(ok.ok, true);
    const okAudit = (
      await w.ctx.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, "ERROR_EVENT_UPDATED"))
    ).at(-1);
    assert.equal(okAudit?.result, "SUCCESS");
    assert.equal(
      (
        await resolveErrorFor(w.ctx, p.admin, {
          id: errorId,
          status: "NOT_A_STATUS",
        })
      ).ok,
      false,
    );
  });

  it("[TC-RBAC-015] security logs, admin activity, roles and settings are SUPER_ADMIN only", async () => {
    for (const key of ["admin", "staff", "psy"]) {
      assert.equal(
        (await getSecurityLog(w.ctx, p[key], {})).ok,
        false,
        `security ${key}`,
      );
      assert.equal(
        (await getAdminActivity(w.ctx, p[key], {})).ok,
        false,
        `activity ${key}`,
      );
      assert.equal(
        (await getRoleMatrix(w.ctx, p[key])).ok,
        false,
        `roles ${key}`,
      );
      assert.equal(
        (await listSettings(w.ctx, p[key])).ok,
        false,
        `settings ${key}`,
      );
      assert.equal(
        (
          await updateSetting(w.ctx, p[key], {
            key: "error_retention_closed_days",
            value: "30",
          })
        ).ok,
        false,
        `update ${key}`,
      );
    }
    assert.equal((await getSecurityLog(w.ctx, p.super, {})).ok, true);
    assert.equal(
      (await getSecurityLog(w.ctx, p.super, { kind: "security" })).ok,
      true,
    );
    assert.equal((await getAdminActivity(w.ctx, p.super, {})).ok, true);
  });

  it("[TC-RBAC-016] system health, dashboard, reports and appointments: ADMIN and SUPER_ADMIN yes, STAFF no", async () => {
    for (const key of ["super", "admin"]) {
      assert.equal((await getSystemDashboard(w.ctx, p[key])).ok, true, key);
      assert.equal(
        (await getSystemHealth(w.ctx, p[key], "test")).ok,
        true,
        key,
      );
      assert.equal((await getOperationalReport(w.ctx, p[key])).ok, true, key);
      assert.equal(
        (await listAppointmentsForAdmin(w.ctx, p[key], {})).ok,
        true,
        key,
      );
      assert.equal((await getMessageStatus(w.ctx, p[key])).ok, true, key);
    }
    assert.equal((await getSystemDashboard(w.ctx, p.staff)).ok, false);
    assert.equal((await getSystemHealth(w.ctx, p.staff, "test")).ok, false);
    assert.equal((await getOperationalReport(w.ctx, p.staff)).ok, false);
    assert.equal(
      (await listAppointmentsForAdmin(w.ctx, p.staff, {})).ok,
      false,
    );
    const health = await getSystemHealth(w.ctx, p.admin, "test");
    assert.ok(health.ok && health.database === "ok");
    assert.ok(!JSON.stringify(health).toLowerCase().includes("password"));
  });

  it("[TC-RBAC-017] front desk: STAFF and above hold the permission; PSYCHOLOGIST does not; the admin appointment list never carries a patient name", async () => {
    assert.equal((await listFrontDeskAppointments(w.ctx, p.staff)).ok, true);
    assert.equal((await listFrontDeskAppointments(w.ctx, p.psy)).ok, false);
    const list = await listAppointmentsForAdmin(w.ctx, p.admin, {});
    assert.ok(list.ok);
    if (list.ok)
      for (const row of list.rows)
        assert.deepEqual(Object.keys(row).sort(), [
          "patientPublicId",
          "publicId",
          "startsAt",
          "status",
          "type",
        ]);
  });

  it("[TC-RBAC-018] role editing: SUPER_ADMIN can change ADMIN/STAFF within the grantable list; escalation attempts are refused and audited", async () => {
    const before = await getRoleMatrix(w.ctx, p.super);
    assert.ok(before.ok);
    assert.equal(
      (
        await setRolePermission(w.ctx, p.super, {
          role: "STAFF",
          permission: "VIEW_MESSAGE_STATUS",
          granted: false,
        })
      ).ok,
      true,
    );
    assert.equal(
      (
        await setRolePermission(w.ctx, p.super, {
          role: "STAFF",
          permission: "VIEW_MESSAGE_STATUS",
          granted: true,
        })
      ).ok,
      true,
    );
    for (const attempt of [
      { role: "STAFF", permission: "VIEW_ERRORS" },
      { role: "STAFF", permission: "VIEW_SECURITY_LOGS" },
      { role: "ADMIN", permission: "MANAGE_ADMIN_ACCOUNTS" },
      { role: "ADMIN", permission: "VIEW_SECURITY_LOGS" },
      { role: "ADMIN", permission: "MANAGE_SYSTEM_SETTINGS" },
      { role: "ADMIN", permission: "VIEW_CLINICAL_RECORDS" },
      { role: "SUPER_ADMIN", permission: "VIEW_ERRORS" },
      { role: "PSYCHOLOGIST", permission: "VIEW_ERRORS" },
    ]) {
      assert.equal(
        (await setRolePermission(w.ctx, p.super, { ...attempt, granted: true }))
          .ok,
        false,
        JSON.stringify(attempt),
      );
    }
    const [staffRole] = await w.ctx.db
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.name, "STAFF"));
    const grants = await w.ctx.db
      .select()
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, staffRole.id));
    assert.equal(
      grants.length,
      2,
      "STAFF still has exactly its two default permissions",
    );
    const denied = (
      await w.ctx.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, "ROLE_PERMISSION_CHANGE"))
    ).filter((r) => r.result === "DENIED");
    assert.ok(denied.length >= 8);
    for (const key of ["admin", "staff", "psy"])
      assert.equal(
        (
          await setRolePermission(w.ctx, p[key], {
            role: "STAFF",
            permission: "VIEW_MESSAGE_STATUS",
            granted: true,
          })
        ).ok,
        false,
        key,
      );
  });

  it("[TC-RBAC-019] settings: only listed keys, bounded integers, audited; saved values are read back", async () => {
    assert.equal(
      (
        await updateSetting(w.ctx, p.super, {
          key: "error_retention_closed_days",
          value: "45",
        })
      ).ok,
      true,
    );
    assert.equal(
      (await readSettingNumbers(w.ctx.db)).error_retention_closed_days,
      45,
    );
    for (const bad of [
      { key: "session_secret", value: "12" },
      { key: "error_retention_closed_days", value: "1" },
      { key: "error_retention_closed_days", value: "abc" },
      { key: "error_retention_any_days", value: "99999" },
    ]) {
      assert.equal(
        (await updateSetting(w.ctx, p.super, bad)).ok,
        false,
        JSON.stringify(bad),
      );
    }
    assert.equal(
      (await readSettingNumbers(w.ctx.db)).error_retention_any_days,
      365,
    );
    const audit = (
      await w.ctx.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, "SYSTEM_SETTING_UPDATED"))
    ).filter((r) => r.result === "SUCCESS");
    assert.equal(audit.length, 1);
  });
});
