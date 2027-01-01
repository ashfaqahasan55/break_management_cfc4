import type { SupabaseClient } from "@supabase/supabase-js";
import { getIsoDateWeekday } from "./sort-utils";
import type { Chamber } from "./types";

export interface HistoryBreakItem {
  breakNo: number;
  startsAt: string | null;
  minutes: number;
  startedAt: string | null;
  returnedAt: string | null;
}

export interface BreakHistoryRecord {
  id: string;
  shiftDate: string;
  dayIndex: number;
  dayShort: string;
  dayLong: string;
  employeeId: string;
  username: string;
  displayName: string | null;
  chamberId: string;
  chamberName: string;
  station: string | null;
  newStation: string | null;
  shiftType: string;
  firstBreak: HistoryBreakItem | null;
  secondBreak: HistoryBreakItem | null;
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "object" && err !== null && "message" in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim()) return msg;
  }
  return "Could not load break history.";
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Fetches break history using flat, indexed Supabase queries (avoiding fragile
 * nested PostgREST embeds). Supports filtering by date range, optional single
 * employeeId (very fast for the inline planner modal), and optional chamberId.
 */
export async function fetchBreakHistory(
  supabase: SupabaseClient,
  options: {
    fromDate: string;
    toDate: string;
    chambers: Chamber[];
    employeeId?: string;
    chamberId?: string | null;
  }
): Promise<{ records: BreakHistoryRecord[]; error: string | null }> {
  try {
    const { fromDate, toDate, chambers, employeeId, chamberId } = options;

    // 1. Shifts in date range
    const { data: shiftRows, error: shiftErr } = await supabase
      .from("shifts")
      .select("id, shift_date")
      .gte("shift_date", fromDate)
      .lte("shift_date", toDate)
      .order("shift_date", { ascending: false });

    if (shiftErr) return { records: [], error: extractErrorMessage(shiftErr) };
    if (!shiftRows || shiftRows.length === 0) return { records: [], error: null };

    const shiftDateById = new Map<string, string>();
    const shiftIds: string[] = [];
    for (const s of shiftRows as { id: string; shift_date: string }[]) {
      shiftDateById.set(s.id, s.shift_date);
      shiftIds.push(s.id);
    }

    // 2. Shift members for those shifts (all chunks in parallel)
    type RawMember = {
      id: string;
      shift_id: string;
      employee_id: string;
      chamber_id: string;
      station: string | null;
      new_station: string | null;
      shift_type: string;
    };

    const memberResults = await Promise.all(
      chunkArray(shiftIds, 40).map(async (shiftChunk) => {
        let query = supabase
          .from("shift_members")
          .select("id, shift_id, employee_id, chamber_id, station, new_station, shift_type")
          .in("shift_id", shiftChunk);

        if (employeeId) {
          query = query.eq("employee_id", employeeId);
        }
        if (chamberId) {
          query = query.eq("chamber_id", chamberId);
        }

        return query;
      })
    );

    const rawMembers: RawMember[] = [];
    for (const { data: mRows, error: mErr } of memberResults) {
      if (mErr) return { records: [], error: extractErrorMessage(mErr) };
      if (mRows) rawMembers.push(...(mRows as RawMember[]));
    }

    if (rawMembers.length === 0) return { records: [], error: null };

    // 3. Fetch employees and assignments in parallel (all chunks in parallel)
    type RawAssignment = {
      shift_member_id: string;
      break_no: number;
      slot_id: string;
      minutes: number;
      started_at: string | null;
      returned_at: string | null;
    };

    const employeeIds = Array.from(new Set(rawMembers.map((m) => m.employee_id)));
    const memberIds = rawMembers.map((m) => m.id);

    const [empResults, assignmentResults] = await Promise.all([
      Promise.all(
        chunkArray(employeeIds, 100).map((empChunk) =>
          supabase
            .from("employees")
            .select("id, username, display_name")
            .in("id", empChunk)
        )
      ),
      Promise.all(
        chunkArray(memberIds, 100).map((mChunk) =>
          supabase
            .from("assignments")
            .select("shift_member_id, break_no, slot_id, minutes, started_at, returned_at")
            .in("shift_member_id", mChunk)
        )
      ),
    ]);

    const empById = new Map<string, { username: string; display_name: string | null }>();
    for (const { data: eRows, error: eErr } of empResults) {
      if (eErr) return { records: [], error: extractErrorMessage(eErr) };
      for (const e of (eRows ?? []) as { id: string; username: string; display_name: string | null }[]) {
        empById.set(e.id, { username: e.username, display_name: e.display_name });
      }
    }

    const rawAssignments: RawAssignment[] = [];
    for (const { data: aRows, error: aErr } of assignmentResults) {
      if (aErr) return { records: [], error: extractErrorMessage(aErr) };
      if (aRows) rawAssignments.push(...(aRows as RawAssignment[]));
    }

    // 4. Break slot times lookup (all chunks in parallel)
    const slotIds = Array.from(new Set(rawAssignments.map((a) => a.slot_id).filter(Boolean)));
    const slotResults = await Promise.all(
      chunkArray(slotIds, 100).map((sChunk) =>
        supabase
          .from("break_slots")
          .select("id, starts_at")
          .in("id", sChunk)
      )
    );

    const slotStartById = new Map<string, string>();
    for (const { data: slRows, error: slErr } of slotResults) {
      if (slErr) return { records: [], error: extractErrorMessage(slErr) };
      for (const sl of (slRows ?? []) as { id: string; starts_at: string }[]) {
        slotStartById.set(sl.id, sl.starts_at);
      }
    }

    // Group assignments by shift_member_id
    const asgnByMember = new Map<string, HistoryBreakItem[]>();
    for (const a of rawAssignments) {
      const list = asgnByMember.get(a.shift_member_id) ?? [];
      list.push({
        breakNo: a.break_no,
        startsAt: slotStartById.get(a.slot_id) ?? null,
        minutes: a.minutes,
        startedAt: a.started_at,
        returnedAt: a.returned_at,
      });
      asgnByMember.set(a.shift_member_id, list);
    }

    const chamberNameById = new Map(chambers.map((c) => [c.id, c.name]));
    const records: BreakHistoryRecord[] = [];

    for (const m of rawMembers) {
      const shiftDate = shiftDateById.get(m.shift_id);
      if (!shiftDate) continue;
      const emp = empById.get(m.employee_id);
      const wd = getIsoDateWeekday(shiftDate);
      const breaks = (asgnByMember.get(m.id) ?? []).sort((a, b) => a.breakNo - b.breakNo);

      records.push({
        id: m.id,
        shiftDate,
        dayIndex: wd?.index ?? -1,
        dayShort: wd?.short ?? "—",
        dayLong: wd?.long ?? "—",
        employeeId: m.employee_id,
        username: emp?.username ?? "Unknown",
        displayName: emp?.display_name ?? null,
        chamberId: m.chamber_id,
        chamberName: chamberNameById.get(m.chamber_id) ?? "Chamber",
        station: m.station,
        newStation: m.new_station,
        shiftType: m.shift_type,
        firstBreak: breaks.find((b) => b.breakNo === 1) ?? null,
        secondBreak: breaks.find((b) => b.breakNo === 2) ?? null,
      });
    }

    // Default newest date first, then natural username order
    records.sort((a, b) => {
      if (a.shiftDate !== b.shiftDate) return b.shiftDate.localeCompare(a.shiftDate);
      return a.username.localeCompare(b.username, undefined, { numeric: true, sensitivity: "base" });
    });

    return { records, error: null };
  } catch (err) {
    return { records: [], error: extractErrorMessage(err) };
  }
}

export async function fetchLatestShiftDate(
  supabase: SupabaseClient,
  upToDate: string
): Promise<{ date: string | null; error: string | null }> {
  try {
    const { data, error } = await supabase
      .from("shifts")
      .select("shift_date")
      .lte("shift_date", upToDate)
      .order("shift_date", { ascending: false })
      .limit(1);
    if (error) return { date: null, error: extractErrorMessage(error) };
    return { date: (data?.[0]?.shift_date as string | undefined) ?? null, error: null };
  } catch (err) {
    return { date: null, error: extractErrorMessage(err) };
  }
}
