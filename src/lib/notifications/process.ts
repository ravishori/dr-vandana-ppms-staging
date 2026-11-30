import type { IdentityContext } from "@/lib/identity/context";
import { loadNotificationDispatcherSettings } from "@/lib/notifications/config";
import { createDatabaseConsentReader } from "@/lib/notifications/consent";
import { TEST_NOTIFICATION_SETTINGS } from "@/lib/notifications/constants";
import {
  processNotificationBatch,
  type NotificationBatchStats,
  type NotificationDispatcherDeps,
} from "@/lib/notifications/dispatcher";
import { resolveAppointmentEmailSender } from "@/lib/notifications/email-adapter";
import { enqueueDueReminders } from "@/lib/notifications/reminders";
import { createDisabledWhatsAppService } from "@/lib/notifications/whatsapp";

export function createRuntimeNotificationDeps(
  ctx: IdentityContext,
): NotificationDispatcherDeps {
  const settings =
    ctx.config.nodeEnv === "test"
      ? { ...TEST_NOTIFICATION_SETTINGS }
      : loadNotificationDispatcherSettings();
  return {
    db: ctx.db,
    now: ctx.now,
    email: resolveAppointmentEmailSender({
      nodeEnv: ctx.config.nodeEnv,
      email: ctx.email,
      timeoutMs: settings.providerTimeoutMs,
    }),
    // WhatsApp is out of scope for the PPMS: always disabled, never dispatched.
    whatsapp: createDisabledWhatsAppService(),
    consent: createDatabaseConsentReader(ctx),
    settings,
    nodeEnv: ctx.config.nodeEnv,
    auditCtx: ctx,
    whatsappDispatchEnabled: false,
  };
}

export async function processDueNotifications(
  ctx: IdentityContext,
): Promise<NotificationBatchStats> {
  return processNotificationBatch(createRuntimeNotificationDeps(ctx));
}

/** One scheduler tick: plan reminders that have come due, then deliver everything that is due. Safe to run repeatedly and concurrently. */
export async function runNotificationCycle(
  ctx: IdentityContext,
): Promise<{ reminders: { considered: number; planned: number }; delivery: NotificationBatchStats }> {
  const reminders = await enqueueDueReminders(ctx);
  const delivery = await processDueNotifications(ctx);
  return { reminders, delivery };
}
