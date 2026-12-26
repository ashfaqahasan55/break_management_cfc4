import type { ShiftMember, ShiftSettingsSnapshot, ShiftTypeConfig } from "./types";

export const DEFAULT_SHIFT_TYPES: ShiftTypeConfig[] = [
  {
    key: "6pm",
    label: "6PM",
    start_time: "18:00",
    break_count: 2,
    break_minutes: 40,
    default_arrived: false,
    counts_in_balance: true,
  },
  {
    key: "8pm",
    label: "8PM",
    start_time: "20:00",
    break_count: 2,
    break_minutes: 40,
    default_arrived: false,
    counts_in_balance: true,
    preferred_positions: [4, 5],
  },
  {
    key: "10pm",
    label: "10PM",
    start_time: "22:00",
    break_count: 1,
    break_minutes: 50,
    default_arrived: false,
    counts_in_balance: true,
    allowed_second_positions: [4, 5],
  },
  {
    key: "infill",
    label: "Infill",
    start_time: "21:00",
    break_count: 1,
    break_minutes: 40,
    break_time: "00:20",
    end_time: "04:30",
    default_arrived: false,
    counts_in_balance: false,
  },
];

export function getShiftTypes(settings?: ShiftSettingsSnapshot | null): ShiftTypeConfig[] {
  if (settings?.shift_types && Array.isArray(settings.shift_types) && settings.shift_types.length > 0) {
    return settings.shift_types;
  }
  return DEFAULT_SHIFT_TYPES;
}

export function getShiftTypeConfig(
  key: string,
  settings?: ShiftSettingsSnapshot | null
): ShiftTypeConfig | undefined {
  const normalized = key.trim().toLowerCase();
  return getShiftTypes(settings).find((t) => t.key.toLowerCase() === normalized);
}

export function isCustomShiftType(shiftTypeKey: string): boolean {
  return /^custom:([01]\d|2[0-3]):[0-5]\d$/i.test(shiftTypeKey.trim());
}

export function getCustomShiftStartTime(shiftTypeKey: string): string | null {
  const match = /^custom:([01]\d|2[0-3]:[0-5]\d)$/i.exec(shiftTypeKey.trim());
  return match ? match[1] : null;
}

export function makeCustomShiftTypeKey(hhmm: string): string {
  const trimmed = hhmm.trim();
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(trimmed)) {
    return `custom:${trimmed}`;
  }
  return "custom:19:00";
}

export function formatShiftTypeLabel(
  shiftTypeKey: string,
  settings?: ShiftSettingsSnapshot | null
): string {
  const customTime = getCustomShiftStartTime(shiftTypeKey);
  if (customTime) return customTime;
  const cfg = getShiftTypeConfig(shiftTypeKey, settings);
  return cfg ? cfg.label : shiftTypeKey.toUpperCase();
}

/**
 * 8PM and 10PM starters are always loaded before arrival as Expected by default.
 * 6PM and Infill allow the manager to toggle Expected vs Arrived.
 */
export function allowsImmediateArrivalToggle(shiftTypeKey: string): boolean {
  const normalized = shiftTypeKey.trim().toLowerCase();
  return normalized !== "8pm" && normalized !== "10pm";
}

export interface HeadcountSplit {
  main: number;
  infill: number;
  total: number;
  mainArrived: number;
  infillArrived: number;
  mainExpected: number;
  infillExpected: number;
  byShiftType: Record<string, number>;
}

/**
 * Computes headcounts separating main staff, infill staff, and total
 * as required by docs/SPEC.md.
 */
export function computeHeadcountSplit(
  members: Pick<ShiftMember, "shift_type" | "arrived_at" | "gone_at">[]
): HeadcountSplit {
  const active = members.filter((m) => !m.gone_at);
  let main = 0;
  let infill = 0;
  let mainArrived = 0;
  let infillArrived = 0;
  let mainExpected = 0;
  let infillExpected = 0;
  const byShiftType: Record<string, number> = {};

  for (const m of active) {
    const typeKey = m.shift_type.trim().toLowerCase();
    byShiftType[typeKey] = (byShiftType[typeKey] ?? 0) + 1;
    const isInfill = typeKey === "infill";
    const isArrived = Boolean(m.arrived_at);

    if (isInfill) {
      infill += 1;
      if (isArrived) infillArrived += 1;
      else infillExpected += 1;
    } else {
      main += 1;
      if (isArrived) mainArrived += 1;
      else mainExpected += 1;
    }
  }

  return {
    main,
    infill,
    total: main + infill,
    mainArrived,
    infillArrived,
    mainExpected,
    infillExpected,
    byShiftType,
  };
}
