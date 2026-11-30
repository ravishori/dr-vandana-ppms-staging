import Link from "next/link";

import { requirePatientBookingSession } from "@/app/patient/appointments/actions";
import { PatientBookingForm } from "@/components/appointments/PatientBookingForm";
import { IdentityShell } from "@/components/identity/IdentityShell";
import { generateUuid } from "@/lib/identity/crypto";

export const dynamic = "force-dynamic";

export default async function PatientNewAppointmentPage() {
  const { view } = await requirePatientBookingSession();
  if (view.state === "NOT_CONFIGURED") {
    return (
      <IdentityShell kicker="Appointments" title="Online booking is not open yet" wide>
        <p>{view.message}</p>
        <p>
          <Link className="underline" href="/book-appointment">
            Send an enquiry
          </Link>
          {" · "}
          <Link className="underline" href="/patient/appointments">
            My appointments
          </Link>
        </p>
      </IdentityShell>
    );
  }
  return <PatientBookingForm view={view} initialKey={generateUuid()} />;
}
