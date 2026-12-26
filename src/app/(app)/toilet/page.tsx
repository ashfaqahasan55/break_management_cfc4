import { createClient } from "@/lib/supabase/server";
import { getDefaultShiftDate } from "@/lib/london-time";
import { ToiletClient } from "@/components/ToiletClient";
import type { Chamber } from "@/lib/types";

export default async function ToiletPage() {
  const supabase = await createClient();
  const initialShiftDate = getDefaultShiftDate();
  const { data: chambers } = await supabase.from("chambers").select("*").order("name");

  return (
    <ToiletClient
      initialChambers={(chambers ?? []) as Chamber[]}
      initialShiftDate={initialShiftDate}
    />
  );
}
