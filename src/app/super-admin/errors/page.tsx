import { ErrorsListBody } from "@/components/internal/pages";

export const dynamic = "force-dynamic";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <ErrorsListBody portal="super-admin" params={await searchParams} />;
}
