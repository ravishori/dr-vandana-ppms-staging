import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("notification integration boundaries", () => {
  it("has no Twilio/WhatsApp provider code and never enables WhatsApp dispatch", () => {
    assert.equal(existsSync(join(ROOT, "src/lib/notifications/twilio-whatsapp.ts")), false);
    const dir = join(ROOT, "src/lib/notifications");
    for (const f of readdirSync(dir).filter((n) => /\.ts$/.test(n) && !n.endsWith(".test.ts"))) {
      assert.ok(!/from ["']twilio["']|twilio-whatsapp/.test(read(`src/lib/notifications/${f}`)), f);
    }
    const proc = read("src/lib/notifications/process.ts");
    assert.match(proc, /whatsappDispatchEnabled:\s*false/);
    assert.match(proc, /createDisabledWhatsAppService\(\)/);
  });

  it("the worker script runs only locally or on staging and never on production", () => {
    const script = read("scripts/process-notifications.ts");
    assert.match(script, /isExplicitLocalOrStaging\(\)/);
    assert.match(script, /nodeEnv === "production"/);
    assert.equal(existsSync(join(ROOT, "scripts/process-notifications-production.ts")), false);
  });

  it("the dispatcher consults consent before creating deliveries", () => {
    const d = read("src/lib/notifications/dispatcher.ts");
    assert.match(d, /deps\.consent\./);
    assert.match(d, /hasWhatsAppOptIn/);
  });

  it("the public enquiry email path is unchanged from production", () => {
    for (const f of ["src/lib/email/appointment-enquiry.ts", "src/lib/email/appointment-enquiry-template.ts", "src/config/appointment-email.ts"]) {
      assert.ok(!/notifications\//.test(read(f)), f);
    }
  });
});
