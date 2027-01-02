import { createClient } from "@/lib/supabase/server";
import { getDefaultShiftDate } from "@/lib/london-time";
import { StationsFloorClient } from "@/components/StationsFloorClient";
import type { Chamber } from "@/lib/types";

export default async function StationsPage() {
  const supabase = await createClient();
  const initialShiftDate = getDefaultShiftDate();
  const [{ data: chambers }, { data: canEditLayout }] = await Promise.all([
    supabase.from("chambers").select("*").order("name"),
    supabase.rpc("has_any_chamber_permission", { p_permission: "manage_settings" }),
  ]);

  return (
    <StationsFloorClient
      initialChambers={(chambers ?? []) as Chamber[]}
      initialShiftDate={initialShiftDate}
      canEditLayout={Boolean(canEditLayout)}
    />
  );
}
