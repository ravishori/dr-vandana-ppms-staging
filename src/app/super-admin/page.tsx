import { DashboardBody } from "@/components/internal/pages";

export const dynamic = "force-dynamic";

export default function Page() {
  return <DashboardBody portal="super-admin" />;
}
