import { createClient } from "@/lib/supabase/server";
import { getDefaultShiftDate } from "@/lib/london-time";
import { LiveBoardClient } from "@/components/LiveBoardClient";
import type { Chamber } from "@/lib/types";

export default async function LivePage() {
  const supabase = await createClient();
  const initialShiftDate = getDefaultShiftDate();
  const { data: chambers } = await supabase.from("chambers").select("*").order("name");

  return (
    <LiveBoardClient
      initialChambers={(chambers ?? []) as Chamber[]}
      initialShiftDate={initialShiftDate}
    />
  );
}
