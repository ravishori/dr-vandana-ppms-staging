import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { NextRequest } from "next/server";

import {
  ADMIN_SESSION_COOKIE,
  PATIENT_SESSION_COOKIE,
  PRACTICE_SESSION_COOKIE,
  STAFF_SESSION_COOKIE,
  SUPER_ADMIN_SESSION_COOKIE,
} from "@/lib/identity/constants";
import { config, middleware } from "@/middleware";

const ORIGIN = "https://drvandana.example.test";
const LEGACY_COOKIE = "drvandana_portal_session";

function call(path: string, cookies: Record<string, string> = {}, extraHeaders: Record<string, string> = {}) {
  const cookie = Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  const headers = { ...(cookie ? { cookie } : {}), ...extraHeaders };
  return middleware(new NextRequest(`${ORIGIN}${path}`, Object.keys(headers).length > 0 ? { headers } : undefined));
}

const passes = (res: Response) => res.headers.get("x-middleware-next") === "1";
const redirectsTo = (res: Response) => {
  const loc = res.headers.get("location");
  return loc ? new URL(loc).pathname : null;
};
const withSession = { [PRACTICE_SESSION_COOKIE]: "synthetic-session-token" };
const withPatientSession = { [PATIENT_SESSION_COOKIE]: "synthetic-session-token" };

describe("edge protection: matcher and public site", () => {
  it("matches only the private portal prefixes and the internal error endpoint (which only gets a correlation id)", () => {
    assert.deepEqual([...config.matcher].sort(), ["/admin/:path*", "/api/internal/:path*", "/patient/:path*", "/psychologist/:path*", "/staff/:path*", "/super-admin/:path*"]);
  });

  it("adds a correlation id to matched requests, keeps a safe caller-supplied one, replaces an unsafe one, and forwards it to the route", () => {
    const fresh = call("/psychologist/practice/login");
    assert.match(fresh.headers.get("x-correlation-id") ?? "", /^REQ-[0-9a-f]{16}$/);
    const kept = call("/api/internal/errors", {}, { "x-correlation-id": "CLI-abcdef0123456789" });
    assert.equal(kept.headers.get("x-correlation-id"), "CLI-abcdef0123456789");
    assert.equal(kept.headers.get("x-middleware-request-x-correlation-id"), "CLI-abcdef0123456789", "forwarded to the route as a request header");
    const unsafe = call("/api/internal/errors", {}, { "x-correlation-id": "bad id <script>" });
    assert.match(unsafe.headers.get("x-correlation-id") ?? "", /^REQ-/);
    const redirect = call("/patient/dashboard");
    assert.match(redirect.headers.get("x-correlation-id") ?? "", /^REQ-/, "redirects carry it too");
  });

  it("passes public site paths straight through, with no redirect and no private headers", () => {
    for (const path of ["/", "/about", "/book-appointment", "/contact", "/privacy-policy", "/terms", "/psychology/ask-dr-vandana-ai", "/patientx", "/psychologistx", "/api/ai/ask"]) {
      const res = call(path);
      assert.equal(passes(res), true, path);
      assert.equal(res.headers.get("x-robots-tag"), null, path);
      assert.equal(res.headers.get("location"), null, path);
    }
  });
});

describe("edge protection: patient area", () => {
  it("lets the public authentication pages through (noindex)", () => {
    for (const path of ["/patient/login", "/patient/register", "/patient/verify-email", "/patient/verify-phone", "/patient/forgot-password", "/patient/reset-password", "/patient/verify-email/step"]) {
      const res = call(path);
      assert.equal(passes(res), true, path);
      assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow", path);
    }
  });

  it("sends everything else to the patient login without a session cookie", () => {
    for (const path of ["/patient", "/patient/account", "/patient/appointments", "/patient/appointments/abc", "/patient/loginx"]) {
      const res = call(path);
      assert.equal(redirectsTo(res), "/patient/login", path);
      assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow", path);
    }
  });

  it("lets a cookie-bearing request through (the page must still validate the session)", () => {
    assert.equal(passes(call("/patient/account", withPatientSession)), true);
    // A psychologist cookie never opens the patient area, and vice versa.
    assert.equal(redirectsTo(call("/patient/account", withSession)), "/patient/login");
    assert.equal(redirectsTo(call("/psychologist/practice/appointments", withPatientSession)), "/psychologist/practice/login");
  });

  it("ignores the legacy portal cookie", () => {
    assert.equal(redirectsTo(call("/patient/account", { [LEGACY_COOKIE]: "anything" })), "/patient/login");
  });
});

describe("edge protection: psychologist practice area", () => {
  it("lets login and forgot-password through", () => {
    for (const path of ["/psychologist/practice/login", "/psychologist/practice/forgot-password"]) {
      assert.equal(passes(call(path)), true, path);
    }
  });

  it("sends other practice paths to the practice login without a session cookie", () => {
    for (const path of ["/psychologist/practice", "/psychologist/practice/patients", "/psychologist/practice/appointments/x", "/psychologist/practice/mfa", "/psychologist/practice/settings"]) {
      assert.equal(redirectsTo(call(path)), "/psychologist/practice/login", path);
    }
  });

  it("lets a cookie-bearing request through and ignores the legacy cookie", () => {
    assert.equal(passes(call("/psychologist/practice/patients", withSession)), true);
    assert.equal(redirectsTo(call("/psychologist/practice/patients", { [LEGACY_COOKIE]: "anything" })), "/psychologist/practice/login");
  });

  it("does not trust a look-alike path", () => {
    assert.equal(redirectsTo(call("/psychologist/practicex", withSession)), "/psychologist/practice/login");
    assert.equal(redirectsTo(call("/psychologist/practice-evil/login")), "/psychologist/practice/login");
  });
});

describe("edge protection: legacy and disabled areas", () => {
  it("sends legacy question-portal and crisis paths to the practice login, whatever cookie is present", () => {
    for (const path of ["/psychologist", "/psychologist/login", "/psychologist/questions", "/psychologist/questions/Q-1", "/psychologist/crisis", "/psychologist/crisis/new"]) {
      const cookieSets: Record<string, string>[] = [{}, { [LEGACY_COOKIE]: "legacy" }, withSession];
      for (const cookies of cookieSets) {
        assert.equal(redirectsTo(call(path, cookies)), "/psychologist/practice/login", path);
      }
    }
  });

  it("[TC-RBAC-036] internal portals: the login page is public, everything else needs that portal's OWN cookie, and no other cookie is accepted", () => {
    const portals = [
      { prefix: "/super-admin", cookie: SUPER_ADMIN_SESSION_COOKIE },
      { prefix: "/admin", cookie: ADMIN_SESSION_COOKIE },
      { prefix: "/staff", cookie: STAFF_SESSION_COOKIE },
    ];
    const all = Object.fromEntries(portals.map((p) => [p.cookie, "synthetic"]));
    for (const portal of portals) {
      assert.equal(passes(call(`${portal.prefix}/login`)), true, `${portal.prefix}/login is public`);
      for (const path of [portal.prefix, `${portal.prefix}/mfa`, `${portal.prefix}/accounts`, `${portal.prefix}/errors/1`]) {
        assert.equal(redirectsTo(call(path)), `${portal.prefix}/login`, `${path} without a cookie`);
        const others = Object.fromEntries(Object.entries(all).filter(([name]) => name !== portal.cookie));
        assert.equal(redirectsTo(call(path, { ...others, ...withSession, ...withPatientSession })), `${portal.prefix}/login`, `${path} with every other portal's cookie`);
        assert.equal(passes(call(path, { [portal.cookie]: "synthetic" })), true, `${path} with its own cookie reaches the server-side gate`);
        assert.equal(call(path).headers.get("x-robots-tag"), "noindex, nofollow", path);
      }
    }
  });
});

describe("edge protection: no legacy dependency, neutral layout", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

  it("middleware does not import or reference the legacy question portal", () => {
    const src = read("src/middleware.ts").split("\n").filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join("\n");
    assert.ok(!/question-portal|questionPortalConfig|readSessionToken|drvandana_portal_session/.test(src));
  });

  it("the psychologist parent layout is neutral and noindex", () => {
    const src = read("src/app/psychologist/layout.tsx");
    const code = src.split("\n").filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join("\n");
    assert.ok(!/question-portal|getPsychologistSession|PsychologistPortalNav/.test(code));
    assert.match(code, /robots:\s*\{\s*index:\s*false,\s*follow:\s*false\s*\}/);
  });

  it("the appointment enquiry route is not touched (no portal files under book-appointment)", () => {
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((n) => {
        const p = join(d, n);
        return statSync(p).isDirectory() ? walk(p) : [p];
      });
    const files = walk(join(process.cwd(), "src/app/book-appointment"));
    assert.ok(files.length >= 1);
    for (const f of files) {
      assert.ok(!/middleware|patient|psychologist/i.test(readFileSync(f, "utf8").split("\n").filter((l) => /^\s*import/.test(l)).join("\n")), f);
    }
  });
});
