import { NextResponse, type NextRequest } from "next/server";

import {
  ADMIN_SESSION_COOKIE,
  PATIENT_SESSION_COOKIE,
  PRACTICE_SESSION_COOKIE,
  STAFF_SESSION_COOKIE,
  SUPER_ADMIN_SESSION_COOKIE,
} from "@/lib/identity/constants";
import { acceptCorrelationId } from "@/lib/observability/error-redaction";

/**
 * Edge protection for the private portals (PPMS component 4).
 *
 * Source: Lineage B 9a87deb, with the legacy question-portal authentication removed.
 *
 * The edge only checks that a session COOKIE EXISTS and redirects to the right login
 * page; it never validates it. Every page and server action must still validate the
 * session, role, MFA state and resource ownership on the server.
 *
 * - /patient/*              public auth pages pass; everything else needs the session cookie.
 * - /psychologist/practice  login and forgot-password pass; everything else needs the cookie.
 * - other /psychologist/*   legacy question-portal and crisis routes are not part of this
 *                           application; the legacy cookie grants nothing and the request is
 *                           sent to the practice login.
 * - /super-admin, /admin, /staff   internal portals: the login page passes; everything else needs that portal's own cookie.
 * Public site routes are not matched at all (see `config.matcher`).
 */
const PATIENT_PUBLIC_PREFIXES = [
  "/patient/register",
  "/patient/login",
  "/patient/verify-email",
  "/patient/verify-phone",
  "/patient/forgot-password",
  "/patient/reset-password",
];

const PRACTICE_PUBLIC_PATHS = [
  "/psychologist/practice/login",
  "/psychologist/practice/forgot-password",
];

/** Internal portals (RBAC phase): each has its own session cookie and a public login page; everything else needs the cookie. */
const INTERNAL_PORTALS = [
  { prefix: "/super-admin", cookie: SUPER_ADMIN_SESSION_COOKIE },
  { prefix: "/admin", cookie: ADMIN_SESSION_COOKIE },
  { prefix: "/staff", cookie: STAFF_SESSION_COOKIE },
] as const;

function withPrivateHeaders(response: NextResponse): NextResponse {
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}

function nextPrivate(): NextResponse {
  return withPrivateHeaders(NextResponse.next());
}

function redirectPrivate(path: string, request: NextRequest): NextResponse {
  return withPrivateHeaders(NextResponse.redirect(new URL(path, request.url)));
}

/**
 * Every request that reaches the middleware gets a correlation id (a safe caller-supplied one is kept). It is forwarded to the
 * route handlers and server code as the x-correlation-id request header and returned on the response, so one id ties together the
 * browser report, the server log line and the database error row.
 */
export function middleware(request: NextRequest) {
  const correlationId = acceptCorrelationId(request.headers.get("x-correlation-id")) ?? `REQ-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const response = route(request);
  if (response.headers.get("x-middleware-next") === "1") {
    const forwarded = new Headers(request.headers);
    forwarded.set("x-correlation-id", correlationId);
    const next = NextResponse.next({ request: { headers: forwarded } });
    response.headers.forEach((value, key) => {
      if (!key.startsWith("x-middleware-")) next.headers.set(key, value);
    });
    next.headers.set("x-correlation-id", correlationId);
    return next;
  }
  response.headers.set("x-correlation-id", correlationId);
  return response;
}

function route(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;

  if (pathname === "/patient" || pathname.startsWith("/patient/")) {
    const isPublic = PATIENT_PUBLIC_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    );
    if (isPublic) {
      return nextPrivate();
    }
    if (!request.cookies.get(PATIENT_SESSION_COOKIE)?.value) {
      return redirectPrivate("/patient/login", request);
    }
    return nextPrivate();
  }

  for (const portal of INTERNAL_PORTALS) {
    if (pathname === portal.prefix || pathname.startsWith(`${portal.prefix}/`)) {
      if (pathname === `${portal.prefix}/login`) {
        return nextPrivate();
      }
      if (!request.cookies.get(portal.cookie)?.value) {
        return redirectPrivate(`${portal.prefix}/login`, request);
      }
      return nextPrivate();
    }
  }

  if (pathname === "/psychologist" || pathname.startsWith("/psychologist/")) {
    if (PRACTICE_PUBLIC_PATHS.includes(pathname)) {
      return nextPrivate();
    }
    if (pathname === "/psychologist/practice" || pathname.startsWith("/psychologist/practice/")) {
      if (!request.cookies.get(PRACTICE_SESSION_COOKIE)?.value) {
        return redirectPrivate("/psychologist/practice/login", request);
      }
      return nextPrivate();
    }
    // Legacy question-portal / crisis paths: not served here, legacy cookie is ignored.
    return redirectPrivate("/psychologist/practice/login", request);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/psychologist/:path*", "/patient/:path*", "/super-admin/:path*", "/admin/:path*", "/staff/:path*", "/api/internal/:path*"],
};
