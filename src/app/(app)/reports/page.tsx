import { createClient } from "@/lib/supabase/server";
import { getDefaultShiftDate } from "@/lib/london-time";
import { ReportsClient } from "@/components/ReportsClient";
import type { HourlyRow } from "@/components/ReportsClient";
import type { Chamber } from "@/lib/types";

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export default async function ReportsPage() {
  const supabase = await createClient();
  const currentShiftDate = getDefaultShiftDate();

  const [{ data: rawHourly }, { data: chambers }, { data: managers }] = await Promise.all([
    supabase
      .from("hourly_counts")
      .select(
        "id, shift_id, chamber_id, hour_at, staff_group, counts, confirmed_counts, confirmed_by, confirmed_at"
      )
      .order("hour_at", { ascending: false })
      .limit(200),
    supabase.from("chambers").select("id, name, created_at").order("name", { ascending: true }),
    supabase.from("managers").select("id, display_name"),
  ]);

  const chamberNameById: Record<string, string> = {};
  for (const c of (chambers ?? []) as Chamber[]) {
    chamberNameById[c.id] = c.name;
  }

  const managerNameById: Record<string, string> = {};
  for (const m of (managers ?? []) as { id: string; display_name: string }[]) {
    managerNameById[m.id] = m.display_name;
  }

  // Resolve shift dates for hourly counts
  const shiftIds = Array.from(
    new Set(
      (rawHourly ?? [])
        .map((h) => h.shift_id as string | null)
        .filter((id): id is string => Boolean(id))
    )
  );
  const shiftDateById = new Map<string, string>();
  for (const chunk of chunkArray(shiftIds, 100)) {
    const { data: shiftRows } = await supabase
      .from("shifts")
      .select("id, shift_date")
      .in("id", chunk);
    for (const s of (shiftRows ?? []) as { id: string; shift_date: string }[]) {
      shiftDateById.set(s.id, s.shift_date);
    }
  }

  const initialHourly: HourlyRow[] = (rawHourly ?? []).map((h) => {
    const counts = (h.counts ?? {}) as {
      picking?: number;
      on_break?: number;
      toilet?: number;
      total_present?: number;
    };
    return {
      id: h.id as string,
      shift_date: shiftDateById.get(h.shift_id as string) ?? null,
      chamber_id: h.chamber_id as string,
      chamber_name: chamberNameById[h.chamber_id as string] ?? "Chamber",
      hour_at: h.hour_at as string,
      staff_group: h.staff_group as string,
      counts: {
        picking: Number(counts.picking ?? 0),
        on_break: Number(counts.on_break ?? 0),
        toilet: Number(counts.toilet ?? 0),
        total_present: Number(counts.total_present ?? 0),
      },
      confirmed_at: (h.confirmed_at as string | null) ?? null,
      confirmed_by_name: h.confirmed_by
        ? managerNameById[h.confirmed_by as string] ?? "Manager"
        : null,
    };
  });

  return (
    <ReportsClient
      chambers={(chambers ?? []) as Chamber[]}
      currentShiftDate={currentShiftDate}
      initialHourly={initialHourly}
    />
  );
}
