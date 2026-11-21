import type { Metadata } from "next";
import type { ReactNode } from "react";

/**
 * Neutral parent layout for the psychologist area (PPMS component 4).
 * Lineage B's version rendered the legacy question-portal navigation and read the legacy
 * session; neither is part of this application. This layout adds no navigation and no
 * session logic: practice pages validate their own session on the server.
 */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function PsychologistLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
