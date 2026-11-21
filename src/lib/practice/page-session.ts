import { redirect } from "next/navigation";

import { readPracticeSessionCookie } from "@/lib/identity/cookies";
import { loadPrincipal } from "@/lib/identity/principal";
import { createAppIdentityContext } from "@/lib/identity/runtime";
import { readSession } from "@/lib/identity/sessions";

const LOGIN = "/psychologist/practice/login";

/**
 * Server-side gate for the intermediate authentication pages (MFA, forced password change).
 * Middleware only sees that a cookie exists; this validates the database session and role.
 * `stage: "mfa"` requires a valid session that has NOT yet completed MFA.
 * `stage: "password"` requires a valid session that HAS completed MFA.
 */
export async function requirePsychologistAuthStage(stage: "mfa" | "password") {
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    redirect(LOGIN);
  }
  const session = await readSession(identity.ctx, await readPracticeSessionCookie());
  if (!session) {
    redirect(LOGIN);
  }
  const principal = await loadPrincipal(identity.ctx, session);
  if (!principal.roles.includes("PSYCHOLOGIST")) {
    redirect(LOGIN);
  }
  if (stage === "mfa" && session.mfaCompleted) {
    redirect("/psychologist/practice/appointments");
  }
  if (stage === "password" && !session.mfaCompleted) {
    redirect("/psychologist/practice/mfa");
  }
}
