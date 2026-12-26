import { createClient } from "@/lib/supabase/server";
import { getDefaultShiftDate } from "@/lib/london-time";
import { BreakPlannerClient } from "@/components/BreakPlannerClient";
import type { Chamber } from "@/lib/types";

export default async function BreakPlannerPage() {
  const supabase = await createClient();
  const initialShiftDate = getDefaultShiftDate();

  const { data: chambers } = await supabase.from("chambers").select("*").order("name");

  return (
    <BreakPlannerClient
      initialChambers={(chambers ?? []) as Chamber[]}
      initialShiftDate={initialShiftDate}
    />
  );
}
