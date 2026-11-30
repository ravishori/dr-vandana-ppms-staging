/**
 * Development/test notification worker: plans due appointment reminders, then delivers every due message.
 * Not a public HTTP route. Local/staging only (APP_ENVIRONMENT), synthetic data only; WhatsApp is disabled.
 */

import { isExplicitLocalOrStaging } from "../src/config/runtime-environment";
import { loadIdentityConfig } from "../src/lib/identity/config";
import { createAppIdentityContext } from "../src/lib/identity/runtime";
import { runNotificationCycle } from "../src/lib/notifications/process";

async function main() {
  if (process.env.NODE_ENV === "production") {
    console.error(
      "notifications:process is a development/test command. Production worker hosting remains OPEN.",
    );
    process.exit(1);
  }
  if (!isExplicitLocalOrStaging()) {
    console.error(
      "notifications:process runs only when APP_ENVIRONMENT is exactly local or staging. Synthetic data only.",
    );
    process.exit(1);
  }
  const config = loadIdentityConfig();
  if (config.nodeEnv === "production") {
    console.error(
      "notifications:process is a development/test command. Production worker hosting remains OPEN.",
    );
    process.exit(1);
  }
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    console.error("Identity/database is not configured.");
    process.exit(1);
  }
  const { reminders, delivery: stats } = await runNotificationCycle(identity.ctx);
  console.info(
    JSON.stringify({
      operation: "notificationsProcess",
      expanded: stats.expanded,
      claimed: stats.claimed,
      sent: stats.sent,
      retry: stats.retry,
      dead: stats.dead,
      skipped: stats.skipped,
      remindersPlanned: reminders.planned,
    }),
  );
}

main().catch(() => {
  console.error("Notification processing failed.");
  process.exit(1);
});
