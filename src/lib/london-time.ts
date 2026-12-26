export const LONDON_TIME_ZONE = "Europe/London";

function getLondonParts(date: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: LONDON_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }

  const rawHour = Number(map.hour);
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number(map.minute),
  };
}

function getLondonOffsetMinutes(utcInstant: Date): number {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: LONDON_TIME_ZONE,
    timeZoneName: "shortOffset",
  });
  const tzPart = formatter.formatToParts(utcInstant).find((p) => p.type === "timeZoneName")?.value;
  if (!tzPart || tzPart === "GMT" || tzPart === "UTC") return 0;
  const match = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(tzPart);
  if (!match) return 0;
  const sign = match[1] === "-" ? -1 : 1;
  const hours = Number(match[2]);
  const minutes = Number(match[3] ?? "0");
  return sign * (hours * 60 + minutes);
}

export function formatDateISO(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function addDaysISO(dateISO: string, deltaDays: number): string {
  const [y, m, d] = dateISO.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return formatDateISO(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate());
}

/**
 * Returns the single Europe/London Delivery Date (DD) for the whole night shift.
 * Night shifts start at 18:00 and are always referenced by the NEXT calendar day (DD):
 * - From 08:00 to 23:59 London time, the upcoming/active shift's DD is tomorrow.
 * - From 00:00 to 07:59 London time, the active shift's DD is today.
 * Example: a shift starting 18:00 on 25 Dec is DD 26 Dec (2026-12-26).
 */
export function getDefaultShiftDate(now: Date = new Date()): string {
  const parts = getLondonParts(now);
  const todayISO = formatDateISO(parts.year, parts.month, parts.day);
  if (parts.hour >= 8) {
    return addDaysISO(todayISO, 1);
  }
  return todayISO;
}

/**
 * Given a Delivery Date (DD), returns the evening calendar date when the shift starts (DD - 1 day).
 */
export function getShiftStartDate(deliveryDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)) return deliveryDate;
  return addDaysISO(deliveryDate, -1);
}

export interface ClockChangeInfo {
  kind: "spring_forward" | "fall_back";
  message: string;
  offsetBeforeMinutes: number;
  offsetAfterMinutes: number;
}

/**
 * Detects whether the night shift for Delivery Date `deliveryDate`
 * (running from 18:00 on DD - 1 to 08:00 on DD in Europe/London)
 * crosses a UK DST clock change.
 */
export function detectClockChangeNight(deliveryDate: string): ClockChangeInfo | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)) return null;
  const startDate = addDaysISO(deliveryDate, -1);
  const [sy, sm, sd] = startDate.split("-").map(Number);
  const [ey, em, ed] = deliveryDate.split("-").map(Number);

  // Sample 18:00 UTC on DD - 1 and 08:00 UTC on DD.
  // In Europe/London (GMT=0, BST=+60), DST transitions occur at 01:00 UTC,
  // safely inside this window.
  const startSample = new Date(Date.UTC(sy, sm - 1, sd, 18, 0, 0));
  const endSample = new Date(Date.UTC(ey, em - 1, ed, 8, 0, 0));

  const offsetStart = getLondonOffsetMinutes(startSample);
  const offsetEnd = getLondonOffsetMinutes(endSample);

  if (offsetStart === offsetEnd) return null;

  if (offsetEnd > offsetStart) {
    return {
      kind: "spring_forward",
      offsetBeforeMinutes: offsetStart,
      offsetAfterMinutes: offsetEnd,
      message:
        "Clocks spring forward tonight (GMT → BST at 01:00). Review and confirm this night's break slot times before going live.",
    };
  }

  return {
    kind: "fall_back",
    offsetBeforeMinutes: offsetStart,
    offsetAfterMinutes: offsetEnd,
    message:
      "Clocks fall back tonight (BST → GMT at 02:00). Review and confirm this night's break slot times before going live.",
  };
}

export function formatLondonTime(isoString: string | null): string {
  if (!isoString) return "—";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: LONDON_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

/**
 * Converts a Europe/London local date (`YYYY-MM-DD`) and time (`HH:MM`) to a UTC Date.
 */
export function londonLocalToDate(dateISO: string, hhmm: string): Date {
  const [y, m, d] = dateISO.split("-").map(Number);
  const [h, min] = hhmm.split(":").map(Number);
  const approxUtc = new Date(Date.UTC(y, m - 1, d, h, min, 0));
  const offsetMin = getLondonOffsetMinutes(approxUtc);
  return new Date(approxUtc.getTime() - offsetMin * 60_000);
}

export type ShiftWindowStatus = "upcoming" | "active" | "finished";

/**
 * Determines whether a shift for Delivery Date `deliveryDate` is:
 * - "upcoming": before 18:00 Europe/London on DD - 1
 * - "active":   from 18:00 on DD - 1 up to 08:00 on DD
 * - "finished": from 08:00 on DD onwards
 */
export function getShiftWindowStatus(
  deliveryDate: string,
  now: Date = new Date()
): ShiftWindowStatus {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)) return "upcoming";
  const startDate = addDaysISO(deliveryDate, -1);
  const startsAt = londonLocalToDate(startDate, "18:00").getTime();
  const endsAt = londonLocalToDate(deliveryDate, "08:00").getTime();
  const t = now.getTime();
  if (t >= endsAt) return "finished";
  if (t >= startsAt) return "active";
  return "upcoming";
}
