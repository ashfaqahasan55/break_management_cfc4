import { createClient } from "@/lib/supabase/server";
import { ReportsClient } from "@/components/ReportsClient";

export default async function ReportsPage() {
  const supabase = await createClient();

  const [{ data: events }, { data: hourly }] = await Promise.all([
    supabase
      .from("events")
      .select("id, type, reason, created_at, request_id")
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("hourly_counts")
      .select("id, hour_at, staff_group, counts, confirmed_at")
      .order("hour_at", { ascending: false })
      .limit(50),
  ]);

  return (
    <ReportsClient
      initialEvents={events ?? []}
      initialHourly={hourly ?? []}
    />
  );
}
