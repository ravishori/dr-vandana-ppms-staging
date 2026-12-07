import { SettingsBody } from "@/components/internal/pages";

export const dynamic = "force-dynamic";

export default function Page() {
  return <SettingsBody portal="super-admin" />;
}
