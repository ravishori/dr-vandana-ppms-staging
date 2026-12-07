import { randomBytes } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";

import { appendAuditLog } from "@/lib/identity/audit";
import { getRoleIdByName } from "@/lib/identity/catalog";
import type { PermissionName, RoleName } from "@/lib/identity/constants";
import type { IdentityContext } from "@/lib/identity/context";
import { generatePublicId, generateUuid } from "@/lib/identity/crypto";
import { isValidEmail, normalizeEmail } from "@/lib/identity/normalize";
import { hashPassword } from "@/lib/identity/password-hash";
import { roles, userRoles, users } from "@/lib/identity/schema";
import { revokeAllUserSessions } from "@/lib/identity/sessions";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";

/**
 * Administrator and staff account management (RBAC, DEC-023).
 *
 * Escalation rules enforced here, on the server, regardless of which screen calls them:
 *  - SUPER_ADMIN accounts are never created, changed or suspended through this service (provisioning script only).
 *  - Creating or changing an ADMIN requires MANAGE_ADMIN_ACCOUNTS (granted to SUPER_ADMIN only).
 *  - Creating or changing a STAFF account requires MANAGE_STAFF_ACCOUNTS (SUPER_ADMIN and ADMIN).
 *  - Nobody can act on their own account.
 *  - Every attempt, allowed or refused, is written to the audit log.
 * The temporary password is returned once to the caller and is never stored in plain text or logged.
 */
export type ManagedRole = Extract<RoleName, "ADMIN" | "STAFF">;
export type AccountResult<T = object> =
  ({ ok: true } & T) | { ok: false; message: string };

const REQUIRED_PERMISSION: Record<ManagedRole, PermissionName> = {
  ADMIN: "MANAGE_ADMIN_ACCOUNTS",
  STAFF: "MANAGE_STAFF_ACCOUNTS",
};

const DENIED = {
  ok: false as const,
  message: "You are not allowed to do that.",
};

export function generateTemporaryPassword(): string {
  // 24 random bytes, base64url: high entropy, no spaces, satisfies the provisional policy.
  return `Tmp-${randomBytes(18).toString("base64url")}`;
}

export type InternalAccountRow = {
  id: string;
  publicId: string;
  email: string;
  role: ManagedRole | "SUPER_ADMIN";
  status: string;
  mustChangePassword: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
};

function isManagedRole(value: string): value is ManagedRole {
  return value === "ADMIN" || value === "STAFF";
}

async function deny(
  ctx: IdentityContext,
  actor: AuthorizationPrincipal,
  action: string,
  targetId: string | undefined,
  reason: string,
): Promise<{ ok: false; message: string }> {
  await appendAuditLog(ctx, {
    actorUserId: actor.userId,
    action,
    targetType: "user",
    targetId,
    result: "DENIED",
    metadata: { reason },
  });
  return DENIED;
}

export async function createInternalAccount(
  ctx: IdentityContext,
  actor: AuthorizationPrincipal,
  input: { role: string; email: string; displayName: string },
): Promise<
  AccountResult<{ userId: string; publicId: string; temporaryPassword: string }>
> {
  if (!isManagedRole(input.role)) {
    return deny(
      ctx,
      actor,
      "INTERNAL_ACCOUNT_CREATE",
      undefined,
      "role_not_creatable",
    );
  }
  if (
    !actor.mfaCompleted ||
    !actor.permissions.includes(REQUIRED_PERMISSION[input.role])
  ) {
    return deny(
      ctx,
      actor,
      "INTERNAL_ACCOUNT_CREATE",
      undefined,
      "missing_permission",
    );
  }
  if (!isValidEmail(input.email) || input.displayName.trim().length < 2) {
    return { ok: false, message: "A valid email and a name are required." };
  }
  const emailNormalized = normalizeEmail(input.email);
  const [existing] = await ctx.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.emailNormalized, emailNormalized))
    .limit(1);
  if (existing)
    return { ok: false, message: "That account could not be created." };
  const roleId = await getRoleIdByName(ctx.db, input.role);
  if (!roleId) return { ok: false, message: "Role catalog is not ready." };

  const now = ctx.now();
  const userId = generateUuid();
  const publicId = generatePublicId(input.role === "ADMIN" ? "ADM" : "STF");
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  await ctx.db.transaction(async (tx) => {
    await tx.insert(users).values({
      id: userId,
      publicId,
      email: input.email.trim(),
      emailNormalized,
      passwordHash,
      mobileNumber: null,
      mobileNormalized: null,
      mobileVerifiedAt: null,
      emailVerifiedAt: now,
      status: "ACTIVE",
      mustChangePassword: true,
      createdAt: now,
      updatedAt: now,
      lastLoginAt: null,
    });
    await tx
      .insert(userRoles)
      .values({ userId, roleId, assignedAt: now, assignedBy: actor.userId });
  });
  await appendAuditLog(ctx, {
    actorUserId: actor.userId,
    action: "INTERNAL_ACCOUNT_CREATED",
    targetType: "user",
    targetId: userId,
    result: "SUCCESS",
    metadata: { role: input.role },
  });
  return { ok: true, userId, publicId, temporaryPassword };
}

async function loadTarget(ctx: IdentityContext, userId: string) {
  const rows = await ctx.db
    .select({ id: users.id, status: users.status, role: roles.name })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(users.id, userId));
  return rows.length === 0
    ? null
    : {
        id: rows[0].id,
        status: rows[0].status,
        roles: rows.map((r) => r.role),
      };
}

/** Returns the managed role the actor may act on, or a refusal. Never allows self, SUPER_ADMIN or mixed-role targets. */
async function authoriseTarget(
  ctx: IdentityContext,
  actor: AuthorizationPrincipal,
  action: string,
  targetUserId: string,
): Promise<
  | { ok: true; role: ManagedRole; status: string }
  | { ok: false; message: string }
> {
  if (actor.userId === targetUserId)
    return deny(ctx, actor, action, targetUserId, "self");
  if (!actor.mfaCompleted) return deny(ctx, actor, action, targetUserId, "mfa");
  const target = await loadTarget(ctx, targetUserId);
  if (!target) return deny(ctx, actor, action, targetUserId, "not_found");
  if (target.roles.length !== 1 || !isManagedRole(target.roles[0])) {
    return deny(ctx, actor, action, targetUserId, "target_not_managed");
  }
  const role = target.roles[0];
  if (!actor.permissions.includes(REQUIRED_PERMISSION[role])) {
    return deny(ctx, actor, action, targetUserId, "missing_permission");
  }
  return { ok: true, role, status: target.status };
}

export async function setInternalAccountStatus(
  ctx: IdentityContext,
  actor: AuthorizationPrincipal,
  targetUserId: string,
  status: "ACTIVE" | "SUSPENDED",
): Promise<AccountResult> {
  const action =
    status === "SUSPENDED"
      ? "INTERNAL_ACCOUNT_SUSPENDED"
      : "INTERNAL_ACCOUNT_REACTIVATED";
  const allowed = await authoriseTarget(ctx, actor, action, targetUserId);
  if (!allowed.ok) return allowed;
  await ctx.db
    .update(users)
    .set({ status, updatedAt: ctx.now() })
    .where(eq(users.id, targetUserId));
  if (status === "SUSPENDED") await revokeAllUserSessions(ctx, targetUserId);
  await appendAuditLog(ctx, {
    actorUserId: actor.userId,
    action,
    targetType: "user",
    targetId: targetUserId,
    result: "SUCCESS",
    metadata: { role: allowed.role },
  });
  return { ok: true };
}

export async function resetInternalAccountPassword(
  ctx: IdentityContext,
  actor: AuthorizationPrincipal,
  targetUserId: string,
): Promise<AccountResult<{ temporaryPassword: string }>> {
  const action = "INTERNAL_ACCOUNT_PASSWORD_RESET";
  const allowed = await authoriseTarget(ctx, actor, action, targetUserId);
  if (!allowed.ok) return allowed;
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  await ctx.db
    .update(users)
    .set({ passwordHash, mustChangePassword: true, updatedAt: ctx.now() })
    .where(eq(users.id, targetUserId));
  await revokeAllUserSessions(ctx, targetUserId);
  await appendAuditLog(ctx, {
    actorUserId: actor.userId,
    action,
    targetType: "user",
    targetId: targetUserId,
    result: "SUCCESS",
    metadata: { role: allowed.role },
  });
  return { ok: true, temporaryPassword };
}

/** Lists accounts the actor is allowed to see: SUPER_ADMIN sees ADMIN, STAFF and SUPER_ADMIN; ADMIN sees STAFF only. */
export async function listInternalAccounts(
  ctx: IdentityContext,
  actor: AuthorizationPrincipal,
): Promise<InternalAccountRow[]> {
  const visible: string[] = [];
  if (actor.permissions.includes("MANAGE_ADMIN_ACCOUNTS"))
    visible.push("SUPER_ADMIN", "ADMIN");
  if (actor.permissions.includes("MANAGE_STAFF_ACCOUNTS"))
    visible.push("STAFF");
  if (visible.length === 0 || !actor.mfaCompleted) return [];
  const rows = await ctx.db
    .select({
      id: users.id,
      publicId: users.publicId,
      email: users.email,
      role: roles.name,
      status: users.status,
      mustChangePassword: users.mustChangePassword,
      lastLoginAt: users.lastLoginAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(and(inArray(roles.name, visible)));
  return rows.map((row) => ({
    ...row,
    role: row.role as InternalAccountRow["role"],
  }));
}
