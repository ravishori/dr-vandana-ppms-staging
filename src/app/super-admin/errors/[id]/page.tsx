import { ErrorDetailBody } from "@/components/internal/pages";

export const dynamic = "force-dynamic";

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return <ErrorDetailBody portal="super-admin" id={(await params).id} />;
}
