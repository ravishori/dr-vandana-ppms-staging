import { NextResponse, type NextRequest } from "next/server";

import { PATIENT_SESSION_COOKIE, PRACTICE_SESSION_COOKIE } from "@/lib/identity/constants";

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
 * - /super-admin/*          disabled until its purpose is approved: answered with 404.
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

/** /super-admin is outside the initial integration; flip only by an approved change. */
const SUPER_ADMIN_ROUTES_ENABLED = false;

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

export function middleware(request: NextRequest) {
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

  if (pathname === "/super-admin" || pathname.startsWith("/super-admin/")) {
    if (!SUPER_ADMIN_ROUTES_ENABLED) {
      return withPrivateHeaders(new NextResponse(null, { status: 404 }));
    }
    return nextPrivate();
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
  matcher: ["/psychologist/:path*", "/patient/:path*", "/super-admin/:path*"],
};
