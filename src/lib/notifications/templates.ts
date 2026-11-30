import { escapeHtml } from "@/lib/email/html-escape";
import {
  EMAIL_SUBJECT,
  PRACTICE_NOTIFICATION_NAME,
  type WhatsAppTemplateKey,
} from "@/lib/notifications/constants";

export type NotificationTemplateVariables = {
  patientName: string;
  appointmentTypeName: string;
  appointmentDate: string;
  appointmentTime: string;
  timezone: string;
  appointmentPublicId: string;
  practiceName: string;
  proposedDate?: string;
  proposedTime?: string;
  /** Practice contact details shown in patient emails (public, non-sensitive). */
  practicePhone?: string;
  practiceEmail?: string;
  practiceAddress?: string;
};

export type RenderedEmail = {
  subject: string;
  text: string;
  html: string;
};

const WHATSAPP_REQUIRED: Record<WhatsAppTemplateKey, (keyof NotificationTemplateVariables)[]> = {
  appointment_requested: [
    "patientName",
    "appointmentTypeName",
    "appointmentDate",
    "appointmentTime",
    "timezone",
    "practiceName",
  ],
  appointment_requested_psychologist: [
    "patientName",
    "appointmentTypeName",
    "appointmentDate",
    "appointmentTime",
    "timezone",
    "appointmentPublicId",
  ],
  appointment_confirmed: [
    "patientName",
    "appointmentTypeName",
    "appointmentDate",
    "appointmentTime",
    "timezone",
    "appointmentPublicId",
  ],
  appointment_rejected: ["patientName", "practiceName"],
  appointment_cancelled: [
    "patientName",
    "appointmentDate",
    "appointmentTime",
    "timezone",
    "practiceName",
  ],
  appointment_cancelled_psychologist: [
    "appointmentPublicId",
    "appointmentDate",
    "appointmentTime",
    "timezone",
  ],
  appointment_reschedule_requested: ["patientName", "practiceName"],
  appointment_reschedule_requested_psychologist: [
    "patientName",
    "appointmentPublicId",
    "proposedDate",
    "proposedTime",
    "timezone",
  ],
  appointment_rescheduled: [
    "patientName",
    "appointmentTypeName",
    "appointmentDate",
    "appointmentTime",
    "timezone",
  ],
  appointment_completed: ["patientName", "practiceName"],
  appointment_no_show: ["patientName", "practiceName"],
  appointment_reminder: [
    "patientName",
    "appointmentTypeName",
    "appointmentDate",
    "appointmentTime",
    "timezone",
    "practiceName",
  ],
};

export const WHATSAPP_CONTENT_VARIABLE_ORDER: Record<
  WhatsAppTemplateKey,
  (keyof NotificationTemplateVariables)[]
> = { ...WHATSAPP_REQUIRED };

export function tzLabel(timezone: string): string {
  return timezone === "Asia/Kolkata" ? "IST, Indian Standard Time" : timezone;
}

function detailLines(vars: NotificationTemplateVariables): string[] {
  return [
    `Type: ${vars.appointmentTypeName}`,
    `Date: ${vars.appointmentDate}`,
    `Time: ${vars.appointmentTime} (${tzLabel(vars.timezone)})`,
    vars.appointmentPublicId ? `Reference: ${vars.appointmentPublicId}` : "",
  ].filter(Boolean);
}

/** Warm greeting, the body, and the practice contact details. Contains appointment information only. */
function patientMail(vars: NotificationTemplateVariables, body: string[]): string {
  const contact = [
    vars.practicePhone ? `Phone / WhatsApp: ${vars.practicePhone}` : "",
    vars.practiceEmail ? `Email: ${vars.practiceEmail}` : "",
    vars.practiceAddress ? `Address: ${vars.practiceAddress}` : "",
  ].filter(Boolean);
  return [
    `Dear ${vars.patientName},`,
    "",
    ...body,
    "",
    "With care,",
    vars.practiceName,
    ...(contact.length > 0 ? ["", ...contact] : []),
    "",
    "Please do not include personal or health details when replying to this message.",
  ].join("\n");
}

/** One generic subject for every message: it appears in notification previews, so it never states what happened to the appointment. */
const EMAIL_BODIES: Record<WhatsAppTemplateKey, (vars: NotificationTemplateVariables) => string> = {
  appointment_requested: (vars) =>
    patientMail(vars, [
      "Thank you for reaching out; we are glad you took this step. Your appointment request has been recorded.",
      "",
      "This is not yet a confirmation. Dr. Vandana will review the request and you will receive a separate email once your appointment is confirmed.",
      "",
      ...detailLines(vars),
      "",
      "You do not need to do anything else right now.",
    ]),
  appointment_requested_psychologist: (vars) =>
    [
      "New appointment request received.",
      "",
      `Patient: ${vars.patientName}`,
      `Type: ${vars.appointmentTypeName}`,
      `When: ${vars.appointmentDate} ${vars.appointmentTime} (${vars.timezone})`,
      `Reference: ${vars.appointmentPublicId}`,
    ].join("\n"),
  appointment_confirmed: (vars) =>
    patientMail(vars, [
      "Your appointment has been confirmed. We look forward to seeing you.",
      "",
      ...detailLines(vars),
      "",
      "Before you come:",
      "- Please arrive a few minutes early so you can settle in.",
      "- If you need to change or cancel, please let us know as early as you can using the contact details below.",
    ]),
  appointment_rejected: (vars) =>
    patientMail(vars, [
      "Thank you for your appointment request. It could not be accepted for the time you asked for.",
      "",
      "This says nothing about you or your need for support. You are very welcome to request another time, or to contact the practice and we will help you find one that works.",
    ]),
  appointment_cancelled: (vars) =>
    patientMail(vars, [
      "Your appointment has been cancelled.",
      "",
      `The appointment was for ${vars.appointmentDate} at ${vars.appointmentTime} (${tzLabel(vars.timezone)}).`,
      "",
      "If you would like to book another time, you are always welcome to request one or to contact the practice.",
    ]),
  appointment_cancelled_psychologist: (vars) =>
    [
      "An appointment has been cancelled.",
      "",
      `Reference: ${vars.appointmentPublicId}`,
      `When: ${vars.appointmentDate} ${vars.appointmentTime} (${vars.timezone})`,
    ].join("\n"),
  appointment_reschedule_requested: (vars) =>
    patientMail(vars, [
      "We have received your request to change your appointment time.",
      "",
      "Your current appointment stays as it is until Dr. Vandana responds. You will receive an email once a decision has been made.",
    ]),
  appointment_reschedule_requested_psychologist: (vars) =>
    [
      "An appointment reschedule request requires your attention.",
      "",
      `Patient: ${vars.patientName}`,
      `Reference: ${vars.appointmentPublicId}`,
      vars.proposedDate && vars.proposedTime
        ? `Proposed: ${vars.proposedDate} ${vars.proposedTime} (${vars.timezone})`
        : "",
    ]
      .filter(Boolean)
      .join("\n"),
  appointment_rescheduled: (vars) =>
    patientMail(vars, [
      "Your appointment time has been changed. We are sorry for any inconvenience this may cause.",
      "",
      "Your new appointment:",
      ...detailLines(vars),
      "",
      "If this new time does not suit you, please contact the practice and we will find another one together.",
    ]),
  appointment_completed: (vars) =>
    patientMail(vars, [
      "Thank you for attending your appointment. It has been recorded as completed.",
    ]),
  appointment_no_show: (vars) =>
    patientMail(vars, [
      "We missed you at your appointment. Please do not worry; these things happen.",
      "",
      "If you would like to book another time, you are welcome to contact the practice or request a new appointment.",
    ]),
  appointment_reminder: (vars) =>
    patientMail(vars, [
      "This is a gentle reminder of your upcoming appointment.",
      "",
      ...detailLines(vars),
      "",
      "If you can no longer attend, please let us know as early as you can using the contact details below so that the time can be offered to someone else.",
    ]),
};

export type TemplateRenderResult =
  | { ok: true; email: RenderedEmail; whatsappVariables: Record<string, string> }
  | { ok: false; code: "MISSING_TEMPLATE" | "MISSING_VARIABLE" };

export function missingTemplateVariables(
  templateKey: WhatsAppTemplateKey,
  vars: Partial<NotificationTemplateVariables>,
): string[] {
  const required = WHATSAPP_REQUIRED[templateKey];
  if (!required) {
    return ["template"];
  }
  return required.filter((key) => {
    const value = vars[key];
    return typeof value !== "string" || value.trim().length === 0;
  });
}

export function renderNotificationTemplate(
  templateKey: WhatsAppTemplateKey,
  vars: NotificationTemplateVariables,
): TemplateRenderResult {
  const bodyFn = EMAIL_BODIES[templateKey];
  if (!bodyFn) {
    return { ok: false, code: "MISSING_TEMPLATE" };
  }
  const missing = missingTemplateVariables(templateKey, vars);
  if (missing.length > 0) {
    return { ok: false, code: "MISSING_VARIABLE" };
  }
  const text = bodyFn(vars);
  const html = text
    .split("\n")
    .map((line) => (line.length === 0 ? "<br />" : `<p>${escapeHtml(line)}</p>`))
    .join("");
  const whatsappVariables: Record<string, string> = {};
  for (const key of WHATSAPP_CONTENT_VARIABLE_ORDER[templateKey]) {
    const value = vars[key];
    if (typeof value === "string") {
      whatsappVariables[key] = value;
    }
  }
  return {
    ok: true,
    email: { subject: EMAIL_SUBJECT, text, html },
    whatsappVariables,
  };
}

export function formatPracticeDate(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone,
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(instant);
}

export function formatPracticeTime(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(instant);
}

export function defaultPracticeName(): string {
  return PRACTICE_NOTIFICATION_NAME;
}

export function numberedContentVariables(
  templateKey: WhatsAppTemplateKey,
  vars: Record<string, string>,
): Record<string, string> {
  const order = WHATSAPP_CONTENT_VARIABLE_ORDER[templateKey] ?? [];
  const numbered: Record<string, string> = {};
  order.forEach((key, index) => {
    numbered[String(index + 1)] = vars[key] ?? "";
  });
  return numbered;
}
