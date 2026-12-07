import { AccountsBody } from "@/components/internal/pages";

export const dynamic = "force-dynamic";

export default function Page() {
  return <AccountsBody portal="super-admin" />;
}
