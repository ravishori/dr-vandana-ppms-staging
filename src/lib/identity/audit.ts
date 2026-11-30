import { sanitizeMetadata } from "@/lib/identity/audit-metadata";
import type { IdentityContext } from "@/lib/identity/context";
import { generateUuid } from "@/lib/identity/crypto";
import type { IdentityDb } from "@/lib/identity/db";
import { auditLogs, securityEvents } from "@/lib/identity/schema";
import type { SecurityEventType } from "@/lib/identity/constants";

export type AuditResult = "SUCCESS" | "FAILURE" | "DENIED";

export async function appendAuditLog(
  ctx: IdentityContext,
  input: {
    actorUserId?: string | null;
    action: string;
    targetType?: string;
    targetId?: string;
    result: AuditResult;
    metadata?: Record<string, unknown>;
    db?: IdentityDb;
  },
): Promise<void> {
  const db = input.db ?? ctx.db;
  await db.insert(auditLogs).values({
    id: generateUuid(),
    actorUserId: input.actorUserId ?? null,
    action: input.action,
    targetType: input.targetType ?? null,
    targetId: input.targetId ?? null,
    result: input.result,
    metadata: sanitizeMetadata(input.metadata, "audit") ?? null,
    createdAt: ctx.now(),
  });
}

export async function recordSecurityEvent(
  ctx: IdentityContext,
  input: {
    userId?: string | null;
    eventType: SecurityEventType;
    ipHash?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await ctx.db.insert(securityEvents).values({
    id: generateUuid(),
    userId: input.userId ?? null,
    eventType: input.eventType,
    ipHash: input.ipHash ?? null,
    metadata: sanitizeMetadata(input.metadata, "security_event") ?? null,
    createdAt: ctx.now(),
  });
}
