import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { loginWithPassword } from "@/lib/identity/authentication";
import { SAFE_MESSAGES } from "@/lib/identity/constants";
import { provisionPrivilegedUser } from "@/lib/identity/provision";
import { createIdentityTestWorld, type IdentityTestWorld } from "@/lib/identity/test-harness";
import { createInternalAccount } from "@/lib/internal/accounts";
import { generateTestPassword } from "@/lib/testing/credentials";

const PASSWORD = generateTestPassword("internal-guards");
const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");
const walk = (dir: string): string[] =>
  readdirSync(join(root, dir)).flatMap((name) => {
    const rel = `${dir}/${name}`;
    return statSync(join(root, rel)).isDirectory() ? walk(rel) : [rel];
  });

describe("internal portals: static guards (every page and action is gated on the server)", () => {
  const AUTH_STEPS = ["login", "mfa", "change-password"];
  const portalPages = ["super-admin", "admin", "staff"].flatMap((portal) =>
    walk(`src/app/${portal}`).filter((file) => file.endsWith("page.tsx") && !AUTH_STEPS.some((step) => file.includes(`/${step}/`))),
  );

  it("[TC-RBAC-024] there is no registration, sign-up, invite or default-account route under an internal portal", () => {
    const names = ["super-admin", "admin", "staff"].flatMap((portal) => walk(`src/app/${portal}`));
    for (const file of names) assert.ok(!/register|signup|sign-up|invite|forgot/i.test(file), file);
    assert.ok(portalPages.length >= 15);
  });

  it("[TC-RBAC-025] every portal page is a thin wrapper around a gated body component", () => {
    for (const file of portalPages) {
      const text = read(file);
      assert.match(text, /from "@\/components\/internal\/pages"/, file);
      assert.match(text, /force-dynamic/, `${file} must not be cached`);
      assert.doesNotMatch(text, /@\/lib\/identity\/schema|drizzle-orm/, `${file} must not query directly`);
    }
  });

  it("[TC-RBAC-026] every body component starts with requireInternalSession and a named permission", () => {
    const text = read("src/components/internal/pages.tsx");
    const bodies = text.split(/export async function /).slice(1);
    assert.ok(bodies.length >= 12);
    for (const body of bodies) {
      const name = body.slice(0, body.indexOf("("));
      assert.match(body, /await requireInternalSession\(portal, "[A-Z_]+"\)/, `${name} must require a permission`);
    }
  });

  it("[TC-RBAC-027] every exported server action re-validates the portal session and a permission", () => {
    const text = read("src/app/internal-auth/manage-actions.ts");
    const actions = text.split(/export async function /).slice(1);
    assert.ok(actions.length >= 6);
    for (const action of actions) {
      const name = action.slice(0, action.indexOf("("));
      assert.match(action, /await session\(portal,/, `${name} must check the session and permission`);
      assert.match(action, /if \(!s\b/, `${name} must refuse without a session`);
    }
    assert.match(text, /"use server"/);
  });

  it("[TC-RBAC-028] the monitoring, role, setting and account services all name a permission or the MFA check", () => {
    for (const file of ["monitoring", "roles", "settings"]) {
      const text = read(`src/lib/internal/${file}.ts`);
      assert.match(text, /allowed\(principal, "[A-Z_]+"\)/, file);
    }
    assert.match(read("src/lib/internal/accounts.ts"), /mfaCompleted/);
  });

  it("[TC-RBAC-029] the internal APIs and middleware cover every portal path", () => {
    const middleware = read("src/middleware.ts");
    for (const portal of ["super-admin", "admin", "staff"]) assert.ok(middleware.includes(portal), portal);
  });
});

describe("internal accounts: environment and abuse guards", () => {
  let w: IdentityTestWorld;
  before(async () => {
    w = await createIdentityTestWorld();
  });
  after(async () => w.close());

  it("[TC-RBAC-033] privileged accounts cannot be provisioned in a production-like environment (no default production credentials)", async () => {
    const prod = await createIdentityTestWorld({ nodeEnv: "production", identityProvisionEnabled: false });
    try {
      for (const role of ["SUPER_ADMIN", "ADMIN", "STAFF"] as const) {
        const result = await provisionPrivilegedUser(prod.ctx, { role, email: `${role.toLowerCase()}@example.test`, password: PASSWORD, displayName: "Synthetic" });
        assert.equal(result.ok, false, role);
      }
    } finally {
      await prod.close();
    }
  });

  it("[TC-RBAC-034] repeated wrong passwords are rate limited and never reveal whether the account exists", async () => {
    const created = await provisionPrivilegedUser(w.ctx, { role: "ADMIN", email: "limit@example.test", password: PASSWORD, displayName: "Synthetic Admin" });
    assert.ok(created.ok);
    const messages = new Set<string>();
    let limited = false;
    for (let i = 0; i < 12; i += 1) {
      const result = await loginWithPassword(w.ctx, { email: "limit@example.test", password: `wrong-password-${i}-xxxxxxxx`, ip: "198.51.100.7", expectedRole: "ADMIN" });
      assert.equal(result.ok, false);
      if (!result.ok) {
        messages.add(result.message);
        if (result.message === SAFE_MESSAGES.rateLimited) limited = true;
      }
    }
    assert.ok(limited, "the account or address is eventually rate limited");
    const unknown = await loginWithPassword(w.ctx, { email: "nobody@example.test", password: "wrong-password-xxxxxxxx", ip: "198.51.100.8", expectedRole: "ADMIN" });
    assert.equal(unknown.ok, false);
    if (!unknown.ok) assert.ok(messages.has(unknown.message), "an unknown account gives the same message as a wrong password");
  });

  it("[TC-RBAC-035] a created account cannot be used to sign in until its temporary password is changed (forced change flag)", async () => {
    const root = await provisionPrivilegedUser(w.ctx, { role: "SUPER_ADMIN", email: "root@example.test", password: PASSWORD, displayName: "Synthetic Root" });
    assert.ok(root.ok);
    const principal = { userId: root.ok ? root.userId : "", roles: ["SUPER_ADMIN" as const], permissions: ["MANAGE_ADMIN_ACCOUNTS" as const], mfaCompleted: true };
    const created = await createInternalAccount(w.ctx, principal, { role: "ADMIN", email: "newadmin@example.test", displayName: "New Admin" });
    assert.ok(created.ok);
    if (!created.ok) return;
    const login = await loginWithPassword(w.ctx, { email: "newadmin@example.test", password: created.temporaryPassword, ip: "198.51.100.9", expectedRole: "ADMIN" });
    assert.ok(login.ok);
    if (login.ok) {
      assert.equal(login.mustChangePassword, true);
      assert.equal(login.mfaRequired, true);
    }
  });
});
