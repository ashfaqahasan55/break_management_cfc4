import { createClient } from "@/lib/supabase/server";
import { getDefaultShiftDate } from "@/lib/london-time";
import { BreakPlannerClient } from "@/components/BreakPlannerClient";
import type { Chamber } from "@/lib/types";

export default async function BreakPlannerPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; staff?: string }>;
}) {
  const supabase = await createClient();
  const initialShiftDate = getDefaultShiftDate();
  const sp = await searchParams;
  const initialTab =
    sp.tab === "history" || sp.tab === "rules" || sp.tab === "plan"
      ? sp.tab
      : "plan";
  const initialStaffFilter = typeof sp.staff === "string" ? sp.staff : "";

  const { data: chambers } = await supabase.from("chambers").select("*").order("name");

  return (
    <BreakPlannerClient
      initialChambers={(chambers ?? []) as Chamber[]}
      initialShiftDate={initialShiftDate}
      initialTab={initialTab}
      initialStaffFilter={initialStaffFilter}
    />
  );
}
