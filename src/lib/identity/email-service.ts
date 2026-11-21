import nodemailer from "nodemailer";

import { getSmtpTransportConfig } from "@/config/appointment-email";
import { escapeHtml } from "@/lib/email/html-escape";
import { classifySmtpError, type SmtpErrorClass } from "@/lib/identity/smtp-error";
import { logStructured } from "@/lib/observability/logger";

export type IdentityEmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
};

export type EmailSendResult =
  | { ok: true }
  | {
      ok: false;
      reason: "not_configured" | "provider_error" | "test_only";
      /** Safe label for operators (see smtp-error.ts). Never contains addresses, codes or secrets. */
      errorClass?: SmtpErrorClass;
    };

export type EmailService = {
  send: (message: IdentityEmailMessage) => Promise<EmailSendResult>;
};

export function createMemoryEmailService(): EmailService & {
  messages: IdentityEmailMessage[];
} {
  const messages: IdentityEmailMessage[] = [];
  return {
    messages,
    async send(message) {
      messages.push(message);
      return { ok: true };
    },
  };
}

export function createSmtpEmailService(): EmailService {
  return {
    async send(message) {
      const smtp = getSmtpTransportConfig();
      if (!smtp.ok) {
        logStructured("ERROR", {
          operation: "identityEmailSend",
          errorType: "smtp_not_configured",
        });
        return { ok: false, reason: "not_configured" };
      }
      try {
        const transporter = nodemailer.createTransport({
          host: smtp.config.host,
          port: smtp.config.port,
          secure: smtp.config.port === 465,
          requireTLS: smtp.config.port === 587,
          auth: {
            user: smtp.config.user,
            pass: smtp.config.password,
          },
          connectionTimeout: 15_000,
          greetingTimeout: 10_000,
          socketTimeout: 20_000,
        });
        await transporter.sendMail({
          from: `${smtp.config.fromName} <${smtp.config.fromEmail}>`,
          to: message.to,
          subject: message.subject,
          text: message.text,
          html: message.html,
        });
        return { ok: true };
      } catch (error) {
        const errorClass = classifySmtpError(error);
        logStructured("ERROR", {
          operation: "identityEmailSend",
          errorType: "smtp_provider_error",
          errorClass,
        });
        return { ok: false, reason: "provider_error", errorClass };
      }
    },
  };
}

export function verificationEmailContent(params: {
  appBaseUrl: string;
  token: string;
}): IdentityEmailMessage {
  const verifyUrl = `${params.appBaseUrl.replace(/\/$/, "")}/patient/verify-email?token=${encodeURIComponent(params.token)}`;
  const text = [
    "Please verify your email to continue creating your account.",
    "",
    `Open this link: ${verifyUrl}`,
    "",
    "If you did not request an account, you can ignore this message.",
  ].join("\n");
  const html = `<p>Please verify your email to continue creating your account.</p><p><a href="${escapeHtml(verifyUrl)}" rel="noreferrer" referrerpolicy="no-referrer">Verify email</a></p><p>If you did not request an account, you can ignore this message.</p>`;
  return {
    to: "",
    subject: "Verify your email",
    text,
    html,
  };
}

export function passwordResetEmailContent(params: {
  appBaseUrl: string;
  token: string;
}): IdentityEmailMessage {
  const resetUrl = `${params.appBaseUrl.replace(/\/$/, "")}/patient/reset-password?token=${encodeURIComponent(params.token)}`;
  const text = [
    "A password reset was requested for this email.",
    "",
    `Open this link to choose a new password: ${resetUrl}`,
    "",
    "If you did not request this, you can ignore this message.",
  ].join("\n");
  const html = `<p>A password reset was requested for this email.</p><p><a href="${escapeHtml(resetUrl)}" rel="noreferrer" referrerpolicy="no-referrer">Reset password</a></p><p>If you did not request this, you can ignore this message.</p>`;
  return {
    to: "",
    subject: "Password reset",
    text,
    html,
  };
}

/**
 * Professional email OTP. Never include passwords, session tokens, or clinical detail.
 */
export function emailOtpContent(params: {
  purpose: string;
  code: string;
  expiryMinutes: number;
}): IdentityEmailMessage {
  const purposeLabel =
    params.purpose === "EMAIL_VERIFY"
      ? "email verification"
      : params.purpose === "EMAIL_LOGIN"
        ? "sign-in"
        : params.purpose === "PASSWORD_RESET"
          ? "password reset"
          : "security verification";
  const text = [
    "Dr. Vandana Rajiv Chaudhary",
    "Psychologist",
    "",
    `Your ${purposeLabel} code is: ${params.code}`,
    "",
    `This code expires in ${params.expiryMinutes} minutes.`,
    "",
    "If you did not request this code, you can safely ignore this email.",
    "Never share this code with anyone.",
  ].join("\n");
  const html = [
    `<p><strong>Dr. Vandana Rajiv Chaudhary</strong><br/>Psychologist</p>`,
    `<p>Your ${escapeHtml(purposeLabel)} code is:</p>`,
    `<p style="font-size:24px;letter-spacing:0.2em;font-weight:700">${escapeHtml(params.code)}</p>`,
    `<p>This code expires in ${params.expiryMinutes} minutes.</p>`,
    `<p>If you did not request this code, you can safely ignore this email. Never share this code with anyone.</p>`,
  ].join("");
  return {
    to: "",
    subject: `Verification code — Dr. Vandana Rajiv Chaudhary`,
    text,
    html,
  };
}

/** Confirmation sent after a password reset. Never contains the password or any token. */
export function passwordChangedEmailContent(): IdentityEmailMessage {
  const text = [
    "Dr. Vandana Rajiv Chaudhary",
    "Psychologist",
    "",
    "Your account password was changed. You have been signed out everywhere and must sign in again.",
    "",
    "If you did not make this change, contact the practice immediately.",
  ].join("\n");
  const html = [
    "<p><strong>Dr. Vandana Rajiv Chaudhary</strong><br/>Psychologist</p>",
    "<p>Your account password was changed. You have been signed out everywhere and must sign in again.</p>",
    "<p>If you did not make this change, contact the practice immediately.</p>",
  ].join("");
  return {
    to: "",
    subject: "Your password was changed - Dr. Vandana Rajiv Chaudhary",
    text,
    html,
  };
}
