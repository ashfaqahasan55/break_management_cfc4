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

export interface StationPasteMemberRef {
  username: string;
  displayName: string | null;
}

export interface StationPasteOptions {
  members?: StationPasteMemberRef[];
  decoratedByBase?: Map<string, string>;
  chamberName?: string | null;
}

export interface StationPasteResult {
  rows: ParsedStationRow[];
  skippedBlankStations: string[];
  skippedOtherArea: number;
  unmatchedNames: string[];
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
 * Normalizes a person's display name for matching scraper output against Staff Profiles.
 */
export function normalizePersonName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Looks like a station code (e.g. AZ02B04, CZ01B10P, ST01).
 */
function looksLikeStationCode(token: string): boolean {
  const clean = token.trim().toUpperCase();
  return /^(AZ|CZ|ST)\d{2}/i.test(clean);
}

/**
 * Splits a single line by delimiter (tab or comma), respecting RFC-4180 quotes
 * for CSV fields such as `"Last, First"` and preserving empty columns.
 */
function splitDelimitedLine(line: string, delimiter: "\t" | ","): string[] {
  if (delimiter === "\t") {
    return line.split("\t").map((c) => c.trim().replace(/^"(.*)"$/, "$1").trim());
  }
  const cols: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cols.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cols.push(current.trim());
  return cols;
}

/**
 * Normalizes a header cell label for matching exported CSV / spreadsheet columns.
 */
function normalizeHeaderLabel(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, " ");
}

const USER_HEADER_NAMES = new Set([
  "user name",
  "username",
  "name",
  "user",
  "staff",
  "picker",
  "employee",
]);
const STATION_HEADER_NAMES = new Set([
  "station",
  "new station",
  "current station",
]);
const AREA_HEADER_NAMES = new Set(["area", "chamber", "zone"]);

/**
 * Parses any of:
 * - Exported CSV/TSV table with a header row containing `User name` and `Station`
 *   (e.g. `User name, Zone activity, Zone inactivity, Station, Status, Duration, UPH, Avg. pick time, Units completed, , Area`)
 * - Google Sheet 3-column format (`username | note | station`)
 * - 2-column format (`username | station` or `Full Name | station` from dashboard scraper)
 * - Swapped 2-column format (`station | Full Name` or `station | username`)
 *
 * When `options.members` is provided, Full Name rows resolve to the matching `username`.
 * When `options.decoratedByBase` is provided, bare station codes (e.g. `CZ02B04`) restore
 * their known `(Left)` / `P` suffix (e.g. `CZ02B04 (Left)`, `AZ02B10P`).
 * When `options.chamberName` is provided and an `Area` column is present, rows for a
 * different area (e.g. `Chill pick` when viewing `Ambient`) are skipped cleanly.
 */
export function parseGoogleSheetStations(
  text: string,
  options?: StationPasteOptions
): StationPasteResult {
  const rows: ParsedStationRow[] = [];
  const skippedBlankStations: string[] = [];
  let skippedOtherArea = 0;
  const unmatchedNames: string[] = [];
  const invalidLines: { lineNumber: number; raw: string }[] = [];

  const usernameByDisplayName = new Map<string, string>();
  const knownUsernames = new Set<string>();
  for (const m of options?.members ?? []) {
    const u = normalizeUsername(m.username);
    knownUsernames.add(u);
    if (m.displayName) {
      usernameByDisplayName.set(normalizePersonName(m.displayName), u);
    }
  }

  const decoratedByBase = options?.decoratedByBase;
  const chamberFilter = options?.chamberName?.trim().toLowerCase() || null;

  // Strip optional UTF-8 BOM from Excel/web CSV exports
  const cleanedText = text.replace(/^\uFEFF/, "");
  const lines = cleanedText.split(/\r?\n/);

  // Detect header-based CSV/TSV export (e.g. internal dashboard export button)
  let headerLineIndex = -1;
  let headerDelimiter: "\t" | "," = ",";
  let userColIndex = -1;
  let stationColIndex = -1;
  let areaColIndex = -1;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    if (!rawLine.trim()) continue;
    const delimiter: "\t" | "," = rawLine.includes("\t") ? "\t" : ",";
    const cols = splitDelimitedLine(rawLine, delimiter);
    const normalized = cols.map(normalizeHeaderLabel);
    const uIdx = normalized.findIndex((h) => USER_HEADER_NAMES.has(h));
    const sIdx = normalized.findIndex((h) => STATION_HEADER_NAMES.has(h));
    if (uIdx !== -1 && sIdx !== -1 && cols.length >= 2) {
      headerLineIndex = i;
      headerDelimiter = delimiter;
      userColIndex = uIdx;
      stationColIndex = sIdx;
      areaColIndex = normalized.findIndex((h) => AREA_HEADER_NAMES.has(h));
    }
    // Only inspect the first non-empty line as a potential header
    break;
  }

  for (let i = 0; i < lines.length; i++) {
    if (i === headerLineIndex) continue;
    const rawLine = lines[i];
    if (!rawLine.trim()) continue;

    let rawIdentifier = "";
    let note: string | null = null;
    let rawStation = "";

    if (headerLineIndex !== -1) {
      const cols = splitDelimitedLine(rawLine, headerDelimiter);
      rawIdentifier = cols[userColIndex] ?? "";
      rawStation = cols[stationColIndex] ?? "";

      // Skip rows from a different area/chamber when the CSV includes an Area column
      if (areaColIndex !== -1 && chamberFilter) {
        const areaVal = (cols[areaColIndex] ?? "").trim().toLowerCase();
        if (areaVal && !areaVal.includes(chamberFilter)) {
          skippedOtherArea++;
          continue;
        }
      }
    } else {
      // Preserve empty columns when tab-separated (critical for blank col 1 or col 2!)
      const delimiter: "\t" | "," = rawLine.includes("\t") ? "\t" : ",";
      const cols = splitDelimitedLine(rawLine, delimiter);

      rawIdentifier = cols[0] ?? "";

      if (cols.length >= 3) {
        note = cols[1] || null;
        rawStation = cols.slice(2).find((c) => c.length > 0) ?? "";
      } else if (cols.length === 2) {
        // Auto-detect swapped `Station | Name` paste
        if (looksLikeStationCode(cols[0]) && !looksLikeStationCode(cols[1])) {
          rawStation = cols[0] ?? "";
          rawIdentifier = cols[1] ?? "";
        } else {
          rawStation = cols[1] ?? "";
        }
      } else {
        invalidLines.push({ lineNumber: i + 1, raw: rawLine.trim() });
        continue;
      }
    }

    // Empty identifier means unmanned station -> skip cleanly
    if (!rawIdentifier) {
      if (rawStation) skippedBlankStations.push(rawStation);
      continue;
    }

    // Empty station in header-based CSV export -> skip cleanly
    if (!rawStation) {
      if (headerLineIndex !== -1) {
        skippedBlankStations.push(rawIdentifier);
        continue;
      }
      invalidLines.push({ lineNumber: i + 1, raw: rawLine.trim() });
      continue;
    }

    let resolvedUsername: string | null = null;
    const candidateUpper = normalizeUsername(rawIdentifier);
    if (knownUsernames.has(candidateUpper)) {
      resolvedUsername = candidateUpper;
    } else if (options?.members) {
      const byName = usernameByDisplayName.get(normalizePersonName(rawIdentifier));
      if (byName) {
        resolvedUsername = byName;
      } else if (isValidUsername(candidateUpper)) {
        // Still allow valid username format even if not in current members list
        resolvedUsername = candidateUpper;
      } else {
        unmatchedNames.push(rawIdentifier.trim());
        continue;
      }
    } else if (isValidUsername(candidateUpper)) {
      resolvedUsername = candidateUpper;
    } else {
      invalidLines.push({ lineNumber: i + 1, raw: rawLine.trim() });
      continue;
    }

    const baseMeta = parseStationCodeMeta(rawStation);
    let finalStation = rawStation;

    // If scraper stripped (Left) or P, restore known decoration (e.g. CZ02B04 -> CZ02B04 (Left))
    if (!baseMeta.isPlatform && !baseMeta.side && decoratedByBase) {
      const decorated = decoratedByBase.get(baseMeta.baseStation);
      if (decorated) {
        finalStation = decorated;
      }
    }

    const { baseStation, chamberHint, aisle, isPlatform, side } = parseStationCodeMeta(finalStation);
    rows.push({
      lineNumber: i + 1,
      username: resolvedUsername,
      note,
      station: finalStation,
      baseStation,
      chamberHint,
      aisle,
      isPlatform,
      side,
    });
  }

  return { rows, skippedBlankStations, skippedOtherArea, unmatchedNames, invalidLines };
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

const STATION_DECORATION_STORAGE_KEY = "bp_station_decorations_v1";

/**
 * Builds a `baseStation -> decoratedStation` map (e.g. `CZ02B04 -> CZ02B04 (Left)`,
 * `AZ02B10 -> AZ02B10P`) from current shift stations + persisted localStorage history.
 */
export function buildDecoratedStationMap(
  stations: (string | null | undefined)[]
): Map<string, string> {
  const map = new Map<string, string>();
  try {
    if (typeof window !== "undefined") {
      const raw = window.localStorage.getItem(STATION_DECORATION_STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as Record<string, string>;
        for (const [k, v] of Object.entries(saved)) {
          map.set(k, v);
        }
      }
    }
  } catch {
    // ignore storage errors
  }

  let changed = false;
  for (const st of stations) {
    if (!st) continue;
    const meta = parseStationCodeMeta(st);
    if (meta.isPlatform || meta.side) {
      if (map.get(meta.baseStation) !== st.trim()) {
        map.set(meta.baseStation, st.trim());
        changed = true;
      }
    }
  }

  if (changed && typeof window !== "undefined") {
    try {
      window.localStorage.setItem(
        STATION_DECORATION_STORAGE_KEY,
        JSON.stringify(Object.fromEntries(map.entries()))
      );
    } catch {
      // ignore storage errors
    }
  }

  return map;
}
