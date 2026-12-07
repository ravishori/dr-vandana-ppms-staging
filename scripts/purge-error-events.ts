/**
 * Retention for the error log (migration 0013): removes resolved/ignored errors not seen for 90 days and any error not seen for 365 days
 * (proposed defaults, owner approval pending; override with ERROR_RETENTION_CLOSED_DAYS and ERROR_RETENTION_ANY_DAYS).
 * Local or staging only (APP_ENVIRONMENT), like the notification worker. Prints a count only.
 */
import { isExplicitLocalOrStaging } from "../src/config/runtime-environment";
import { createAppIdentityContext } from "../src/lib/identity/runtime";
import { DEFAULT_RETENTION, purgeErrorEvents } from "../src/lib/observability/error-store";

async function main() {
  if (process.env.NODE_ENV === "production" || !isExplicitLocalOrStaging()) {
    console.error("errors:purge runs only when APP_ENVIRONMENT is exactly local or staging.");
    process.exit(1);
  }
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    console.error("Identity/database is not configured.");
    process.exit(1);
  }
  const days = (name: string, fallback: number) => {
    const value = Number.parseInt(process.env[name] ?? "", 10);
    return Number.isFinite(value) && value >= 1 ? value : fallback;
  };
  const removed = await purgeErrorEvents(identity.ctx.db, new Date(), {
    closedDays: days("ERROR_RETENTION_CLOSED_DAYS", DEFAULT_RETENTION.closedDays),
    anyDays: days("ERROR_RETENTION_ANY_DAYS", DEFAULT_RETENTION.anyDays),
  });
  console.info(JSON.stringify({ operation: "errorsPurge", removed }));
  process.exit(0);
}

main().catch(() => {
  console.error("Error log purge failed.");
  process.exit(1);
});
