export type SortDirection = "asc" | "desc";

export interface SortState<K extends string = string> {
  key: K;
  dir: SortDirection;
}

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

/**
 * Case-insensitive natural alphanumeric comparator.
 * Ensures e.g. "PICK2" < "PICK10" and "AZ02B2" < "AZ02B10".
 */
export function naturalCompare(a: string, b: string): number {
  return naturalCollator.compare(a.trim(), b.trim());
}

function isEmpty(val: unknown): val is null | undefined | "" {
  if (val === null || val === undefined) return true;
  if (typeof val === "string" && val.trim() === "") return true;
  return false;
}

/**
 * Compares nullable values while always placing empty/missing values LAST,
 * regardless of whether direction is ascending or descending.
 */
export function compareNullable<T>(
  a: T | null | undefined,
  b: T | null | undefined,
  compare: (x: T, y: T) => number,
  dir: SortDirection = "asc"
): number {
  const aEmpty = isEmpty(a);
  const bEmpty = isEmpty(b);
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  const cmp = compare(a, b);
  return dir === "asc" ? cmp : -cmp;
}

export function compareStrings(
  a: string | null | undefined,
  b: string | null | undefined,
  dir: SortDirection = "asc"
): number {
  return compareNullable(a, b, naturalCompare, dir);
}

export function compareNumbers(
  a: number | null | undefined,
  b: number | null | undefined,
  dir: SortDirection = "asc"
): number {
  return compareNullable(
    typeof a === "number" && Number.isFinite(a) ? a : null,
    typeof b === "number" && Number.isFinite(b) ? b : null,
    (x, y) => x - y,
    dir
  );
}

export function compareTimestamps(
  a: string | null | undefined,
  b: string | null | undefined,
  dir: SortDirection = "asc"
): number {
  const parse = (v: string | null | undefined): number | null => {
    if (!v) return null;
    const t = new Date(v).getTime();
    return Number.isFinite(t) ? t : null;
  };
  return compareNumbers(parse(a), parse(b), dir);
}

export function toggleSort<K extends string>(
  prev: SortState<K>,
  key: K,
  defaultDir: SortDirection = "asc"
): SortState<K> {
  if (prev.key === key) {
    return { key, dir: prev.dir === "asc" ? "desc" : "asc" };
  }
  return { key, dir: defaultDir };
}

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAY_LONG = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export const WEEKDAY_OPTIONS = [
  { value: "all", label: "All days" },
  { value: "1", label: "Mon" },
  { value: "2", label: "Tue" },
  { value: "3", label: "Wed" },
  { value: "4", label: "Thu" },
  { value: "5", label: "Fri" },
  { value: "6", label: "Sat" },
  { value: "0", label: "Sun" },
] as const;

/**
 * Parses a YYYY-MM-DD Delivery Date (DD) into UTC weekday index (0=Sun..6=Sat).
 */
export function getIsoDateWeekday(dateISO: string): {
  index: number;
  short: string;
  long: string;
} | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateISO);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(dt.getTime())) return null;
  const idx = dt.getUTCDay();
  return {
    index: idx,
    short: WEEKDAY_SHORT[idx],
    long: WEEKDAY_LONG[idx],
  };
}

/**
 * Formats a YYYY-MM-DD date as e.g. "Thu, 31 Dec 2026".
 */
export function formatDateWithDay(dateISO: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateISO);
  if (!match) return dateISO;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(dt.getTime())) return dateISO;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(dt);
}
