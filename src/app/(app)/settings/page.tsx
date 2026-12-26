import { createClient } from "@/lib/supabase/server";
import { SettingsClient } from "@/components/SettingsClient";

export default async function SettingsPage() {
  const supabase = await createClient();
  const { data: settingsRows } = await supabase
    .from("settings")
    .select("*")
    .is("chamber_id", null)
    .order("key");

  return <SettingsClient initialSettings={settingsRows ?? []} />;
}
