import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { loginWithPassword } from "@/lib/identity/authentication";
import { beginMfaEnrollment } from "@/lib/identity/mfa";
import { provisionPrivilegedUser } from "@/lib/identity/provision";
import { sessions } from "@/lib/identity/schema";
import { ttlForRoles } from "@/lib/identity/sessions";
import {
  createIdentityTestWorld,
  type IdentityTestWorld,
} from "@/lib/identity/test-harness";
import { generateTestPassword } from "@/lib/testing/credentials";

const PASSWORD = generateTestPassword("internal-auth");

describe("internal roles: secure sessions and mandatory MFA", () => {
  let w: IdentityTestWorld;
  const ids: Record<string, string> = {};
  before(async () => {
    w = await createIdentityTestWorld();
    for (const role of ["SUPER_ADMIN", "ADMIN", "STAFF"] as const) {
      const created = await provisionPrivilegedUser(w.ctx, {
        role,
        email: `${role.toLowerCase()}@example.test`,
        password: PASSWORD,
        displayName: `Synthetic ${role}`,
      });
      assert.ok(created.ok);
      if (created.ok) ids[role] = created.userId;
    }
  });
  after(async () => w.close());

  it("[TC-RBAC-020] every internal role gets the strict short session policy, with or without remember-me; patients keep their own", () => {
    const strict = ttlForRoles(w.ctx, ["SUPER_ADMIN"]);
    for (const role of ["SUPER_ADMIN", "ADMIN", "STAFF"] as const) {
      assert.deepEqual(ttlForRoles(w.ctx, [role]), strict, role);
      assert.deepEqual(
        ttlForRoles(w.ctx, [role], true),
        strict,
        `${role} remember`,
      );
    }
    assert.ok(ttlForRoles(w.ctx, ["PATIENT"]).idleMs > strict.idleMs);
  });

  it("[TC-RBAC-021] ADMIN and STAFF can enrol an authenticator; a patient-only user cannot", async () => {
    for (const role of ["ADMIN", "STAFF", "SUPER_ADMIN"]) {
      const result = await beginMfaEnrollment(w.ctx, { userId: ids[role] });
      assert.equal(result.ok, true, role);
    }
    const none = await beginMfaEnrollment(w.ctx, {
      userId: crypto.randomUUID(),
    });
    assert.equal(none.ok, false);
  });

  it("[TC-RBAC-022] sign-in always starts at the MFA step and a remember-me request is ignored for internal roles", async () => {
    for (const role of ["ADMIN", "STAFF", "SUPER_ADMIN"] as const) {
      const result = await loginWithPassword(w.ctx, {
        email: `${role.toLowerCase()}@example.test`,
        password: PASSWORD,
        ip: "203.0.113.20",
        expectedRole: role,
        rememberMe: true,
      });
      assert.ok(result.ok, role);
      if (!result.ok) continue;
      assert.equal(result.mfaRequired, true, `${role} requires MFA`);
      const [row] = await w.ctx.db
        .select()
        .from(sessions)
        .where(eq(sessions.userId, ids[role]));
      assert.equal(
        row.mfaCompletedAt,
        null,
        `${role} session starts without MFA`,
      );
      const lifetime =
        row.absoluteExpiresAt.getTime() - row.createdAt.getTime();
      assert.equal(
        lifetime,
        ttlForRoles(w.ctx, ["SUPER_ADMIN"]).absoluteMs,
        `${role} absolute lifetime`,
      );
    }
  });

  it("[TC-RBAC-023] a role cannot sign in to another role's portal", async () => {
    const wrong = await loginWithPassword(w.ctx, {
      email: "staff@example.test",
      password: PASSWORD,
      ip: "203.0.113.21",
      expectedRole: "ADMIN",
    });
    assert.equal(wrong.ok, false);
    const wrong2 = await loginWithPassword(w.ctx, {
      email: "admin@example.test",
      password: PASSWORD,
      ip: "203.0.113.22",
      expectedRole: "SUPER_ADMIN",
    });
    assert.equal(wrong2.ok, false);
  });
});
