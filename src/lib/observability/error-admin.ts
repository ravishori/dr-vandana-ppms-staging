import { authorizePracticePsychologist, type LifecycleFailure } from "@/lib/appointments/lifecycle";
import { appendAuditLog } from "@/lib/identity/audit";
import { authorizationService, type AuthorizationPrincipal } from "@/lib/identity/authorization";
import type { IdentityContext } from "@/lib/identity/context";
import { getErrorEvent, queryErrorEvents, resolveErrorEvent, type ErrorListFilters, type ErrorRow } from "@/lib/observability/error-store";

/**
 * Access-controlled reading and triage of the error log for the practice portal. Only a signed-in psychologist who holds the
 * VIEW_AUDIT_LOGS permission may use it (a patient, anonymous visitor or any other role is refused). Rows contain sanitised
 * operational data only; nothing here can reveal a request body, credential or personal data because none is ever stored.
 */
const FORBIDDEN: LifecycleFailure = { ok: false, code: "FORBIDDEN", message: "You do not have access to that." } as LifecycleFailure;

async function authorize(ctx: IdentityContext, principal: AuthorizationPrincipal | null): Promise<{ ok: true; userId: string } | LifecycleFailure> {
  const base = await authorizePracticePsychologist(ctx, principal);
  if (!base.ok) return base;
  const access = authorizationService.canAccess(principal, { roles: ["PSYCHOLOGIST"], permission: "VIEW_AUDIT_LOGS" });
  return access.allowed ? { ok: true, userId: base.principal.userId } : FORBIDDEN;
}

export async function listErrors(ctx: IdentityContext, principal: AuthorizationPrincipal | null, filters: ErrorListFilters) {
  const auth = await authorize(ctx, principal);
  if (!auth.ok) return auth;
  return { ok: true as const, ...(await queryErrorEvents(ctx.db, filters)) };
}

export async function getError(ctx: IdentityContext, principal: AuthorizationPrincipal | null, id: string): Promise<({ ok: true; row: ErrorRow }) | LifecycleFailure> {
  const auth = await authorize(ctx, principal);
  if (!auth.ok) return auth;
  const row = await getErrorEvent(ctx.db, id);
  return row ? { ok: true, row } : ({ ok: false, code: "NOT_FOUND", message: "That error was not found." } as LifecycleFailure);
}

export async function updateErrorResolution(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  input: { id: string; status: string; note?: string },
): Promise<{ ok: true; message: string } | LifecycleFailure> {
  const auth = await authorize(ctx, principal);
  if (!auth.ok) return auth;
  const existing = await getErrorEvent(ctx.db, input.id);
  if (!existing) return { ok: false, code: "NOT_FOUND", message: "That error was not found." } as LifecycleFailure;
  const result = await resolveErrorEvent(ctx.db, { id: input.id, status: input.status, note: input.note, userId: auth.userId, now: ctx.now() });
  if (!result.ok) return { ok: false, code: "VALIDATION", message: "Please choose a valid status." } as LifecycleFailure;
  await appendAuditLog(ctx, {
    actorUserId: auth.userId,
    action: "ERROR_EVENT_UPDATED",
    targetType: "error_event",
    targetId: existing.errorUuid,
    result: "SUCCESS",
    metadata: { status: input.status, severity: existing.severity },
  });
  return { ok: true, message: "Saved." };
}
