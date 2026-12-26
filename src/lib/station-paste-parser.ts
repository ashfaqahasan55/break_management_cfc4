import { normalizeUsername, isValidUsername } from "./paste-parser";

export interface ParsedStationRow {
  lineNumber: number;
  username: string;
  note: string | null;
  station: string;
  baseStation: string;
  chamberHint: "Ambient" | "Chill" | null;
  aisle: string | null;
  isPlatform: boolean;
  side: "left" | "right" | null;
}

export interface StationPasteResult {
  rows: ParsedStationRow[];
  skippedBlankStations: string[];
  invalidLines: { lineNumber: number; raw: string }[];
}

export interface StationDiffRow {
  username: string;
  oldStation: string | null;
  newStation: string;
  kind: "unchanged" | "moved" | "initial";
}

/**
 * Normalises a station code for diff comparison so Google Sheet decorations
 * like `P` (platform) and `(Left)` / `(Right)` match the bare base code
 * (e.g. "AZ02B04 (Left)" -> "AZ02B04", "AZ02B10P" -> "AZ02B10").
 */
export function normalizeStationCode(station: string): string {
  return station
    .trim()
    .toUpperCase()
    .replace(/\s*\((LEFT|RIGHT)\)\s*$/i, "")
    .replace(/P$/i, "")
    .trim();
}

/**
 * Extracts optional metadata from warehouse station codes like:
 *   "AZ02B04 (Left)" -> chamberHint: "Ambient", aisle: "02", side: "left", baseStation: "AZ02B04"
 *   "AZ02B10P"       -> chamberHint: "Ambient", aisle: "02", isPlatform: true, baseStation: "AZ02B10"
 */
export function parseStationCodeMeta(station: string): {
  baseStation: string;
  chamberHint: "Ambient" | "Chill" | null;
  aisle: string | null;
  isPlatform: boolean;
  side: "left" | "right" | null;
} {
  const trimmed = station.trim();
  const upper = trimmed.toUpperCase();
  const sideMatch = /\((LEFT|RIGHT)\)\s*$/i.exec(upper);
  const side = sideMatch ? (sideMatch[1].toLowerCase() as "left" | "right") : null;
  const withoutSide = upper.replace(/\s*\((LEFT|RIGHT)\)\s*$/i, "").trim();
  const isPlatform = /P$/i.test(withoutSide);
  const baseStation = normalizeStationCode(trimmed);

  const match = /^(AZ|CZ)(\d{2})/i.exec(baseStation);
  return {
    baseStation,
    chamberHint: match ? (match[1] === "AZ" ? "Ambient" : "Chill") : null,
    aisle: match ? match[2] : null,
    isPlatform,
    side,
  };
}

/**
 * Parses the 3-column Google Sheet station paste format (tab-separated):
 *   col 1: username (may be empty for unmanned stations -> skipped)
 *   col 2: note (usually empty)
 *   col 3: station code (e.g. "AZ02B04 (Left)", "AZ02B10P")
 * Also gracefully accepts 2-column (username + station) lines.
 */
export function parseGoogleSheetStations(text: string): StationPasteResult {
  const rows: ParsedStationRow[] = [];
  const skippedBlankStations: string[] = [];
  const invalidLines: { lineNumber: number; raw: string }[] = [];

  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    if (!rawLine.trim()) continue;

    // Preserve empty columns when tab-separated (critical for blank col 1 or col 2!)
    const cols = rawLine.includes("\t")
      ? rawLine.split("\t").map((c) => c.trim())
      : rawLine.split(",").map((c) => c.trim());

    const rawUsername = cols[0] ?? "";
    let note: string | null = null;
    let rawStation = "";

    if (cols.length >= 3) {
      note = cols[1] || null;
      rawStation = cols.slice(2).find((c) => c.length > 0) ?? "";
    } else if (cols.length === 2) {
      rawStation = cols[1] ?? "";
    } else {
      invalidLines.push({ lineNumber: i + 1, raw: rawLine.trim() });
      continue;
    }

    // Empty username means unmanned station -> skip cleanly
    if (!rawUsername) {
      if (rawStation) skippedBlankStations.push(rawStation);
      continue;
    }

    const username = normalizeUsername(rawUsername);
    if (!isValidUsername(username) || !rawStation) {
      invalidLines.push({ lineNumber: i + 1, raw: rawLine.trim() });
      continue;
    }

    const { baseStation, chamberHint, aisle, isPlatform, side } = parseStationCodeMeta(rawStation);
    rows.push({
      lineNumber: i + 1,
      username,
      note,
      station: rawStation,
      baseStation,
      chamberHint,
      aisle,
      isPlatform,
      side,
    });
  }

  return { rows, skippedBlankStations, invalidLines };
}

/**
 * Compares pasted stations against current shift stations to build a diff
 * so the "Update Stations" button only writes actual moves to `new_station`.
 */
export function computeStationDiff(
  parsedRows: ParsedStationRow[],
  currentByUsername: Map<string, string | null>
): StationDiffRow[] {
  const diff: StationDiffRow[] = [];

  for (const row of parsedRows) {
    const existing = currentByUsername.get(row.username) ?? null;
    if (!existing) {
      diff.push({
        username: row.username,
        oldStation: null,
        newStation: row.station,
        kind: "initial",
      });
    } else if (normalizeStationCode(existing) === row.baseStation) {
      diff.push({
        username: row.username,
        oldStation: existing,
        newStation: row.station,
        kind: "unchanged",
      });
    } else {
      diff.push({
        username: row.username,
        oldStation: existing,
        newStation: row.station,
        kind: "moved",
      });
    }
  }

  return diff;
}
