import { AppointmentsBody } from "@/components/internal/pages";

export const dynamic = "force-dynamic";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <AppointmentsBody portal="admin" params={await searchParams} />;
}
