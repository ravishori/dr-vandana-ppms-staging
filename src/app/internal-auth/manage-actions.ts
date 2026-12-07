"use server";

import { revalidatePath } from "next/cache";

import {
  createInternalAccount,
  resetInternalAccountPassword,
  setInternalAccountStatus,
} from "@/lib/internal/accounts";
import { resolveErrorFor } from "@/lib/internal/monitoring";
import { isPortalId, PORTALS } from "@/lib/internal/portals";
import { setRolePermission } from "@/lib/internal/roles";
import { loadInternalSession } from "@/lib/internal/session";
import { updateSetting } from "@/lib/internal/settings";
import type { PermissionName } from "@/lib/identity/constants";

/**
 * Mutations for the internal portals. Each action re-validates the session for the named portal (database session, ACTIVE
 * account, role, completed MFA, no pending password change) and the specific permission; the service then re-checks the
 * actor's authority over the target. A browser can never name a role: it is derived from the portal's own session cookie.
 */
export type ManageResult = {
  ok: boolean;
  message: string;
  temporaryPassword?: string;
};
const NO: ManageResult = {
  ok: false,
  message: "You do not have access to that.",
};

async function session(portal: string, permission: PermissionName) {
  if (!isPortalId(portal)) return null;
  const result = await loadInternalSession(portal, permission);
  return result.ok ? result : null;
}

export async function createAccountAction(
  portal: string,
  input: { role: string; email: string; displayName: string },
): Promise<ManageResult> {
  const permission: PermissionName =
    input.role === "ADMIN" ? "MANAGE_ADMIN_ACCOUNTS" : "MANAGE_STAFF_ACCOUNTS";
  const s = await session(portal, permission);
  if (!s) return NO;
  const result = await createInternalAccount(s.ctx, s.principal, {
    role: String(input.role),
    email: String(input.email ?? "").slice(0, 200),
    displayName: String(input.displayName ?? "").slice(0, 100),
  });
  if (result.ok) revalidatePath(`${PORTALS[s.portal].base}/accounts`);
  return result.ok
    ? {
        ok: true,
        message:
          "Account created. Share the temporary password through a secure channel; it is shown once.",
        temporaryPassword: result.temporaryPassword,
      }
    : { ok: false, message: result.message };
}

export async function setAccountStatusAction(
  portal: string,
  userId: string,
  status: string,
): Promise<ManageResult> {
  const s = await session(portal, "MANAGE_STAFF_ACCOUNTS");
  if (!s || (status !== "ACTIVE" && status !== "SUSPENDED")) return NO;
  const result = await setInternalAccountStatus(
    s.ctx,
    s.principal,
    String(userId),
    status,
  );
  if (result.ok) revalidatePath(`${PORTALS[s.portal].base}/accounts`);
  return { ok: result.ok, message: result.ok ? "Saved." : result.message };
}

export async function resetAccountPasswordAction(
  portal: string,
  userId: string,
): Promise<ManageResult> {
  const s = await session(portal, "MANAGE_STAFF_ACCOUNTS");
  if (!s) return NO;
  const result = await resetInternalAccountPassword(
    s.ctx,
    s.principal,
    String(userId),
  );
  return result.ok
    ? {
        ok: true,
        message:
          "Password reset. Share the temporary password through a secure channel; it is shown once.",
        temporaryPassword: result.temporaryPassword,
      }
    : { ok: false, message: result.message };
}

export async function updateErrorStatusAction(
  portal: string,
  input: { id: string; status: string; note?: string },
): Promise<ManageResult> {
  const s = await session(portal, "RESOLVE_ERRORS");
  if (!s) return NO;
  const result = await resolveErrorFor(s.ctx, s.principal, {
    id: String(input.id ?? ""),
    status: String(input.status ?? ""),
    note: typeof input.note === "string" ? input.note.slice(0, 500) : undefined,
  });
  if (result.ok) revalidatePath(`${PORTALS[s.portal].base}/errors`);
  return result;
}

export async function setRolePermissionAction(
  portal: string,
  input: { role: string; permission: string; granted: boolean },
): Promise<ManageResult> {
  const s = await session(portal, "MANAGE_ROLES");
  if (!s) return NO;
  const result = await setRolePermission(s.ctx, s.principal, {
    role: String(input.role),
    permission: String(input.permission),
    granted: input.granted === true,
  });
  if (result.ok) revalidatePath(`${PORTALS[s.portal].base}/roles`);
  return result;
}

export async function updateSettingAction(
  portal: string,
  input: { key: string; value: string },
): Promise<ManageResult> {
  const s = await session(portal, "MANAGE_SYSTEM_SETTINGS");
  if (!s) return NO;
  const result = await updateSetting(s.ctx, s.principal, {
    key: String(input.key),
    value: String(input.value),
  });
  if (result.ok) revalidatePath(`${PORTALS[s.portal].base}/settings`);
  return result;
}
