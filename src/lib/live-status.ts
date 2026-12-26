import { getShiftStartDate } from "./london-time";

export type LiveStatus =
  | "Expected"
  | "Late"
  | "Picking"
  | "Break due"
  | "On break"
  | "Due back"
  | "Toilet"
  | "Gone home";

export const ALL_LIVE_STATUSES: LiveStatus[] = [
  "Expected",
  "Late",
  "Picking",
  "Break due",
  "On break",
  "Due back",
  "Toilet",
  "Gone home",
];

export interface LiveAssignmentInput {
  id: string;
  breakNo: 1 | 2;
  startsAt: string;
  minutes: number;
  startedAt: string | null;
  returnedAt: string | null;
}

export interface LiveMemberInput {
  shiftType: string;
  arrivedAt: string | null;
  goneAt: string | null;
  snoozedUntil: string | null;
  expectedEndAt: string | null;
  hasOpenToiletVisit: boolean;
  assignments: LiveAssignmentInput[];
}

export interface LiveStatusResult {
  status: LiveStatus;
  activeBreak: LiveAssignmentInput | null;
  /** True if break due & not started 40+ mins after slot start. */
  needsNewTime: boolean;
  /** True if infill past end time (04:30 or overtime end_time) and not marked gone. */
  infillPastEnd: boolean;
  /** True if any staff member has passed their expected_end_at (e.g. 22:00 / 23:00 / 02:00) and is not marked gone. */
  pastEndTime: boolean;
  /** True if alert is currently snoozed via Still picking / Still out. */
  snoozed: boolean;
}

function localTimeToMs(dateISO: string, hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  const [y, mo, d] = dateISO.split("-").map(Number);
  return Date.UTC(y, mo - 1, d, h, m, 0);
}

export function getScheduledShiftStartMs(deliveryDate: string, shiftType: string): number {
  const startDate = getShiftStartDate(deliveryDate);
  const type = shiftType.trim().toLowerCase();
  const customMatch = /^custom:([01]\d|2[0-3]):([0-5]\d)$/.exec(type);
  if (customMatch) {
    const hour = Number(customMatch[1]);
    const hhmm = `${customMatch[1]}:${customMatch[2]}`;
    const targetDate = hour >= 12 ? startDate : deliveryDate;
    return localTimeToMs(targetDate, hhmm);
  }
  if (type === "6pm") return localTimeToMs(startDate, "18:00");
  if (type === "8pm") return localTimeToMs(startDate, "20:00");
  if (type === "infill") return localTimeToMs(startDate, "21:00");
  if (type === "10pm") return localTimeToMs(startDate, "22:00");
  return localTimeToMs(startDate, "18:00");
}

export function getInfillDefaultEndMs(deliveryDate: string, endTimeHHMM = "04:30"): number {
  return localTimeToMs(deliveryDate, endTimeHHMM);
}

/**
 * Computes the single authoritative live status for one person.
 * Never assumes a break started or ended automatically.
 * Priority: Gone home > Toilet > On break/Due back > Expected/Late > Break due > Picking.
 */
export function computeLiveStatus(options: {
  member: LiveMemberInput;
  deliveryDate: string;
  nowMs?: number;
  lateGraceMinutes?: number;
  overdueStartMinutes?: number;
  infillEndTimeHHMM?: string;
}): LiveStatusResult {
  const {
    member,
    deliveryDate,
    nowMs = Date.now(),
    lateGraceMinutes = 15,
    overdueStartMinutes = 40,
    infillEndTimeHHMM = "04:30",
  } = options;

  const snoozed = Boolean(member.snoozedUntil && new Date(member.snoozedUntil).getTime() > nowMs);

  const isInfill = member.shiftType.trim().toLowerCase() === "infill";
  const infillEndMs = member.expectedEndAt
    ? new Date(member.expectedEndAt).getTime()
    : getInfillDefaultEndMs(deliveryDate, infillEndTimeHHMM);
  const infillPastEnd = isInfill && Boolean(member.arrivedAt) && !member.goneAt && nowMs >= infillEndMs;
  const pastEndTime =
    !member.goneAt &&
    Boolean(member.expectedEndAt) &&
    nowMs >= new Date(member.expectedEndAt!).getTime();

  if (member.goneAt) {
    return { status: "Gone home", activeBreak: null, needsNewTime: false, infillPastEnd: false, pastEndTime: false, snoozed: false };
  }

  if (member.hasOpenToiletVisit) {
    return { status: "Toilet", activeBreak: null, needsNewTime: false, infillPastEnd, pastEndTime, snoozed };
  }

  // Check if currently out on a confirmed break
  const outBreak = member.assignments.find((a) => a.startedAt && !a.returnedAt) ?? null;
  if (outBreak) {
    const startMs = new Date(outBreak.startedAt!).getTime();
    const dueBackMs = startMs + outBreak.minutes * 60_000;
    const status: LiveStatus = nowMs >= dueBackMs && !snoozed ? "Due back" : "On break";
    return { status, activeBreak: outBreak, needsNewTime: false, infillPastEnd, pastEndTime, snoozed };
  }

  // Not yet arrived
  if (!member.arrivedAt) {
    const scheduledStartMs = getScheduledShiftStartMs(deliveryDate, member.shiftType);
    const isLate = nowMs >= scheduledStartMs + lateGraceMinutes * 60_000;
    return {
      status: isLate ? "Late" : "Expected",
      activeBreak: null,
      needsNewTime: false,
      infillPastEnd: false,
      pastEndTime,
      snoozed,
    };
  }

  // Arrived and not on break/toilet -> check if a break is due
  const nextBreak = member.assignments
    .filter((a) => !a.startedAt && !a.returnedAt)
    .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())[0] ?? null;

  if (nextBreak) {
    const slotMs = new Date(nextBreak.startsAt).getTime();
    if (nowMs >= slotMs) {
      const needsNewTime = nowMs >= slotMs + overdueStartMinutes * 60_000;
      return {
        status: snoozed ? "Picking" : "Break due",
        activeBreak: nextBreak,
        needsNewTime: !snoozed && needsNewTime,
        infillPastEnd,
        pastEndTime,
        snoozed,
      };
    }
  }

  return { status: "Picking", activeBreak: nextBreak, needsNewTime: false, infillPastEnd, pastEndTime, snoozed };
}

export function tallyLiveStatuses(statuses: LiveStatus[]): Record<LiveStatus, number> {
  const counts: Record<LiveStatus, number> = {
    Expected: 0,
    Late: 0,
    Picking: 0,
    "Break due": 0,
    "On break": 0,
    "Due back": 0,
    Toilet: 0,
    "Gone home": 0,
  };
  for (const s of statuses) counts[s] += 1;
  return counts;
}
