import { isValidUsername, normalizeUsername } from "./paste-parser";

const HEADER_WORDS = new Set([
  "username",
  "user",
  "id",
  "badge",
  "staff",
  "employee",
  "employee_id",
  "login",
  "name",
]);

export type BulkScanTokenStatus = "ready" | "duplicate_in_paste" | "invalid";

export interface ParsedBulkScanToken {
  lineNumber: number;
  raw: string;
  username: string;
  status: BulkScanTokenStatus;
  reason?: string;
}

export interface ParseBulkScanResult {
  tokens: ParsedBulkScanToken[];
  counts: {
    ready: number;
    duplicateInPaste: number;
    invalid: number;
  };
}

function extractFirstColumn(line: string): string {
  if (line.includes("\t")) return line.split("\t")[0] ?? "";
  if (line.includes(",")) return line.split(",")[0] ?? "";
  if (line.includes(";")) return line.split(";")[0] ?? "";
  return line;
}

/**
 * Parses pasted usernames from a legacy Google Sheet (single column, multi-column TSV,
 * or CSV/semicolon-separated list). Deduplicates repeats within the same paste,
 * skips blank lines and obvious header rows, and validates username format.
 */
export function parseBulkScanUsernames(text: string): ParseBulkScanResult {
  const seen = new Set<string>();
  const tokens: ParsedBulkScanToken[] = [];
  const rawLines = text.split(/\r?\n/);

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    if (!rawLine.trim()) continue;

    const firstCol = extractFirstColumn(rawLine).trim();
    if (!firstCol) continue;

    const cleanedFirst = firstCol.replace(/^["']|["']$/g, "").trim();
    if (tokens.length === 0 && HEADER_WORDS.has(cleanedFirst.toLowerCase())) {
      continue;
    }

    const username = normalizeUsername(firstCol);

    if (!isValidUsername(username)) {
      tokens.push({
        lineNumber: i + 1,
        raw: rawLine.trim(),
        username,
        status: "invalid",
        reason: "Use 2–32 letters, numbers, '.', '_' or '-'.",
      });
      continue;
    }

    if (seen.has(username)) {
      tokens.push({
        lineNumber: i + 1,
        raw: rawLine.trim(),
        username,
        status: "duplicate_in_paste",
        reason: "Repeated in this paste.",
      });
      continue;
    }

    seen.add(username);
    tokens.push({
      lineNumber: i + 1,
      raw: rawLine.trim(),
      username,
      status: "ready",
    });
  }

  let ready = 0;
  let duplicateInPaste = 0;
  let invalid = 0;
  for (const t of tokens) {
    if (t.status === "ready") ready += 1;
    else if (t.status === "duplicate_in_paste") duplicateInPaste += 1;
    else if (t.status === "invalid") invalid += 1;
  }

  return {
    tokens,
    counts: { ready, duplicateInPaste, invalid },
  };
}
