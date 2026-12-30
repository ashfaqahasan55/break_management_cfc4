export const SELF_BREAK_EARLY_MINUTES = 5;

export interface SelfBreakSlot {
  starts_at: string;
  minutes: number;
  started_at: string | null;
  returned_at: string | null;
}

export type SelfBreakPhase =
  | "unassigned"
  | "locked"
  | "ready"
  | "on_break"
  | "completed";

export interface SelfBreakState {
  phase: SelfBreakPhase;
  /** ISO timestamp when scan-out unlocks (5 minutes before starts_at). */
  opensAtIso: string | null;
  /** ISO timestamp when break is due back (started_at + minutes). */
  dueBackAtIso: string | null;
}

export function getSelfBreakState(
  slot: SelfBreakSlot | null | undefined,
  nowMs: number = Date.now(),
  earlyMinutes: number = SELF_BREAK_EARLY_MINUTES
): SelfBreakState {
  if (!slot) {
    return { phase: "unassigned", opensAtIso: null, dueBackAtIso: null };
  }

  const startMs = new Date(slot.starts_at).getTime();
  const opensAtMs = startMs - earlyMinutes * 60_000;
  const opensAtIso = Number.isFinite(opensAtMs) ? new Date(opensAtMs).toISOString() : null;

  if (slot.returned_at) {
    return { phase: "completed", opensAtIso, dueBackAtIso: null };
  }

  if (slot.started_at) {
    const startedMs = new Date(slot.started_at).getTime();
    const dueBackAtIso = Number.isFinite(startedMs)
      ? new Date(startedMs + slot.minutes * 60_000).toISOString()
      : null;
    return { phase: "on_break", opensAtIso, dueBackAtIso };
  }

  if (Number.isFinite(opensAtMs) && nowMs >= opensAtMs) {
    return { phase: "ready", opensAtIso, dueBackAtIso: null };
  }

  return { phase: "locked", opensAtIso, dueBackAtIso: null };
}
