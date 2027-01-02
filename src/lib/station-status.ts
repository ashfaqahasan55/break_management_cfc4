import { parseStationCodeMeta } from "./station-paste-parser";
import type { ChamberFloorConfig, Station } from "./types";

export type StationHealthCategory = "ok" | "disabled" | "out_of_order";

export interface ParsedStationStatusRow {
  station_code: string;
  base_code: string;
  chamber: "Ambient" | "Chill" | null;
  aisle: string;
  station_number: number;
  side: "left" | "right" | null;
  is_platform: boolean;
  status: string;
  note: string | null;
  scanner_type: string | null;
}

export interface StationStatusParseResult {
  ambient: ParsedStationStatusRow[];
  chill: ParsedStationStatusRow[];
  all: ParsedStationStatusRow[];
  skippedLines: number;
}

/**
 * Classifies a raw station status string from the Google Sheet:
 * - Only "OK" (case-insensitive) means operational.
 * - "Disabled" (case-insensitive) means disabled / hidden from floor layout.
 * - Anything else (Gui Issue, Grid/Dash/Bot, Robotic, Audit, Scanner Issue, etc.)
 *   means out of order.
 */
export function classifyStationStatus(rawStatus: string | null | undefined): StationHealthCategory {
  const s = (rawStatus ?? "").trim().toLowerCase();
  if (s === "ok") return "ok";
  if (s === "disabled") return "disabled";
  return "out_of_order";
}

/**
 * Returns true if the station's note mentions MK2 (previous-gen slow scanner).
 */
export function isMk2Station(station: Pick<Station, "note" | "scanner_type">): boolean {
  const combined = `${station.note ?? ""} ${station.scanner_type ?? ""}`.toLowerCase();
  return /\bmk\s*2\b/.test(combined);
}

/**
 * Parses the numeric station index from a base code like `AZ02B04` -> `4`, `CZ01B96` -> `96`.
 */
export function extractStationNumber(baseCode: string): number {
  const match = /B(\d+)/i.exec(baseCode.trim());
  return match ? Number.parseInt(match[1], 10) : 0;
}

/**
 * Splits a single CSV or TSV line respecting RFC-4180 double quotes.
 */
function splitLine(line: string, delimiter: "\t" | ","): string[] {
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
 * Matches a warehouse station code such as:
 *   AZ02B04 (Left), AZ02B06P, CZ01B17P (Left), CZ02B23P
 */
const STATION_CODE_RE = /^(AZ|CZ)\d{2}B\d+P?(?:\s*\((?:Left|Right)\))?$/i;

function buildRow(
  rawCode: string,
  rawStatus: string,
  rawNote: string,
  rawScannerType: string,
  chamberOverride?: "Ambient" | "Chill" | null
): ParsedStationStatusRow | null {
  const code = rawCode.trim();
  if (!STATION_CODE_RE.test(code)) return null;

  const meta = parseStationCodeMeta(code);
  const chamber = chamberOverride ?? meta.chamberHint;
  const station_number = extractStationNumber(meta.baseStation);
  // Chill has a single physical aisle, even if the sheet has a typo like CZ02B23P
  const aisle = chamber === "Chill" ? "01" : meta.aisle ?? "01";
  const status = rawStatus.trim() || "OK";
  const note = rawNote.trim() || null;
  const scanner_type = rawScannerType.trim() || null;

  return {
    station_code: code,
    base_code: meta.baseStation,
    chamber,
    aisle,
    station_number,
    side: meta.side,
    is_platform: meta.isPlatform,
    status,
    note,
    scanner_type,
  };
}

/**
 * Parses either:
 * 1) The full side-by-side Google Sheet CSV export (`statoins status - Sheet1.csv`)
 *    where columns 0-3 are Chill Pick and columns 4-6 are Ambient Pick, OR
 * 2) A single-chamber copy-paste (`Station | Status | Note [| ScannerType]`).
 */
export function parseStationStatusSheet(
  text: string,
  fallbackChamber?: "Ambient" | "Chill" | null
): StationStatusParseResult {
  const cleaned = text.replace(/^\uFEFF/, "");
  const lines = cleaned.split(/\r?\n/);

  const ambientMap = new Map<string, ParsedStationStatusRow>();
  const chillMap = new Map<string, ParsedStationStatusRow>();
  let skippedLines = 0;

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;
    const delimiter: "\t" | "," = rawLine.includes("\t") ? "\t" : ",";
    const cols = splitLine(rawLine, delimiter);

    let matchedAny = false;

    // Check left block (cols 0..3) — used for both single-chamber pastes and Chill Pick in full CSV
    if (cols[0] && STATION_CODE_RE.test(cols[0].trim())) {
      const meta = parseStationCodeMeta(cols[0].trim());
      const rowChamber = meta.chamberHint ?? fallbackChamber ?? null;
      const row = buildRow(
        cols[0],
        cols[1] ?? "",
        cols[2] ?? "",
        cols[3] ?? "",
        rowChamber
      );
      if (row) {
        matchedAny = true;
        if (row.chamber === "Ambient") {
          ambientMap.set(row.base_code, row);
        } else if (row.chamber === "Chill") {
          chillMap.set(row.base_code, row);
        }
      }
    }

    // Check right block (cols 4..6) — Ambient Pick in side-by-side Google Sheet CSV
    if (cols.length >= 5 && cols[4] && STATION_CODE_RE.test(cols[4].trim())) {
      const row = buildRow(
        cols[4],
        cols[5] ?? "",
        cols[6] ?? "",
        cols[7] ?? "",
        "Ambient"
      );
      if (row) {
        matchedAny = true;
        ambientMap.set(row.base_code, row);
      }
    }

    if (!matchedAny) {
      skippedLines++;
    }
  }

  const ambient = [...ambientMap.values()].sort(
    (a, b) => a.aisle.localeCompare(b.aisle) || a.station_number - b.station_number
  );
  const chill = [...chillMap.values()].sort(
    (a, b) => a.aisle.localeCompare(b.aisle) || a.station_number - b.station_number
  );

  return {
    ambient,
    chill,
    all: [...ambient, ...chill],
    skippedLines,
  };
}

export interface AisleRowPair {
  rowIndex: number;
  left: Station | null;
  right: Station | null;
  even: Station | null; // Kept for convenience/backward compatibility
  odd: Station | null;
}

export interface AisleLayoutGroup {
  aisle: string;
  label: string;
  rows: AisleRowPair[];
  totalCount: number;
  leftLabel: string;
  rightLabel: string;
  swapped: boolean;
}

export const DEFAULT_FLOOR_CONFIG: ChamberFloorConfig = {
  order_direction: "desc",
  swap_columns: false,
};

/**
 * Returns effective sort number for a station (uses admin `layout_order` override if set).
 */
function effectiveOrder(s: Station): number {
  return typeof s.layout_order === "number" && Number.isFinite(s.layout_order)
    ? s.layout_order
    : s.station_number;
}

/**
 * Groups a chamber's stations into physical aisle layouts:
 * - Default bird's-eye view: HIGHER station numbers at the TOP (`order_direction: "desc"`).
 * - Ambient: Aisle 02 first, then Aisle 01 (or custom `config.aisle_order`).
 * - Chill: Single aisle (01).
 * - Within each aisle: 2 columns — EVENS on the left, ODDS on the right
 *   (unless swapped via `config.swap_columns` / `config.aisle_swap_columns`,
 *   or overridden per station via `station.layout_column`).
 */
export function buildAisleFloorLayout(
  stations: Station[],
  chamberName: string | null | undefined,
  options?: { includeDisabled?: boolean; config?: Partial<ChamberFloorConfig> }
): AisleLayoutGroup[] {
  const isChill = (chamberName ?? "").trim().toLowerCase().includes("chill");
  const includeDisabled = options?.includeDisabled ?? false;
  const orderDirection = options?.config?.order_direction ?? DEFAULT_FLOOR_CONFIG.order_direction;
  const globalSwap = options?.config?.swap_columns ?? false;
  const aisleSwapMap = options?.config?.aisle_swap_columns ?? {};
  const customAisleOrder = options?.config?.aisle_order;

  const visible = includeDisabled
    ? stations
    : stations.filter((s) => classifyStationStatus(s.status) !== "disabled");

  const byAisle = new Map<string, Station[]>();
  for (const st of visible) {
    // Normalize aisle key so "2" and "02" always group together under "02"
    const rawAisle = isChill ? "01" : (st.aisle || "01").trim();
    const aisleNum = Number.parseInt(rawAisle, 10);
    const aisleKey = Number.isFinite(aisleNum) ? String(aisleNum).padStart(2, "0") : rawAisle;
    const list = byAisle.get(aisleKey) ?? [];
    list.push(st);
    byAisle.set(aisleKey, list);
  }

  // Order Ambient aisles using custom aisle_order if provided, otherwise 02 then 01 (numeric desc)
  const aisleKeys = [...byAisle.keys()].sort((a, b) => {
    if (customAisleOrder && customAisleOrder.length > 0) {
      const ia = customAisleOrder.indexOf(a);
      const ib = customAisleOrder.indexOf(b);
      if (ia !== -1 || ib !== -1) {
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      }
    }
    const na = Number.parseInt(a, 10) || 0;
    const nb = Number.parseInt(b, 10) || 0;
    return nb - na;
  });

  return aisleKeys.map((aisle) => {
    const swapped = aisle in aisleSwapMap ? Boolean(aisleSwapMap[aisle]) : globalSwap;
    const list = (byAisle.get(aisle) ?? []).sort((a, b) => {
      const diff = effectiveOrder(a) - effectiveOrder(b);
      if (diff !== 0) return orderDirection === "desc" ? -diff : diff;
      return a.base_code.localeCompare(b.base_code);
    });

    const leftItems: Station[] = [];
    const rightItems: Station[] = [];

    for (const s of list) {
      if (s.layout_column === "left") {
        leftItems.push(s);
      } else if (s.layout_column === "right") {
        rightItems.push(s);
      } else {
        const isEven = s.station_number % 2 === 0;
        const goesLeft = swapped ? !isEven : isEven;
        if (goesLeft) leftItems.push(s);
        else rightItems.push(s);
      }
    }

    // Group into paired rows by floor bucket so opposite stations line up cleanly
    const rowMap = new Map<number, AisleRowPair>();
    const getBucket = (s: Station) => Math.floor(Math.max(0, effectiveOrder(s) - 1) / 2);

    const place = (s: Station, side: "left" | "right") => {
      let bucket = getBucket(s);
      // If a manual override puts two stations in the exact same bucket+side, bump cleanly
      while (rowMap.get(bucket)?.[side] != null) {
        bucket += 1;
      }
      const existing = rowMap.get(bucket) ?? {
        rowIndex: bucket,
        left: null,
        right: null,
        even: null,
        odd: null,
      };
      existing[side] = s;
      if (s.station_number % 2 === 0) existing.even = s;
      else existing.odd = s;
      rowMap.set(bucket, existing);
    };

    for (const s of leftItems) place(s, "left");
    for (const s of rightItems) place(s, "right");

    const rows = [...rowMap.values()].sort((a, b) =>
      orderDirection === "desc" ? b.rowIndex - a.rowIndex : a.rowIndex - b.rowIndex
    );
    const aisleNum = Number.parseInt(aisle, 10);
    const label = Number.isFinite(aisleNum) ? `Aisle ${aisleNum}` : `Aisle ${aisle}`;

    return {
      aisle,
      label,
      rows,
      totalCount: list.length,
      leftLabel: swapped ? "Odds (Left)" : "Evens (Left)",
      rightLabel: swapped ? "Evens (Right)" : "Odds (Right)",
      swapped,
    };
  });
}
