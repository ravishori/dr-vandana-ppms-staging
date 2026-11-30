"use server";

import { revalidatePath } from "next/cache";

import { runNotificationCycle } from "@/lib/notifications/process";
import { loadAuthorizedPracticeSession } from "@/lib/practice/session";

export type RunNowResult = { ok: boolean; message: string };

/** Plans due reminders and delivers due messages now. The psychologist session is validated first; only counts are returned. */
export async function runNotificationsNowAction(): Promise<RunNowResult> {
  const session = await loadAuthorizedPracticeSession();
  if (!session.ok) return { ok: false, message: session.message };
  const ctx = session.ctx;
  try {
    const { reminders, delivery } = await runNotificationCycle(ctx);
    revalidatePath("/psychologist/practice/notifications");
    return {
      ok: true,
      message: `Done. Sent ${delivery.sent}, will retry ${delivery.retry}, failed ${delivery.dead}, skipped ${delivery.skipped}. Reminders planned: ${reminders.planned}.`,
    };
  } catch {
    return { ok: false, message: "Something went wrong while sending. Nothing was lost; it will be tried again." };
  }
}
