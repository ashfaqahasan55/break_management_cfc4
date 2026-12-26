import { isValidUsername, normalizeUsername } from "./paste-parser";
import type { Employee } from "./types";

export type RosterNameRowStatus =
  | "ready_update"
  | "unchanged"
  | "ready_new"
  | "missing_barcode"
  | "duplicate_in_paste"
  | "invalid";

export interface ParsedRosterNameRow {
  lineNumber: number;
  raw: string;
  displayName: string;
  username: string | null;
  expectedStart: string | null;
  expectedEnd: string | null;
  existingEmployee: Employee | null;
  suggestedMatches: Employee[];
  status: RosterNameRowStatus;
  reason?: string;
}

export interface ParseRosterNameResult {
  rows: ParsedRosterNameRow[];
  counts: {
    readyUpdate: number;
    unchanged: number;
    readyNew: number;
    missingBarcode: number;
    duplicateInPaste: number;
    invalid: number;
  };
}

const MISSING_BARCODE_TOKENS = new Set([
  "",
  "roster name",
  "roster",
  "n/a",
  "na",
  "-",
  "—",
  "none",
  "unknown",
]);

function splitRow(line: string): string[] {
  if (line.includes("\t")) return line.split("\t").map((s) => s.trim());
  if (line.includes(",")) return line.split(",").map((s) => s.trim());
  if (line.includes(";")) return line.split(";").map((s) => s.trim());
  return [line.trim()];
}

function cleanCell(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/^["']|["']$/g, "").trim();
}

function isHeaderOrBannerLine(cols: string[]): boolean {
  const c0 = cleanCell(cols[0]).toLowerCase();
  const c1 = cleanCell(cols[1]).toLowerCase();

  if (c0.startsWith("ps rostered") || c0.startsWith("(working/")) {
    return true;
  }

  if (
    (c0 === "name" || c0 === "full name" || c0 === "staff name" || c0 === "employee name") &&
    (c1 === "" || c1 === "barcode" || c1 === "username" || c1 === "user" || c1 === "id" || c1 === "login")
  ) {
    return true;
  }

  if (
    (c0 === "barcode" || c0 === "username") &&
    (c1 === "name" || c1 === "display name" || c1 === "full name")
  ) {
    return true;
  }

  return false;
}

/**
 * Suggests existing employees whose username matches the `f.lastname` or `lastnamef`
 * naming conventions for rows where the sheet has "Roster Name" instead of a barcode.
 */
export function findSuggestedEmployees(
  fullName: string,
  existingEmployees: Employee[]
): Employee[] {
  const tokens = fullName
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length < 2) return [];

  const firstInitial = tokens[0][0];
  const lastName = tokens[tokens.length - 1];
  const lastUpper = lastName.toUpperCase();
  const firstUpper = firstInitial.toUpperCase();

  const dotPattern = new RegExp(`^${escapeRegex(firstUpper)}\\.${escapeRegex(lastUpper)}\\d*$`);
  const compactPattern = new RegExp(`^${escapeRegex(lastUpper)}${escapeRegex(firstUpper)}\\d*$`);

  return existingEmployees.filter((emp) => {
    const u = normalizeUsername(emp.username);
    return dotPattern.test(u) || compactPattern.test(u);
  });
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Parses a pasted company Google Sheet roster table:
 *   Name | Barcode | Expected Start | Expected End
 * Also supports 2-column `Name | Barcode` or swapped `Barcode | Name` pastes.
 */
export function parseRosterNamePaste(
  text: string,
  existingEmployees: Employee[]
): ParseRosterNameResult {
  const existingByUsername = new Map<string, Employee>();
  for (const emp of existingEmployees) {
    existingByUsername.set(normalizeUsername(emp.username), emp);
  }

  const seenUsernames = new Set<string>();
  const rows: ParsedRosterNameRow[] = [];
  const rawLines = text.split(/\r?\n/);

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const cols = splitRow(trimmed);
    if (isHeaderOrBannerLine(cols)) continue;

    const col0 = cleanCell(cols[0]);
    const col1 = cleanCell(cols[1]);
    const col2 = cleanCell(cols[2]) || null;
    const col3 = cleanCell(cols[3]) || null;

    if (!col0 && !col1) continue;

    // Auto-detect swapped `Barcode | Name` if col0 is a single-token username and col1 has spaces
    const col0AsUser = normalizeUsername(col0);
    const isSwapped =
      !col0.includes(" ") &&
      isValidUsername(col0AsUser) &&
      col1.includes(" ") &&
      !MISSING_BARCODE_TOKENS.has(col1.toLowerCase());

    const displayName = isSwapped ? col1 : col0;
    const rawBarcode = isSwapped ? col0 : col1;

    if (!displayName) {
      rows.push({
        lineNumber: i + 1,
        raw: trimmed,
        displayName: "",
        username: null,
        expectedStart: col2,
        expectedEnd: col3,
        existingEmployee: null,
        suggestedMatches: [],
        status: "invalid",
        reason: "Missing name",
      });
      continue;
    }

    if (MISSING_BARCODE_TOKENS.has(rawBarcode.toLowerCase())) {
      const suggestedMatches = findSuggestedEmployees(displayName, existingEmployees);
      rows.push({
        lineNumber: i + 1,
        raw: trimmed,
        displayName,
        username: null,
        expectedStart: col2,
        expectedEnd: col3,
        existingEmployee: null,
        suggestedMatches,
        status: "missing_barcode",
        reason: rawBarcode ? `Barcode is "${rawBarcode}"` : "Missing barcode",
      });
      continue;
    }

    const username = normalizeUsername(rawBarcode);
    if (!isValidUsername(username)) {
      rows.push({
        lineNumber: i + 1,
        raw: trimmed,
        displayName,
        username: null,
        expectedStart: col2,
        expectedEnd: col3,
        existingEmployee: null,
        suggestedMatches: [],
        status: "invalid",
        reason: `Invalid barcode "${rawBarcode}"`,
      });
      continue;
    }

    if (seenUsernames.has(username)) {
      rows.push({
        lineNumber: i + 1,
        raw: trimmed,
        displayName,
        username,
        expectedStart: col2,
        expectedEnd: col3,
        existingEmployee: existingByUsername.get(username) ?? null,
        suggestedMatches: [],
        status: "duplicate_in_paste",
        reason: "Duplicate barcode in paste",
      });
      continue;
    }
    seenUsernames.add(username);

    const existing = existingByUsername.get(username) ?? null;
    if (existing) {
      const currentName = (existing.display_name ?? "").trim();
      if (currentName === displayName) {
        rows.push({
          lineNumber: i + 1,
          raw: trimmed,
          displayName,
          username,
          expectedStart: col2,
          expectedEnd: col3,
          existingEmployee: existing,
          suggestedMatches: [],
          status: "unchanged",
        });
      } else {
        rows.push({
          lineNumber: i + 1,
          raw: trimmed,
          displayName,
          username,
          expectedStart: col2,
          expectedEnd: col3,
          existingEmployee: existing,
          suggestedMatches: [],
          status: "ready_update",
        });
      }
    } else {
      rows.push({
        lineNumber: i + 1,
        raw: trimmed,
        displayName,
        username,
        expectedStart: col2,
        expectedEnd: col3,
        existingEmployee: null,
        suggestedMatches: [],
        status: "ready_new",
      });
    }
  }

  const counts = {
    readyUpdate: rows.filter((r) => r.status === "ready_update").length,
    unchanged: rows.filter((r) => r.status === "unchanged").length,
    readyNew: rows.filter((r) => r.status === "ready_new").length,
    missingBarcode: rows.filter((r) => r.status === "missing_barcode").length,
    duplicateInPaste: rows.filter((r) => r.status === "duplicate_in_paste").length,
    invalid: rows.filter((r) => r.status === "invalid").length,
  };

  return { rows, counts };
}
