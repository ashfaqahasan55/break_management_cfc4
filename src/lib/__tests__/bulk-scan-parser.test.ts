import { describe, expect, it } from "vitest";
import { parseBulkScanUsernames } from "../bulk-scan-parser";

describe("parseBulkScanUsernames", () => {
  it("parses single-column pasted usernames and normalizes to uppercase", () => {
    const res = parseBulkScanUsernames("alice01\n  bob_2 \n\nCHARLIE.3\n");
    expect(res.counts).toEqual({ ready: 3, duplicateInPaste: 0, invalid: 0 });
    expect(res.tokens.map((t) => t.username)).toEqual(["ALICE01", "BOB_2", "CHARLIE.3"]);
  });

  it("extracts the first column from tab-separated Google Sheet rows", () => {
    const input = [
      "username\tstation\tstatus",
      "kaura20\tAZ02B04 (Left)\tOut",
      "smithj1\tAZ02B05\tOut",
      "\tAZ02B06P\tUnmanned",
    ].join("\n");

    const res = parseBulkScanUsernames(input);
    expect(res.counts).toEqual({ ready: 2, duplicateInPaste: 0, invalid: 0 });
    expect(res.tokens.map((t) => t.username)).toEqual(["KAURA20", "SMITHJ1"]);
  });

  it("supports comma- and semicolon-separated rows and strips quotes", () => {
    const input = `"alice01",21:00\nbob02;21:40\n`;
    const res = parseBulkScanUsernames(input);
    expect(res.counts).toEqual({ ready: 2, duplicateInPaste: 0, invalid: 0 });
    expect(res.tokens.map((t) => t.username)).toEqual(["ALICE01", "BOB02"]);
  });

  it("marks duplicates within the same paste and preserves first occurrence", () => {
    const res = parseBulkScanUsernames("alice01\nbob02\nALICE01\n");
    expect(res.counts).toEqual({ ready: 2, duplicateInPaste: 1, invalid: 0 });
    expect(res.tokens[2].status).toBe("duplicate_in_paste");
  });

  it("flags invalid tokens", () => {
    const res = parseBulkScanUsernames("alice01\n?\na\nvalid-user\n");
    expect(res.counts).toEqual({ ready: 2, duplicateInPaste: 0, invalid: 2 });
    expect(res.tokens.filter((t) => t.status === "invalid").map((t) => t.raw)).toEqual(["?", "a"]);
  });

  it("returns empty results for blank input", () => {
    const res = parseBulkScanUsernames("   \n\t\n  ");
    expect(res.tokens).toEqual([]);
    expect(res.counts).toEqual({ ready: 0, duplicateInPaste: 0, invalid: 0 });
  });
});
