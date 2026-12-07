"use server";

import { revalidatePath } from "next/cache";

import { updateErrorResolution } from "@/lib/observability/error-admin";
import { loadAuthorizedPracticeSession } from "@/lib/practice/session";

export async function updateErrorAction(input: { id: string; status: string; note?: string }): Promise<{ ok: boolean; message: string }> {
  const session = await loadAuthorizedPracticeSession();
  if (!session.ok) return { ok: false, message: session.message };
  const result = await updateErrorResolution(session.ctx, session.principal, {
    id: String(input.id ?? ""),
    status: String(input.status ?? ""),
    note: typeof input.note === "string" ? input.note.slice(0, 500) : undefined,
  });
  if (result.ok) {
    revalidatePath("/psychologist/practice/errors");
    revalidatePath("/psychologist/practice/errors/[id]", "page");
  }
  return { ok: result.ok, message: result.message };
}
