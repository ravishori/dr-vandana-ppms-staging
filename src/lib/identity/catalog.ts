import { eq } from "drizzle-orm";

import {
  ADMIN_PERMISSIONS,
  CLINICAL_PERMISSIONS,
  PRACTICE_PERMISSIONS,
  type PermissionName,
  type RoleName,
} from "@/lib/identity/constants";
import { generateUuid } from "@/lib/identity/crypto";
import type { IdentityDb } from "@/lib/identity/db";
import { permissions, rolePermissions, roles } from "@/lib/identity/schema";

const ROLE_DESCRIPTIONS: Record<RoleName, string> = {
  SUPER_ADMIN:
    "Platform and practice configuration. No automatic clinical access.",
  ADMIN:
    "Operational administration: error investigation, reports, appointment overview, STAFF accounts. No system configuration.",
  PSYCHOLOGIST: "Practice operations for the psychologist.",
  STAFF:
    "Front-desk operations only: limited appointment view and message status.",
  PATIENT: "Own-resource access through ownership rules.",
};

const PERMISSION_DESCRIPTIONS: Record<PermissionName, string> = {
  MANAGE_PRACTICE_SETTINGS: "Manage practice configuration.",
  MANAGE_CONTACT_SETTINGS: "Manage contact configuration.",
  MANAGE_LOCATION_SETTINGS: "Manage location configuration.",
  MANAGE_APPOINTMENT_SETTINGS: "Manage appointment configuration.",
  MANAGE_NOTIFICATION_SETTINGS: "Manage notification configuration.",
  MANAGE_PUBLIC_SITE_SETTINGS: "Manage selected public-site configuration.",
  MANAGE_USERS: "Manage user accounts.",
  MANAGE_ROLES: "Change which grantable permissions ADMIN and STAFF hold.",
  VIEW_AUDIT_LOGS: "View the error log in the practice portal.",
  MANAGE_SYSTEM_SETTINGS: "Manage system configuration.",
  VIEW_ERRORS: "View the error log (sanitised summary).",
  RESOLVE_ERRORS:
    "Acknowledge, resolve or ignore errors and add resolution notes.",
  VIEW_ERROR_TECHNICAL_DETAILS:
    "View stack frames and technical metadata of errors.",
  VIEW_SECURITY_LOGS: "View security events and the audit log.",
  VIEW_ADMIN_ACTIVITY: "View the administrative activity history.",
  VIEW_SYSTEM_HEALTH: "View system health indicators.",
  VIEW_REPORTS: "View operational reports (counts only).",
  VIEW_ALL_APPOINTMENTS:
    "View all appointments with limited patient information.",
  VIEW_MESSAGE_STATUS: "View message delivery status (no addresses or text).",
  MANAGE_STAFF_ACCOUNTS: "Create, suspend and reset STAFF accounts.",
  MANAGE_ADMIN_ACCOUNTS:
    "Create, suspend and reset ADMIN accounts (SUPER_ADMIN only).",
  VIEW_FRONTDESK_APPOINTMENTS:
    "View today's and upcoming appointments for the front desk.",
  VIEW_CLINICAL_RECORDS: "View clinical records (Option C — not granted).",
  VIEW_PRIVATE_CLINICAL_NOTES:
    "View private clinical notes (Option C — not granted).",
  MANAGE_CLINICAL_NOTES: "Manage clinical notes (Option C — not granted).",
  VIEW_CLINICAL_DOCUMENTS: "View clinical documents (Option C — not granted).",
  MANAGE_CLINICAL_DOCUMENTS:
    "Manage clinical documents (Option C — not granted).",
};

/** Default grants for a NEW permission row. Existing grants are never changed by seeding (a SUPER_ADMIN may have edited them). */
const PSYCHOLOGIST_DEFAULTS = new Set<PermissionName>([
  "MANAGE_PRACTICE_SETTINGS",
  "MANAGE_CONTACT_SETTINGS",
  "MANAGE_LOCATION_SETTINGS",
  "MANAGE_APPOINTMENT_SETTINGS",
  "MANAGE_NOTIFICATION_SETTINGS",
  "VIEW_AUDIT_LOGS",
]);
const ADMIN_DEFAULTS = new Set<PermissionName>([
  "VIEW_ERRORS",
  "RESOLVE_ERRORS",
  "VIEW_SYSTEM_HEALTH",
  "VIEW_REPORTS",
  "VIEW_ALL_APPOINTMENTS",
  "VIEW_MESSAGE_STATUS",
  "MANAGE_STAFF_ACCOUNTS",
]);
const STAFF_DEFAULTS = new Set<PermissionName>([
  "VIEW_FRONTDESK_APPOINTMENTS",
  "VIEW_MESSAGE_STATUS",
]);

/**
 * Idempotent: creates any missing role or permission and grants a permission only when that permission row is created now
 * (migration 0014 does the same for databases that already exist). Safe to run repeatedly.
 */
export async function seedIdentityCatalog(
  db: IdentityDb,
  now: Date,
): Promise<void> {
  const existingRoles = new Set(
    (await db.select({ name: roles.name }).from(roles)).map((row) => row.name),
  );
  const missingRoles = (Object.keys(ROLE_DESCRIPTIONS) as RoleName[]).filter(
    (name) => !existingRoles.has(name),
  );
  if (missingRoles.length > 0) {
    await db
      .insert(roles)
      .values(
        missingRoles.map((name) => ({
          id: generateUuid(),
          name,
          description: ROLE_DESCRIPTIONS[name],
          createdAt: now,
        })),
      );
  }

  const existingPermissions = new Set(
    (await db.select({ name: permissions.name }).from(permissions)).map(
      (row) => row.name,
    ),
  );
  const wanted: { name: PermissionName; clinical: boolean }[] = [
    ...PRACTICE_PERMISSIONS.map((name) => ({
      name: name as PermissionName,
      clinical: false,
    })),
    ...ADMIN_PERMISSIONS.map((name) => ({
      name: name as PermissionName,
      clinical: false,
    })),
    ...CLINICAL_PERMISSIONS.map((name) => ({
      name: name as PermissionName,
      clinical: true,
    })),
  ];
  const created = wanted.filter((item) => !existingPermissions.has(item.name));
  if (created.length > 0) {
    await db.insert(permissions).values(
      created.map((item) => ({
        id: generateUuid(),
        name: item.name,
        description: PERMISSION_DESCRIPTIONS[item.name],
        isClinical: item.clinical,
        createdAt: now,
      })),
    );
  }
  if (created.length === 0 && missingRoles.length === 0) return;

  const roleByName = new Map(
    (await db.select().from(roles)).map((row) => [row.name, row]),
  );
  const permissionByName = new Map(
    (await db.select().from(permissions)).map((row) => [row.name, row]),
  );
  const defaultsFor = (name: PermissionName): RoleName[] => {
    const holders: RoleName[] = [];
    if (!CLINICAL_PERMISSIONS.includes(name as never))
      holders.push("SUPER_ADMIN");
    if (PSYCHOLOGIST_DEFAULTS.has(name)) holders.push("PSYCHOLOGIST");
    if (ADMIN_DEFAULTS.has(name)) holders.push("ADMIN");
    if (STAFF_DEFAULTS.has(name)) holders.push("STAFF");
    return holders;
  };
  const grants: { roleId: string; permissionId: string }[] = [];
  // Defaults apply to new permission rows, and to roles created now (a fresh database creates its roles after migration 0014
  // has already inserted the permissions, so those roles would otherwise start with nothing).
  const createdNames = new Set(created.map((item) => item.name));
  const newRoles = new Set<RoleName>(missingRoles);
  for (const item of wanted) {
    const permission = permissionByName.get(item.name);
    if (!permission) continue;
    for (const holder of defaultsFor(item.name)) {
      if (!createdNames.has(item.name) && !newRoles.has(holder)) continue;
      const role = roleByName.get(holder);
      if (role) grants.push({ roleId: role.id, permissionId: permission.id });
    }
  }
  if (grants.length > 0) {
    await db.insert(rolePermissions).values(grants).onConflictDoNothing();
  }
}

export async function getRoleIdByName(
  db: IdentityDb,
  name: RoleName,
): Promise<string | null> {
  const [row] = await db
    .select({ id: roles.id })
    .from(roles)
    .where(eq(roles.name, name))
    .limit(1);
  return row?.id ?? null;
}
