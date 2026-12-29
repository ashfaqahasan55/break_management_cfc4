import { getShiftTypes, makeCustomShiftTypeKey } from "./shift-types";
import type { ShiftSettingsSnapshot } from "./types";

const USERNAME_PATTERN = /^[A-Z0-9][A-Z0-9._-]{1,31}$/;
const TIME_PATTERN = /^(\d{1,2}):([0-5]\d)$/;
const NOT_ROSTERED_PATTERN = /^not\s*roa?stered$/i;

const HEADER_WORDS = new Set([
  "username",
  "user",
  "id",
  "badge",
  "staff",
  "employee",
  "employee_id",
  "login",
]);

export function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^["']|["']$/g, "").toUpperCase();
}

export function isValidUsername(username: string): boolean {
  return USERNAME_PATTERN.test(username);
}

/**
 * Normalizes a 24h time string like "6:00" or "18:00" to "HH:MM" ("06:00", "18:00").
 * Returns null if the token is not a valid HH:MM time.
 */
export function normalizeClockTime(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^["']|["']$/g, "");
  const match = TIME_PATTERN.exec(trimmed);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/**
 * Returns true if the cell indicates "Not Rostered" (also tolerating "Not Roastered").
 */
export function isNotRosteredText(raw: string | undefined): boolean {
  if (!raw) return false;
  return NOT_ROSTERED_PATTERN.test(raw.trim().replace(/^["']|["']$/g, ""));
}

export type ParsedRowStatus = "ready_existing" | "ready_new" | "duplicate_on_shift" | "duplicate_in_paste" | "unknown_blocked" | "invalid";

export interface ParsedPasteRow {
  lineNumber: number;
  raw: string;
  username: string;
  displayName: string | null;
  station: string | null;
  shiftType: string;
  startTime: string | null;
  finishTime: string | null;
  usedDefaultStart: boolean;
  isNotRostered: boolean;
  status: ParsedRowStatus;
  reason?: string;
}

export interface ParsePasteOptions {
  text: string;
  defaultShiftType: string;
  existingUsernames: Set<string>;
  onShiftUsernames: Set<string>;
  autoCreateEmployees: boolean;
  settings?: ShiftSettingsSnapshot | null;
}

export interface ParsePasteResult {
  rows: ParsedPasteRow[];
  counts: {
    ready: number;
    readyNew: number;
    readyExisting: number;
    duplicateOnShift: number;
    duplicateInPaste: number;
    unknownBlocked: number;
    invalid: number;
  };
}

function splitLine(line: string): string[] {
  if (line.includes("\t")) return line.split("\t").map((s) => s.trim());
  if (line.includes(",")) return line.split(",").map((s) => s.trim());
  if (line.includes(";")) return line.split(";").map((s) => s.trim());
  return [line.trim()];
}

function matchShiftType(token: string | undefined, settings?: ShiftSettingsSnapshot | null): string | null {
  if (!token) return null;
  const normalized = token.trim().toLowerCase().replace(/\s+/g, "");
  const types = getShiftTypes(settings);
  for (const t of types) {
    if (normalized === t.key.toLowerCase() || normalized === t.label.toLowerCase()) {
      return t.key;
    }
  }
  return null;
}

function matchShiftTypeByStartTime(
  hhmm: string,
  settings?: ShiftSettingsSnapshot | null
): string {
  const types = getShiftTypes(settings);
  for (const t of types) {
    if (normalizeClockTime(t.start_time) === hhmm) {
      return t.key;
    }
  }
  return makeCustomShiftTypeKey(hhmm);
}

/**
 * Parses pasted text (one username per line, CSV, or tab-separated spreadsheet rows).
 * Supports optional columns: `username`, `display_name` (or `shift_type`), `shift_type`.
 */
export function parsePasteInput(options: ParsePasteOptions): ParsePasteResult {
  const {
    text,
    defaultShiftType,
    existingUsernames,
    onShiftUsernames,
    autoCreateEmployees,
    settings,
  } = options;

  const existingUpper = new Set([...existingUsernames].map(normalizeUsername));
  const onShiftUpper = new Set([...onShiftUsernames].map(normalizeUsername));
  const seenInPaste = new Set<string>();

  const rawLines = text.split(/\r?\n/);
  const rows: ParsedPasteRow[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Preserve empty columns on tab-separated pastes so Google Sheet 3-column rows
    // like `KAURA20\t\tAZ02B04 (Left)` and blank unmanned rows `\t\tAZ02B06P` parse accurately.
    const rawCols = splitLine(trimmed);
    const firstRaw = (rawLine.includes("\t") ? rawLine.split("\t")[0] : rawCols[0] ?? "").trim();

    // Skip blank-username unmanned station rows (e.g. "\t\tAZ02B06P")
    if (!firstRaw) {
      continue;
    }

    const parts = rawLine.includes("\t")
      ? rawLine.split("\t").map((s) => s.trim())
      : rawCols.filter((p, idx) => idx === 0 || p.length > 0);

    const firstLower = parts[0].toLowerCase().replace(/^["']|["']$/g, "");

    // Skip obvious header row on the first non-empty line
    if (rows.length === 0 && HEADER_WORDS.has(firstLower)) {
      continue;
    }

    const username = normalizeUsername(parts[0]);
    let displayName: string | null = null;
    let station: string | null = null;
    let shiftType = defaultShiftType.trim().toLowerCase();
    let startTime: string | null = null;
    let finishTime: string | null = null;
    let usedDefaultStart = true;
    let isNotRostered = false;

    const looksLikeStation = (val: string | undefined): boolean =>
      Boolean(val && /^(AZ|CZ)\d{2}/i.test(val.trim()));

    if (parts.length >= 6 && looksLikeStation(parts[2])) {
      // Full Google Sheet row:
      // username | note | station | status | break slot | start time | finish time
      const colNote = parts[1] ?? "";
      station = parts[2].trim();
      if (colNote) {
        const noteType = matchShiftType(colNote, settings);
        if (!noteType) {
          displayName = colNote.replace(/^["']|["']$/g, "") || null;
        }
      }

      const rawStart = parts[5] ?? "";
      const rawFinish = parts[6] ?? "";
      const parsedStart = normalizeClockTime(rawStart);
      const parsedFinish = normalizeClockTime(rawFinish);

      if (parsedStart) {
        startTime = parsedStart;
        shiftType = matchShiftTypeByStartTime(parsedStart, settings);
        usedDefaultStart = false;
      } else {
        const maybeStartType = matchShiftType(rawStart, settings);
        if (maybeStartType) {
          shiftType = maybeStartType;
          usedDefaultStart = false;
        } else if (isNotRosteredText(rawStart)) {
          isNotRostered = true;
          usedDefaultStart = true;
        }
      }

      if (parsedFinish) {
        finishTime = parsedFinish;
      } else if (isNotRosteredText(rawFinish)) {
        isNotRostered = true;
      }
    } else if (parts.length === 2) {
      const maybeType = matchShiftType(parts[1], settings);
      if (maybeType) {
        shiftType = maybeType;
        usedDefaultStart = false;
      } else if (looksLikeStation(parts[1])) station = parts[1].trim();
      else displayName = parts[1].replace(/^["']|["']$/g, "") || null;
    } else if (parts.length >= 3) {
      const col2 = parts[1] ?? "";
      const col3 = parts[2] ?? "";
      const maybeSecondType = matchShiftType(col2, settings);
      const maybeThirdType = matchShiftType(col3, settings);

      if (looksLikeStation(col3)) {
        // Google Sheet 3-column format: username | optional note | station
        station = col3.trim();
        if (maybeSecondType) {
          shiftType = maybeSecondType;
          usedDefaultStart = false;
        } else if (col2) displayName = col2.replace(/^["']|["']$/g, "") || null;
      } else if (maybeThirdType) {
        if (looksLikeStation(col2)) station = col2.trim();
        else displayName = col2.replace(/^["']|["']$/g, "") || null;
        shiftType = maybeThirdType;
        usedDefaultStart = false;
      } else if (maybeSecondType) {
        shiftType = maybeSecondType;
        usedDefaultStart = false;
        if (looksLikeStation(col3)) station = col3.trim();
        else displayName = col3.replace(/^["']|["']$/g, "") || null;
      } else {
        displayName = col2.replace(/^["']|["']$/g, "") || null;
      }
    }

    if (!isValidUsername(username)) {
      rows.push({
        lineNumber: i + 1,
        raw: trimmed,
        username,
        displayName,
        station,
        shiftType,
        startTime,
        finishTime,
        usedDefaultStart,
        isNotRostered,
        status: "invalid",
        reason: "Use 2–32 letters, numbers, '.', '_' or '-'.",
      });
      continue;
    }

    if (seenInPaste.has(username)) {
      rows.push({
        lineNumber: i + 1,
        raw: trimmed,
        username,
        displayName,
        station,
        shiftType,
        startTime,
        finishTime,
        usedDefaultStart,
        isNotRostered,
        status: "duplicate_in_paste",
        reason: "Repeated in this paste.",
      });
      continue;
    }
    seenInPaste.add(username);

    if (onShiftUpper.has(username)) {
      rows.push({
        lineNumber: i + 1,
        raw: trimmed,
        username,
        displayName,
        station,
        shiftType,
        startTime,
        finishTime,
        usedDefaultStart,
        isNotRostered,
        status: "duplicate_on_shift",
        reason: "Already on this shift.",
      });
      continue;
    }

    if (existingUpper.has(username)) {
      rows.push({
        lineNumber: i + 1,
        raw: trimmed,
        username,
        displayName,
        station,
        shiftType,
        startTime,
        finishTime,
        usedDefaultStart,
        isNotRostered,
        status: "ready_existing",
      });
    } else if (autoCreateEmployees) {
      rows.push({
        lineNumber: i + 1,
        raw: trimmed,
        username,
        displayName,
        station,
        shiftType,
        startTime,
        finishTime,
        usedDefaultStart,
        isNotRostered,
        status: "ready_new",
        reason: "Will create new staff profile.",
      });
    } else {
      rows.push({
        lineNumber: i + 1,
        raw: trimmed,
        username,
        displayName,
        station,
        shiftType,
        startTime,
        finishTime,
        usedDefaultStart,
        isNotRostered,
        status: "unknown_blocked",
        reason: "Not found in staff directory.",
      });
    }
  }

  const counts = {
    ready: 0,
    readyNew: 0,
    readyExisting: 0,
    duplicateOnShift: 0,
    duplicateInPaste: 0,
    unknownBlocked: 0,
    invalid: 0,
  };

  for (const row of rows) {
    if (row.status === "ready_existing") {
      counts.ready += 1;
      counts.readyExisting += 1;
    } else if (row.status === "ready_new") {
      counts.ready += 1;
      counts.readyNew += 1;
    } else if (row.status === "duplicate_on_shift") {
      counts.duplicateOnShift += 1;
    } else if (row.status === "duplicate_in_paste") {
      counts.duplicateInPaste += 1;
    } else if (row.status === "unknown_blocked") {
      counts.unknownBlocked += 1;
    } else if (row.status === "invalid") {
      counts.invalid += 1;
    }
  }

  return { rows, counts };
}
