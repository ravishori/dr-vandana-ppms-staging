import { cookies } from "next/headers";

import {
  ADMIN_SESSION_COOKIE,
  PATIENT_SESSION_COOKIE,
  PRACTICE_SESSION_COOKIE,
  STAFF_SESSION_COOKIE,
  SUPER_ADMIN_SESSION_COOKIE,
} from "@/lib/identity/constants";
import type { IdentityContext } from "@/lib/identity/context";
import { sessionCookieOptions } from "@/lib/identity/sessions";

/** Patients and psychologists use different cookies; each area reads only its own. */
export type SessionCookieKind = "patient" | "practice" | "superadmin" | "admin" | "staff";

const COOKIE_NAMES: Record<SessionCookieKind, string> = {
  patient: PATIENT_SESSION_COOKIE,
  practice: PRACTICE_SESSION_COOKIE,
  superadmin: SUPER_ADMIN_SESSION_COOKIE,
  admin: ADMIN_SESSION_COOKIE,
  staff: STAFF_SESSION_COOKIE,
};

export function sessionCookieNameFor(kind: SessionCookieKind): string {
  return COOKIE_NAMES[kind];
}

/**
 * `persistent` (Remember Me) sets a Max-Age so the browser keeps the cookie across restarts.
 * Otherwise a browser-session cookie is set (no Max-Age). Server-side idle and absolute
 * expiry apply either way.
 */
export async function setSessionCookie(
  ctx: IdentityContext,
  kind: SessionCookieKind,
  token: string,
  expiresAt: Date,
  persistent: boolean,
): Promise<void> {
  const store = await cookies();
  const maxAge = Math.max(
    1,
    Math.floor((expiresAt.getTime() - ctx.now().getTime()) / 1000),
  );
  const options = sessionCookieOptions(ctx, maxAge);
  if (persistent) {
    store.set(sessionCookieNameFor(kind), token, options);
  } else {
    const { httpOnly, secure, sameSite, path } = options;
    store.set(sessionCookieNameFor(kind), token, { httpOnly, secure, sameSite, path });
  }
}

export async function clearSessionCookie(
  ctx: IdentityContext,
  kind: SessionCookieKind,
): Promise<void> {
  const store = await cookies();
  store.set(sessionCookieNameFor(kind), "", {
    ...sessionCookieOptions(ctx, 0),
    maxAge: 0,
  });
}

export async function readSessionCookie(
  kind: SessionCookieKind,
): Promise<string | undefined> {
  const store = await cookies();
  return store.get(sessionCookieNameFor(kind))?.value;
}

export const setPracticeSessionCookie = (
  ctx: IdentityContext,
  token: string,
  expiresAt: Date,
  persistent = false,
) => setSessionCookie(ctx, "practice", token, expiresAt, persistent);
export const clearPracticeSessionCookie = (ctx: IdentityContext) =>
  clearSessionCookie(ctx, "practice");
export const readPracticeSessionCookie = () => readSessionCookie("practice");

export const setPatientSessionCookie = (
  ctx: IdentityContext,
  token: string,
  expiresAt: Date,
  persistent = false,
) => setSessionCookie(ctx, "patient", token, expiresAt, persistent);
export const clearPatientSessionCookie = (ctx: IdentityContext) =>
  clearSessionCookie(ctx, "patient");
export const readPatientSessionCookie = () => readSessionCookie("patient");
