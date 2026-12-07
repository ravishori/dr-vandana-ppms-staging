import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";

import { and, desc, eq, ilike, inArray, lt, or, sql, type SQL } from "drizzle-orm";

import type { IdentityDb } from "@/lib/identity/db";
import { errorEvents } from "@/lib/observability/error-schema";
import { sanitizeErrorText } from "@/lib/observability/error-sanitizer";
import type { ErrorEvent } from "@/lib/observability/error-types";

/**
 * Database persistence of error events. Designed so that logging can never make things worse:
 *  - every call is wrapped; a failure returns false and is reported ONLY to the file/console logger, never back into
 *    this store (re-entrancy guard), so a broken database cannot cause a logging loop;
 *  - the file logger is independent of this store (see file-logger.ts);
 *  - one row per fingerprint, repeats increment occurrence_count; a recurrence of a resolved error reopens it.
 */
let storeOverride: IdentityDb | null | undefined;
let cachedDb: IdentityDb | null | undefined;
/** True only inside a persist call's own async context, so a failure while storing cannot trigger another store (no loop) while unrelated concurrent reports are unaffected. */
const persistContext = new AsyncLocalStorage<boolean>();

/** Tests inject a database (or null to simulate "no database"). */
export function setErrorStoreForTests(db: IdentityDb | null | undefined): void {
  storeOverride = db;
  cachedDb = undefined;
}

async function resolveDb(): Promise<IdentityDb | null> {
  if (storeOverride !== undefined) return storeOverride;
  if (cachedDb !== undefined) return cachedDb;
  if (process.env.NEXT_RUNTIME === "edge" || process.env.NODE_ENV === "test" || !process.env.DATABASE_URL) {
    cachedDb = null;
    return null;
  }
  try {
    const { createAppIdentityContext } = await import("@/lib/identity/runtime");
    const identity = createAppIdentityContext();
    cachedDb = identity.ok ? identity.ctx.db : null;
  } catch {
    cachedDb = null;
  }
  return cachedDb;
}

export function errorFingerprint(event: Pick<ErrorEvent, "source" | "category" | "code" | "route" | "exceptionType" | "operation">): string {
  return createHash("sha256")
    .update([event.source, event.category, event.code, event.route ?? "", event.exceptionType ?? "", event.operation ?? ""].join("|"))
    .digest("hex")
    .slice(0, 40);
}

/** Returns true when the event was stored. Never throws. */
export async function persistErrorEvent(event: ErrorEvent): Promise<boolean> {
  if (persistContext.getStore()) return false;
  return persistContext.run(true, () => persistInner(event));
}

async function persistInner(event: ErrorEvent): Promise<boolean> {
  try {
    const db = await resolveDb();
    if (!db) return false;
    const now = new Date(event.timestamp);
    const at = Number.isNaN(now.getTime()) ? new Date() : now;
    await db
      .insert(errorEvents)
      .values({
        id: randomUUID(),
        errorUuid: randomUUID(),
        correlationId: event.correlationId,
        fingerprint: errorFingerprint(event),
        environment: event.environment,
        component: event.source,
        category: event.category,
        code: event.code,
        severity: event.severity,
        message: event.storedMessage ?? event.message,
        exceptionType: event.exceptionType ?? null,
        sanitizedStackTrace: event.sanitizedStack ?? null,
        route: event.route ?? null,
        httpMethod: event.httpMethod ?? null,
        httpStatus: event.httpStatus ?? null,
        sanitizedMetadata: event.metadata ?? null,
        occurrenceCount: 1,
        firstSeenAt: at,
        lastSeenAt: at,
        createdAt: at,
        resolutionStatus: "OPEN",
      })
      .onConflictDoUpdate({
        target: errorEvents.fingerprint,
        set: {
          occurrenceCount: sql`${errorEvents.occurrenceCount} + 1`,
          lastSeenAt: at,
          correlationId: event.correlationId,
          severity: event.severity,
          message: event.storedMessage ?? event.message,
          httpStatus: event.httpStatus ?? null,
          // a recurrence reopens an error that had been resolved or ignored
          resolutionStatus: sql`CASE WHEN ${errorEvents.resolutionStatus} IN ('RESOLVED', 'IGNORED') THEN 'OPEN' ELSE ${errorEvents.resolutionStatus} END`,
          resolvedAt: sql`CASE WHEN ${errorEvents.resolutionStatus} IN ('RESOLVED', 'IGNORED') THEN NULL ELSE ${errorEvents.resolvedAt} END`,
        },
      });
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading, resolving and retention (used by the practice portal's Errors page and the purge script)
// ---------------------------------------------------------------------------------------------------------------------

export const ERROR_PAGE_SIZE = 25;
export const RESOLUTION_STATUSES = ["OPEN", "ACKNOWLEDGED", "RESOLVED", "IGNORED"] as const;
export const SEVERITIES = ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] as const;

export type ErrorListFilters = {
  severity?: string;
  component?: string;
  category?: string;
  status?: string;
  from?: string; // YYYY-MM-DD
  to?: string;
  q?: string; // correlation id, code or message
  page?: number;
};

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);
const validDay = (value: string | undefined) => (value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? value : undefined);

export function normaliseErrorFilters(input: ErrorListFilters) {
  const pick = (value: string | undefined, allowed: readonly string[]) => (value && allowed.includes(value) ? value : "");
  const text = (value: string | undefined, max = 60) => (value ?? "").replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, max);
  return {
    severity: pick(input.severity, SEVERITIES),
    status: pick(input.status, RESOLUTION_STATUSES),
    component: text(input.component, 30),
    category: text(input.category, 30),
    from: validDay(input.from) ?? "",
    to: validDay(input.to) ?? "",
    q: (input.q ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
    page: Number.isInteger(input.page) && (input.page as number) >= 1 ? Math.min(input.page as number, 10_000) : 1,
  };
}

export type ErrorRow = typeof errorEvents.$inferSelect;

export async function queryErrorEvents(db: IdentityDb, input: ErrorListFilters) {
  const f = normaliseErrorFilters(input);
  const conditions: SQL[] = [];
  if (f.severity) conditions.push(eq(errorEvents.severity, f.severity));
  if (f.status) conditions.push(eq(errorEvents.resolutionStatus, f.status));
  if (f.component) conditions.push(eq(errorEvents.component, f.component));
  if (f.category) conditions.push(eq(errorEvents.category, f.category));
  if (f.from) conditions.push(sql`${errorEvents.lastSeenAt} >= ${`${f.from}T00:00:00+05:30`}::timestamptz`);
  if (f.to) conditions.push(sql`${errorEvents.lastSeenAt} < (${`${f.to}T00:00:00+05:30`}::timestamptz + interval '1 day')`);
  if (f.q) {
    const pattern = `%${escapeLike(f.q)}%`;
    conditions.push(or(ilike(errorEvents.correlationId, pattern), ilike(errorEvents.code, pattern), ilike(errorEvents.message, pattern), ilike(errorEvents.route, pattern)) as SQL);
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const [totalRow] = await db.select({ value: sql<number>`count(*)::int` }).from(errorEvents).where(where);
  const total = Number(totalRow?.value ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / ERROR_PAGE_SIZE));
  const page = Math.min(f.page, pageCount);
  const rows = await db
    .select()
    .from(errorEvents)
    .where(where)
    .orderBy(desc(errorEvents.lastSeenAt), desc(errorEvents.id))
    .limit(ERROR_PAGE_SIZE)
    .offset((page - 1) * ERROR_PAGE_SIZE);
  return { rows, total, page, pageCount, filters: f };
}

export async function getErrorEvent(db: IdentityDb, id: string): Promise<ErrorRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db.select().from(errorEvents).where(eq(errorEvents.id, id)).limit(1);
  return row ?? null;
}

export async function resolveErrorEvent(
  db: IdentityDb,
  input: { id: string; status: string; note?: string | null; userId: string; now: Date },
): Promise<{ ok: true } | { ok: false; code: "NOT_FOUND" | "INVALID" }> {
  if (!(RESOLUTION_STATUSES as readonly string[]).includes(input.status)) return { ok: false, code: "INVALID" };
  const note = input.note ? sanitizeErrorText(input.note, 500) : null;
  const closed = input.status === "RESOLVED" || input.status === "IGNORED";
  const updated = await db
    .update(errorEvents)
    .set({
      resolutionStatus: input.status,
      resolutionNote: note,
      resolvedAt: closed ? input.now : null,
      resolvedByUserId: closed ? input.userId : null,
    })
    .where(eq(errorEvents.id, input.id))
    .returning({ id: errorEvents.id });
  return updated.length === 1 ? { ok: true } : { ok: false, code: "NOT_FOUND" };
}

/**
 * Retention. Proposed defaults (owner approval pending): resolved or ignored errors are kept 90 days after they were last seen,
 * anything else 365 days. Returns the number of rows removed.
 */
export const DEFAULT_RETENTION = { closedDays: 90, anyDays: 365 } as const;
export async function purgeErrorEvents(db: IdentityDb, now: Date, options: { closedDays?: number; anyDays?: number } = {}): Promise<number> {
  const closedDays = options.closedDays ?? DEFAULT_RETENTION.closedDays;
  const anyDays = options.anyDays ?? DEFAULT_RETENTION.anyDays;
  const closedCutoff = new Date(now.getTime() - closedDays * 86_400_000);
  const anyCutoff = new Date(now.getTime() - anyDays * 86_400_000);
  const closed = await db
    .delete(errorEvents)
    .where(and(inArray(errorEvents.resolutionStatus, ["RESOLVED", "IGNORED"]), lt(errorEvents.lastSeenAt, closedCutoff)))
    .returning({ id: errorEvents.id });
  const old = await db.delete(errorEvents).where(lt(errorEvents.lastSeenAt, anyCutoff)).returning({ id: errorEvents.id });
  return closed.length + old.length;
}
