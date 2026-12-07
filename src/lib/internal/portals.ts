import type { InternalRole } from "@/lib/identity/constants";
import type { SessionCookieKind } from "@/lib/identity/cookies";

/**
 * The three internal portals. The role is derived HERE, on the server, from the portal; no browser input ever names a role.
 * Each portal has its own session cookie, so a session of one portal is never accepted by another.
 */
export type PortalId = "super-admin" | "admin" | "staff";

export const PORTALS: Record<
  PortalId,
  {
    role: InternalRole;
    cookie: SessionCookieKind;
    base: string;
    title: string;
    kicker: string;
  }
> = {
  "super-admin": {
    role: "SUPER_ADMIN",
    cookie: "superadmin",
    base: "/super-admin",
    title: "Super Admin sign-in",
    kicker: "Restricted access",
  },
  admin: {
    role: "ADMIN",
    cookie: "admin",
    base: "/admin",
    title: "Administrator sign-in",
    kicker: "Restricted access",
  },
  staff: {
    role: "STAFF",
    cookie: "staff",
    base: "/staff",
    title: "Staff sign-in",
    kicker: "Restricted access",
  },
};

export function isPortalId(value: unknown): value is PortalId {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(PORTALS, value)
  );
}

export const loginPath = (portal: PortalId) => `${PORTALS[portal].base}/login`;
export const mfaPath = (portal: PortalId, enroll = false) =>
  `${PORTALS[portal].base}/mfa${enroll ? "?enroll=1" : ""}`;
export const changePasswordPath = (portal: PortalId) =>
  `${PORTALS[portal].base}/change-password`;
export const homePath = (portal: PortalId) => PORTALS[portal].base;
