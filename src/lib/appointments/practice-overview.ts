import { and, count, desc, eq, gte, lt, max, sql } from "drizzle-orm";

import { PRACTICE_TIMEZONE } from "@/lib/appointments/constants";
import type { LifecycleFailure } from "@/lib/appointments/lifecycle";
import { authorizePracticePsychologist } from "@/lib/appointments/lifecycle";
import { appointments } from "@/lib/appointments/schema";
import {
  formatLocalDate,
  parseLocalDate,
  startOfLocalDay,
  startOfNextLocalDay,
} from "@/lib/appointments/timezone";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import type { IdentityContext } from "@/lib/identity/context";
import { patientProfiles, users } from "@/lib/identity/schema";

export type PracticeOverview = {
  today: number;
  pending: number;
  upcoming: number;
  patients: number;
};

export type PracticePatientRow = {
  publicId: string;
  displayName: string;
  appointmentCount: number;
  lastAppointmentAt: string | null;
};

const ACTIVE = sql`('PENDING', 'CONFIRMED', 'RESCHEDULE_REQUESTED')`;

/**
 * Operational counts for the signed-in psychologist only (every query is scoped to that user).
 * No clinical data exists or is read here.
 */
export async function getPracticeOverview(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
): Promise<({ ok: true } & PracticeOverview) | LifecycleFailure> {
  const authorized = await authorizePracticePsychologist(ctx, principal);
  if (!authorized.ok) {
    return authorized;
  }
  const mine = eq(appointments.psychologistUserId, authorized.principal.userId);
  const now = ctx.now();
  const today = parseLocalDate(formatLocalDate(now, PRACTICE_TIMEZONE));
  const [todayRow] = today
    ? await ctx.db
        .select({ value: count() })
        .from(appointments)
        .where(
          and(
            mine,
            gte(appointments.startsAt, startOfLocalDay(today, PRACTICE_TIMEZONE)),
            lt(appointments.startsAt, startOfNextLocalDay(today, PRACTICE_TIMEZONE)),
            sql`${appointments.status} in ${ACTIVE}`,
          ),
        )
    : [{ value: 0 }];
  const [pendingRow] = await ctx.db
    .select({ value: count() })
    .from(appointments)
    .where(and(mine, eq(appointments.status, "PENDING")));
  const [upcomingRow] = await ctx.db
    .select({ value: count() })
    .from(appointments)
    .where(and(mine, gte(appointments.startsAt, now), sql`${appointments.status} in ${ACTIVE}`));
  const [patientRow] = await ctx.db
    .select({ value: sql<number>`count(distinct ${appointments.patientUserId})` })
    .from(appointments)
    .where(mine);
  return {
    ok: true,
    today: Number(todayRow?.value ?? 0),
    pending: Number(pendingRow?.value ?? 0),
    upcoming: Number(upcomingRow?.value ?? 0),
    patients: Number(patientRow?.value ?? 0),
  };
}

/** Patients who have at least one appointment with THIS psychologist. Names only: no email or phone. */
export async function listPracticePatients(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
): Promise<{ ok: true; items: PracticePatientRow[] } | LifecycleFailure> {
  const authorized = await authorizePracticePsychologist(ctx, principal);
  if (!authorized.ok) {
    return authorized;
  }
  const rows = await ctx.db
    .select({
      publicId: users.publicId,
      displayName: patientProfiles.displayName,
      appointmentCount: count(),
      lastAppointmentAt: max(appointments.startsAt),
    })
    .from(appointments)
    .innerJoin(users, eq(appointments.patientUserId, users.id))
    .innerJoin(patientProfiles, eq(patientProfiles.userId, users.id))
    .where(eq(appointments.psychologistUserId, authorized.principal.userId))
    .groupBy(users.publicId, patientProfiles.displayName)
    .orderBy(desc(max(appointments.startsAt)))
    .limit(200);
  return {
    ok: true,
    items: rows.map((row) => ({
      publicId: row.publicId,
      displayName: row.displayName,
      appointmentCount: Number(row.appointmentCount),
      lastAppointmentAt: row.lastAppointmentAt ? row.lastAppointmentAt.toISOString() : null,
    })),
  };
}
