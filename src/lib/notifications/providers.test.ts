import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import {
  resolveEmailProviderMode,
  resolveWhatsAppProviderMode,
} from "@/lib/notifications/config";
import { createForbiddenEmailSender } from "@/lib/notifications/email-adapter";
import {
  createForbiddenWhatsAppService,
  createTestWhatsAppService,
} from "@/lib/notifications/whatsapp";

describe("notification provider fail-closed", () => {
  const previous = {
    WHATSAPP_PROVIDER: process.env.WHATSAPP_PROVIDER,
    TWILIO_WHATSAPP_ENABLED: process.env.TWILIO_WHATSAPP_ENABLED,
    TWILIO_WHATSAPP_SANDBOX: process.env.TWILIO_WHATSAPP_SANDBOX,
    EMAIL_PROVIDER: process.env.EMAIL_PROVIDER,
  };

  afterEach(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it("refuses test and mock WhatsApp providers in production", () => {
    assert.equal(
      resolveWhatsAppProviderMode("production", {
        provider: "test",
        enabled: true,
      }),
      "unconfigured",
    );
    assert.equal(
      resolveWhatsAppProviderMode("production", {
        provider: "mock",
        enabled: true,
      }),
      "unconfigured",
    );
    assert.equal(
      resolveWhatsAppProviderMode("production", {
        provider: "sandbox",
        enabled: true,
        sandbox: true,
      }),
      "unconfigured",
    );
    const testProvider = createTestWhatsAppService();
    assert.equal(testProvider.testOnly, true);
  });

  it("keeps Twilio WhatsApp disabled unless explicitly enabled", () => {
    assert.equal(
      resolveWhatsAppProviderMode("production", {
        provider: "twilio",
        enabled: false,
      }),
      "disabled",
    );
  });

  it("refuses EMAIL_PROVIDER=test in production", () => {
    assert.equal(resolveEmailProviderMode("production", "test"), "forbidden");
    assert.equal(resolveEmailProviderMode("production", "mock"), "forbidden");
    assert.equal(resolveEmailProviderMode("production", "smtp"), "smtp");
  });

  it("does not treat sandbox as a production sender", async () => {
    const forbidden = createForbiddenWhatsAppService("WHATSAPP_SANDBOX_FORBIDDEN");
    const result = await forbidden.sendTemplateMessage({
      toE164: "+919876543210",
      templateKey: "appointment_confirmed",
      variables: { patientName: "Asha" },
      idempotencyKey: "delivery-1",
    });
    assert.equal(result.ok, false);
    if (result.ok) {
      return;
    }
    assert.equal(result.code, "WHATSAPP_SANDBOX_FORBIDDEN");
  });

  it("keeps a forbidden email sender fail-closed", async () => {
    const sender = createForbiddenEmailSender();
    const result = await sender.send({
      to: "patient@example.test",
      subject: "Appointment update from Dr. Vandana",
      text: "Hello",
      html: "<p>Hello</p>",
      idempotencyKey: "email-1",
    });
    assert.equal(result.ok, false);
    if (result.ok) {
      return;
    }
    assert.equal(result.code, "EMAIL_PROVIDER_FORBIDDEN");
  });
});
