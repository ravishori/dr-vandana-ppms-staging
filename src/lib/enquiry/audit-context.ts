/**
 * Transaction-local context for the S2-A database triggers (intended use; no audit writer is introduced here).
 *
 * Rescheduling or cancelling an appointment request needs an acting user, and audit rows may carry a correlation id. The
 * database cannot know the application user behind a shared connection, so the caller ASSERTS the identity through
 * transaction-local settings; the trigger validates that the user is an active PSYCHOLOGIST or SUPER_ADMIN and records the
 * source as `application_asserted` together with the authenticated database role (`session_user`). The settings must be
 * made in the SAME transaction as the change (`set_config(..., true)` lasts until the transaction ends).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CORRELATION = /^[A-Za-z0-9_.:-]{1,64}$/;

export type AuditContext = { actorUserId?: string | null; correlationId?: string | null };

/** The statement (and its values) that establishes the context. Throws on malformed input; sends nothing itself. */
export function buildAuditContextStatement(context: AuditContext): { text: string; values: [string, string] } {
  const actor = context.actorUserId ?? "";
  const correlation = context.correlationId ?? "";
  if (actor !== "" && !UUID.test(actor)) throw new Error("audit_context_invalid_actor");
  if (correlation !== "" && !CORRELATION.test(correlation)) throw new Error("audit_context_invalid_correlation");
  return {
    text: "SELECT set_config('ppms.actor_user_id', $1, true), set_config('ppms.correlation_id', $2, true)",
    values: [actor, correlation],
  };
}
