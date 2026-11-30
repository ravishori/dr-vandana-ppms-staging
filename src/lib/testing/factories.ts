import { randomUUID } from "node:crypto";

import { seedTestPracticeConfiguration } from "@/lib/appointments/seed";
import {
  activateTestPatient,
  createBookingTestWorld,
  type BookingTestWorld,
  type TestPatientActor,
} from "@/lib/appointments/test-support";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import type { IdentityContext } from "@/lib/identity/context";
import { loadPrincipal } from "@/lib/identity/principal";
import { provisionPrivilegedUser } from "@/lib/identity/provision";
import { createSession, readSession } from "@/lib/identity/sessions";
import type { IdentityTestWorld } from "@/lib/identity/test-harness";
import { generateTestPassword } from "@/lib/testing/credentials";
import {
  ANONYMOUS_SUBMITTER,
  PATIENT_PERSONAS,
  PORTAL_PERSONAS,
  PSYCHOLOGIST_PERSONAS,
  type PatientPersona,
  type PrivilegedPersona,
} from "@/lib/testing/personas";

export type PrivilegedActor = {
  userId: string;
  principal: AuthorizationPrincipal;
  email: string;
  password: string;
  /** Present only for personas that own a practice configuration. */
  appointmentTypePublicId?: string;
};

/** Principal with a completed-MFA session, built through the real session and principal loaders. */
export async function principalFor(
  ctx: IdentityContext,
  userId: string,
  roles: AuthorizationPrincipal["roles"],
): Promise<AuthorizationPrincipal> {
  const created = await createSession(ctx, { userId, roles, ip: "203.0.113.10", mfaCompleted: true });
  const session = await readSession(ctx, created.token);
  if (!session) throw new Error("test_session_missing");
  return loadPrincipal(ctx, session);
}

async function createPrivileged(
  ctx: IdentityContext,
  persona: PrivilegedPersona,
  options: { withPractice: boolean },
): Promise<PrivilegedActor> {
  const password = generateTestPassword(`account:${persona.email.toLowerCase()}`);
  const created = await provisionPrivilegedUser(ctx, {
    role: persona.role,
    email: persona.email,
    password,
    displayName: persona.displayName,
  });
  if (!created.ok) throw new Error(`persona_provision_failed:${persona.key}`);
  let appointmentTypePublicId: string | undefined;
  if (options.withPractice) {
    const seeded = await seedTestPracticeConfiguration(ctx.db, created.userId, ctx.now());
    appointmentTypePublicId = seeded.appointmentTypePublicId;
  }
  const principal = await principalFor(ctx, created.userId, [persona.role]);
  return { userId: created.userId, principal, email: persona.email, password, appointmentTypePublicId };
}

/** A psychologist with their own practice configuration (own appointment type, hours and rules). */
export function createPsychologistPersona(
  world: Pick<IdentityTestWorld, "ctx">,
  persona: PrivilegedPersona = PSYCHOLOGIST_PERSONAS.second,
): Promise<PrivilegedActor> {
  return createPrivileged(world.ctx, persona, { withPractice: true });
}

/** `staff` or `administrator`: provisioned with the real role grants and no practice configuration. */
export function createPortalPersona(
  world: Pick<IdentityTestWorld, "ctx">,
  kind: keyof typeof PORTAL_PERSONAS,
): Promise<PrivilegedActor> {
  return createPrivileged(world.ctx, PORTAL_PERSONAS[kind], { withPractice: false });
}

export function createPatientPersona(
  world: IdentityTestWorld,
  persona: PatientPersona = PATIENT_PERSONAS.standard,
): Promise<TestPatientActor> {
  return activateTestPatient(world, persona.email, persona.mobile, { displayName: persona.displayName });
}

export type QaWorld = BookingTestWorld & {
  staff: PrivilegedActor;
  administrator: PrivilegedActor;
};

/** The booking world (primary psychologist, patients A and B) plus the `staff` and `administrator` personas. */
export async function createQaWorld(): Promise<QaWorld> {
  const world = await createBookingTestWorld();
  const staff = await createPortalPersona(world, "staff");
  const administrator = await createPortalPersona(world, "administrator");
  return { ...world, staff, administrator };
}

export type AnonymousSubmitter = {
  readonly principal: null;
  /** A fresh documentation-range client address per call index. */
  ip(index?: number): string;
  /** A fresh, unguessable idempotency key. */
  idempotencyKey(): string;
  /** Honeypot field value of a human submitter: always empty. */
  readonly honeypot: "";
};

/** The anonymous public submitter: no account, no principal, no session. */
export function anonymousSubmitter(): AnonymousSubmitter {
  return {
    principal: ANONYMOUS_SUBMITTER.principal,
    ip: (index = 0) => ANONYMOUS_SUBMITTER.ips[index % ANONYMOUS_SUBMITTER.ips.length],
    idempotencyKey: () => `idem-${randomUUID()}`,
    honeypot: "",
  };
}
