import { createClient } from "@/lib/supabase/server";
import { getDefaultShiftDate } from "@/lib/london-time";
import { LiveBoardClient } from "@/components/LiveBoardClient";
import type { Chamber } from "@/lib/types";

export default async function LivePage() {
  const supabase = await createClient();
  const initialShiftDate = getDefaultShiftDate();
  const [{ data: chambers }, { data: bulkScanSetting }] = await Promise.all([
    supabase.from("chambers").select("*").order("name"),
    supabase
      .from("settings")
      .select("value")
      .is("chamber_id", null)
      .eq("key", "bulk_paste_scan_enabled")
      .maybeSingle(),
  ]);

  const initialBulkPasteScanEnabled =
    bulkScanSetting && bulkScanSetting.value !== undefined
      ? Boolean(bulkScanSetting.value)
      : true;

  return (
    <LiveBoardClient
      initialChambers={(chambers ?? []) as Chamber[]}
      initialShiftDate={initialShiftDate}
      initialBulkPasteScanEnabled={initialBulkPasteScanEnabled}
    />
  );
}
