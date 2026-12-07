import { appendAuditLog } from "@/lib/identity/audit";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import type { IdentityContext } from "@/lib/identity/context";
import type { IdentityDb } from "@/lib/identity/db";
import { systemSettings } from "@/lib/identity/schema";
import { allowed, type Denied } from "@/lib/internal/monitoring";
import { DEFAULT_RETENTION } from "@/lib/observability/error-store";

/**
 * SUPER_ADMIN-managed operational settings. Only the keys listed here exist; each has a validator and a default, and each is
 * read by real code (the error-log purge). No secret or credential can be stored: values are short integers.
 */
export const SETTING_DEFINITIONS = {
  error_retention_closed_days: {
    label: "Keep resolved or ignored errors for (days)",
    fallback: DEFAULT_RETENTION.closedDays,
    min: 7,
    max: 3650,
  },
  error_retention_any_days: {
    label: "Keep any error for at most (days)",
    fallback: DEFAULT_RETENTION.anyDays,
    min: 30,
    max: 3650,
  },
} as const;
export type SettingKey = keyof typeof SETTING_DEFINITIONS;

export function isSettingKey(value: string): value is SettingKey {
  return Object.prototype.hasOwnProperty.call(SETTING_DEFINITIONS, value);
}

export async function readSettingNumbers(
  db: IdentityDb,
): Promise<Record<SettingKey, number>> {
  const rows = await db.select().from(systemSettings);
  const values = Object.fromEntries(
    Object.entries(SETTING_DEFINITIONS).map(([key, def]) => [
      key,
      def.fallback,
    ]),
  ) as Record<SettingKey, number>;
  for (const row of rows) {
    if (!isSettingKey(row.key)) continue;
    const parsed = Number.parseInt(row.value, 10);
    const def = SETTING_DEFINITIONS[row.key];
    if (Number.isInteger(parsed) && parsed >= def.min && parsed <= def.max)
      values[row.key] = parsed;
  }
  return values;
}

export async function listSettings(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
) {
  if (!allowed(principal, "MANAGE_SYSTEM_SETTINGS"))
    return { ok: false, message: "You do not have access to that." } as Denied;
  const values = await readSettingNumbers(ctx.db);
  return {
    ok: true as const,
    settings: (Object.keys(SETTING_DEFINITIONS) as SettingKey[]).map((key) => ({
      key,
      label: SETTING_DEFINITIONS[key].label,
      value: values[key],
      min: SETTING_DEFINITIONS[key].min,
      max: SETTING_DEFINITIONS[key].max,
    })),
  };
}

export async function updateSetting(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  input: { key: string; value: string },
): Promise<{ ok: boolean; message: string }> {
  const actor = principal;
  if (!allowed(principal, "MANAGE_SYSTEM_SETTINGS")) {
    if (actor)
      await appendAuditLog(ctx, {
        actorUserId: actor.userId,
        action: "SYSTEM_SETTING_UPDATED",
        targetType: "system_setting",
        result: "DENIED",
      });
    return { ok: false, message: "You do not have access to that." };
  }
  if (!isSettingKey(input.key))
    return { ok: false, message: "Unknown setting." };
  const def = SETTING_DEFINITIONS[input.key];
  if (!/^\d{1,4}$/.test(input.value))
    return { ok: false, message: "Enter a whole number." };
  const number = Number.parseInt(input.value, 10);
  if (number < def.min || number > def.max)
    return {
      ok: false,
      message: `Enter a number from ${def.min} to ${def.max}.`,
    };
  const now = ctx.now();
  await ctx.db
    .insert(systemSettings)
    .values({
      key: input.key,
      value: String(number),
      updatedAt: now,
      updatedByUserId: principal.userId,
    })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: {
        value: String(number),
        updatedAt: now,
        updatedByUserId: principal.userId,
      },
    });
  await appendAuditLog(ctx, {
    actorUserId: principal.userId,
    action: "SYSTEM_SETTING_UPDATED",
    targetType: "system_setting",
    targetId: input.key,
    result: "SUCCESS",
    metadata: { value: number },
  });
  return { ok: true, message: "Saved." };
}
