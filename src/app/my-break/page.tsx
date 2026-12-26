import { MyBreakClient } from "@/components/MyBreakClient";

export default async function MyBreakPage({
  searchParams,
}: {
  searchParams: Promise<{ u?: string }>;
}) {
  const params = await searchParams;
  return <MyBreakClient initialUsername={params.u} />;
}
