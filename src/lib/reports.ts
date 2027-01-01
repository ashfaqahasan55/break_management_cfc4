import { LONDON_TIME_ZONE, formatLondonTime } from "./london-time";

export type EventCategory = "live" | "roster" | "planner" | "system";

export interface EventMeta {
  label: string;
  category: EventCategory;
}

export const EVENT_CATEGORY_META: Record<
  EventCategory,
  { label: string; shortLabel: string; badgeClass: string; dotClass: string }
> = {
  live: {
    label: "Live Operations",
    shortLabel: "Live",
    badgeClass: "bg-sky-50 text-sky-800 border-sky-200",
    dotClass: "bg-sky-500",
  },
  roster: {
    label: "Roster & Staff",
    shortLabel: "Roster",
    badgeClass: "bg-indigo-50 text-indigo-800 border-indigo-200",
    dotClass: "bg-indigo-500",
  },
  planner: {
    label: "Break Planner",
    shortLabel: "Planner",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
    dotClass: "bg-amber-500",
  },
  system: {
    label: "Shift & Admin",
    shortLabel: "Admin",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
    dotClass: "bg-slate-500",
  },
};

const EXACT_EVENT_META: Record<string, EventMeta> = {
  // Shift & Admin
  shift_created: { label: "Shift created", category: "system" },
  shift_closed: { label: "Shift closed", category: "system" },
  setting_updated: { label: "Setting updated", category: "system" },
  manager_upserted: { label: "Manager account saved", category: "system" },
  manager_active_changed: { label: "Manager status changed", category: "system" },
  manager_permissions_updated: { label: "Manager permissions updated", category: "system" },

  // Roster & Staff
  member_added: { label: "Added to shift", category: "roster" },
  member_added_and_employee_created: { label: "New staff added to shift", category: "roster" },
  member_updated: { label: "Shift member updated", category: "roster" },
  member_removed: { label: "Removed from shift", category: "roster" },
  station_changed: { label: "Station changed", category: "roster" },
  stations_batch_updated: { label: "Stations batch updated", category: "roster" },
  chamber_transfer: { label: "Chamber transfer", category: "roster" },
  chamber_cleared: { label: "Chamber roster cleared", category: "roster" },
  area_transfer_out: { label: "Sent to external area", category: "roster" },
  area_transfer_return: { label: "Returned from external area", category: "roster" },
  area_transfer_in: { label: "Joined from external area", category: "roster" },

  // Break Planner
  break_slot_updated: { label: "Break slot updated", category: "planner" },
  allocations_applied: { label: "Break allocations applied", category: "planner" },
  assignment_overridden: { label: "Break slot overridden", category: "planner" },
  assignments_swapped: { label: "Break slots swapped", category: "planner" },

  // Live Operations
  live_started: { label: "Started break", category: "live" },
  live_back: { label: "Returned from break", category: "live" },
  live_gone: { label: "Left shift early", category: "live" },
  live_arrived: { label: "Marked arrived", category: "live" },
  live_no_show: { label: "Marked no-show", category: "live" },
  live_infill_overtime: { label: "Infill overtime updated", category: "live" },
};

function titleCaseSnake(value: string): string {
  return value
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\w/, (c) => c.toUpperCase());
}

export function getEventMeta(type: string): EventMeta {
  const exact = EXACT_EVENT_META[type];
  if (exact) return exact;

  if (type.startsWith("undo_")) {
    const base = getEventMeta(type.slice(5));
    return {
      label: `Undid: ${base.label.toLowerCase()}`,
      category: base.category,
    };
  }

  if (type.startsWith("live_")) {
    return { label: titleCaseSnake(type.slice(5)), category: "live" };
  }

  return { label: titleCaseSnake(type), category: "system" };
}

export function formatLondonDate(isoString: string | null): string {
  if (!isoString) return "—";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: LONDON_TIME_ZONE,
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(d);
}

export function formatLondonShortDate(isoString: string | null): string {
  if (!isoString) return "—";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: LONDON_TIME_ZONE,
    weekday: "short",
    day: "2-digit",
    month: "short",
  }).format(d);
}

export function formatLondonDateKey(isoString: string | null): string {
  if (!isoString) return "";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: LONDON_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

export function formatLondonDateTime(isoString: string | null): string {
  if (!isoString) return "—";
  return `${formatLondonShortDate(isoString)}, ${formatLondonTime(isoString)}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function formatScalar(val: unknown): string {
  if (val === null || val === undefined || val === "") return "—";
  if (typeof val === "boolean") return val ? "Yes" : "No";
  if (typeof val === "number") return String(val);
  if (typeof val === "string") {
    // ISO timestamp detection
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(val)) {
      return formatLondonTime(val);
    }
    return val;
  }
  if (Array.isArray(val)) return `${val.length} items`;
  return "Updated";
}

function isUuid(val: unknown): val is string {
  return (
    typeof val === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val)
  );
}

/**
 * Turns raw JSONB `old` / `new` audit fields into concise, human-readable summaries.
 */
export function summarizeEventChange(
  type: string,
  oldValue: unknown,
  newValue: unknown,
  chamberNameById: Record<string, string>
): string[] {
  const oldRec = asRecord(oldValue);
  const newRec = asRecord(newValue);
  const lines: string[] = [];

  if (type === "station_changed") {
    const from = formatScalar(oldRec?.station);
    const to = formatScalar(newRec?.station);
    lines.push(`Station: ${from} → ${to}`);
    return lines;
  }

  if (type === "chamber_transfer") {
    const fromId = oldRec?.chamber_id;
    const toId = newRec?.chamber_id;
    const from =
      typeof fromId === "string" ? chamberNameById[fromId] ?? "Chamber" : "—";
    const to =
      typeof toId === "string" ? chamberNameById[toId] ?? "Chamber" : "—";
    lines.push(`Moved: ${from} → ${to}`);
    return lines;
  }

  if (type === "area_transfer_out") {
    if (newRec?.area) lines.push(`Area: ${formatScalar(newRec.area)}`);
    return lines;
  }

  if (type === "area_transfer_return") {
    if (oldRec?.area) lines.push(`Returned from: ${formatScalar(oldRec.area)}`);
    return lines;
  }

  if (type === "area_transfer_in") {
    if (oldRec?.area) lines.push(`From: ${formatScalar(oldRec.area)}`);
    return lines;
  }

  if (type === "setting_updated") {
    const key = newRec?.key ?? oldRec?.key;
    if (typeof key === "string") {
      lines.push(`Setting: ${titleCaseSnake(key)}`);
    }
    return lines;
  }

  if (type === "manager_active_changed") {
    const from = formatScalar(oldRec?.active);
    const to = formatScalar(newRec?.active);
    lines.push(`Active: ${from} → ${to}`);
    return lines;
  }

  if (type === "manager_permissions_updated") {
    const count = Array.isArray(newRec?.permissions) ? newRec.permissions.length : null;
    lines.push(count !== null ? `${count} permission(s) assigned` : "Permissions updated");
    return lines;
  }

  if (type === "stations_batch_updated") {
    const count = newRec?.updated ?? newRec?.count;
    if (typeof count === "number") lines.push(`${count} station(s) updated`);
    return lines;
  }

  if (type === "allocations_applied") {
    const count = newRec?.count ?? newRec?.applied;
    if (typeof count === "number") lines.push(`${count} allocation(s) saved`);
    return lines;
  }

  if (type === "chamber_cleared") {
    const count = newRec?.removed ?? oldRec?.count;
    if (typeof count === "number") lines.push(`${count} member(s) removed`);
    return lines;
  }

  if (type === "live_infill_overtime") {
    lines.push(
      `End time: ${formatScalar(oldRec?.expected_end_at)} → ${formatScalar(newRec?.expected_end_at)}`
    );
    return lines;
  }

  if (type === "live_started" || type === "live_back") {
    if (newRec?.break_no !== undefined) {
      lines.push(`Break ${formatScalar(newRec.break_no)}`);
    }
    if (newRec?.source === "self_checkin") {
      lines.push("Self check-in");
    }
    return lines;
  }

  if (newRec && oldRec) {
    const keys = Array.from(new Set([...Object.keys(oldRec), ...Object.keys(newRec)]));
    for (const key of keys) {
      if (key === "version" || key === "updated_at" || key === "target_manager_id") continue;
      const ov = oldRec[key];
      const nv = newRec[key];
      if (JSON.stringify(ov) === JSON.stringify(nv)) continue;
      if (key === "chamber_id") {
        const from = typeof ov === "string" ? chamberNameById[ov] ?? "Chamber" : "—";
        const to = typeof nv === "string" ? chamberNameById[nv] ?? "Chamber" : "—";
        lines.push(`Chamber: ${from} → ${to}`);
        continue;
      }
      if (isUuid(ov) || isUuid(nv)) continue;
      lines.push(`${titleCaseSnake(key)}: ${formatScalar(ov)} → ${formatScalar(nv)}`);
      if (lines.length >= 2) break;
    }
    return lines;
  }

  if (newRec) {
    const keys = Object.keys(newRec).filter(
      (k) => k !== "version" && k !== "updated_at" && k !== "target_manager_id"
    );
    for (const key of keys) {
      const nv = newRec[key];
      if (nv === null || nv === undefined || nv === "") continue;
      if (key === "chamber_id" && typeof nv === "string") {
        lines.push(`Chamber: ${chamberNameById[nv] ?? "Chamber"}`);
        continue;
      }
      if (isUuid(nv)) continue;
      lines.push(`${titleCaseSnake(key)}: ${formatScalar(nv)}`);
      if (lines.length >= 2) break;
    }
  }

  return lines;
}

export function escapeCsvCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? "" : String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function downloadCsv(filename: string, headers: string[], rows: (string | number | null | undefined)[][]) {
  const csv = [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((r) => r.map(escapeCsvCell).join(",")),
  ].join("\n");

  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
