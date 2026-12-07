import { and, eq } from "drizzle-orm";

import { appendAuditLog } from "@/lib/identity/audit";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import {
  GRANTABLE_PERMISSIONS,
  type PermissionName,
} from "@/lib/identity/constants";
import type { IdentityContext } from "@/lib/identity/context";
import { permissions, rolePermissions, roles } from "@/lib/identity/schema";
import { allowed, type Denied } from "@/lib/internal/monitoring";

/**
 * Role and permission management (SUPER_ADMIN only, needs MANAGE_ROLES). Escalation protection:
 *  - only ADMIN and STAFF can be edited; SUPER_ADMIN, PSYCHOLOGIST and PATIENT grants are read-only here;
 *  - only the permissions in GRANTABLE_PERMISSIONS for that role can be granted (no clinical, no admin-management,
 *    no security-log permission can ever be handed to ADMIN or STAFF through this screen);
 *  - every change, and every refused attempt, is audited.
 */
const DENIED: Denied = {
  ok: false,
  message: "You do not have access to that.",
};

export async function getRoleMatrix(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
) {
  if (!allowed(principal, "MANAGE_ROLES")) return DENIED;
  const roleRows = await ctx.db.select().from(roles);
  const permissionRows = await ctx.db.select().from(permissions);
  const grants = await ctx.db
    .select({
      roleId: rolePermissions.roleId,
      permissionId: rolePermissions.permissionId,
    })
    .from(rolePermissions);
  const held = new Set(grants.map((g) => `${g.roleId}:${g.permissionId}`));
  const roleOrder = [
    "SUPER_ADMIN",
    "ADMIN",
    "STAFF",
    "PSYCHOLOGIST",
    "PATIENT",
  ];
  const orderedRoles = roleRows
    .filter((r) => roleOrder.includes(r.name))
    .sort((a, b) => roleOrder.indexOf(a.name) - roleOrder.indexOf(b.name));
  return {
    ok: true as const,
    roles: orderedRoles.map((r) => r.name),
    rows: permissionRows
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((permission) => ({
        name: permission.name,
        description: permission.description,
        clinical: permission.isClinical,
        grants: Object.fromEntries(
          orderedRoles.map((role) => [
            role.name,
            held.has(`${role.id}:${permission.id}`),
          ]),
        ) as Record<string, boolean>,
        editableFor: (["ADMIN", "STAFF"] as const).filter((role) =>
          (GRANTABLE_PERMISSIONS[role] as readonly string[]).includes(
            permission.name,
          ),
        ),
      })),
  };
}

export async function setRolePermission(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  input: { role: string; permission: string; granted: boolean },
): Promise<{ ok: boolean; message: string }> {
  const actor = principal;
  const refuse = async (reason: string) => {
    if (actor)
      await appendAuditLog(ctx, {
        actorUserId: actor.userId,
        action: "ROLE_PERMISSION_CHANGE",
        targetType: "role",
        targetId: input.role,
        result: "DENIED",
        metadata: { reason, permission: input.permission },
      });
    return { ok: false, message: "That change is not allowed." };
  };
  if (
    !allowed(principal, "MANAGE_ROLES") ||
    !principal.roles.includes("SUPER_ADMIN")
  )
    return refuse("missing_permission");
  if (input.role !== "ADMIN" && input.role !== "STAFF")
    return refuse("role_not_editable");
  if (
    !(GRANTABLE_PERMISSIONS[input.role] as readonly string[]).includes(
      input.permission,
    )
  )
    return refuse("permission_not_grantable");
  const [role] = await ctx.db
    .select({ id: roles.id })
    .from(roles)
    .where(eq(roles.name, input.role))
    .limit(1);
  const [permission] = await ctx.db
    .select({ id: permissions.id })
    .from(permissions)
    .where(eq(permissions.name, input.permission as PermissionName))
    .limit(1);
  if (!role || !permission) return refuse("not_found");
  if (input.granted) {
    await ctx.db
      .insert(rolePermissions)
      .values({ roleId: role.id, permissionId: permission.id })
      .onConflictDoNothing();
  } else {
    await ctx.db
      .delete(rolePermissions)
      .where(
        and(
          eq(rolePermissions.roleId, role.id),
          eq(rolePermissions.permissionId, permission.id),
        ),
      );
  }
  await appendAuditLog(ctx, {
    actorUserId: principal.userId,
    action: input.granted
      ? "ROLE_PERMISSION_GRANTED"
      : "ROLE_PERMISSION_REVOKED",
    targetType: "role",
    targetId: input.role,
    result: "SUCCESS",
    metadata: { permission: input.permission },
  });
  return { ok: true, message: "Saved." };
}
