import { describe, expect, it } from "vitest";
import { computeStationDiff, parseGoogleSheetStations } from "../station-paste-parser";

describe("station-paste-parser (Google Sheet 3-column format)", () => {
  it("parses usernames with dots, skips blank unmanned stations, and extracts AZ aisle meta", () => {
    const sample = [
      "KAURA20\t\tAZ02B04 (Left)",
      "a.pillai5\t\tAZ02B05 (Left)",
      "\t\tAZ02B06P",
      "b.nepali\t\tAZ02B07",
      "m.kaur36\t\tAZ02B08 (Left)",
      "MADUM\t\tAZ02B09 (Left)",
      "s.kaur97\t\tAZ02B10P",
      "s.ogunode\t\tAZ02B11P",
      "\t\tAZ02B12 (Left)",
    ].join("\n");

    const parsed = parseGoogleSheetStations(sample);
    expect(parsed.rows).toHaveLength(7);
    expect(parsed.skippedBlankStations).toEqual(["AZ02B06P", "AZ02B12 (Left)"]);
    expect(parsed.invalidLines).toHaveLength(0);

    expect(parsed.rows[0]).toMatchObject({
      username: "KAURA20",
      station: "AZ02B04 (Left)",
      baseStation: "AZ02B04",
      chamberHint: "Ambient",
      aisle: "02",
      isPlatform: false,
      side: "left",
    });
    expect(parsed.rows[1]).toMatchObject({
      username: "A.PILLAI5",
      station: "AZ02B05 (Left)",
      baseStation: "AZ02B05",
      chamberHint: "Ambient",
      aisle: "02",
      isPlatform: false,
      side: "left",
    });
    expect(parsed.rows[5]).toMatchObject({
      username: "S.KAUR97",
      station: "AZ02B10P",
      baseStation: "AZ02B10",
      isPlatform: true,
      side: null,
    });
  });

  it("treats P (platform) and (Left) decorations as unchanged when comparing base station codes", () => {
    const parsed = parseGoogleSheetStations("KAURA20\t\tAZ02B04\nS.KAUR97\t\tAZ02B10");
    const current = new Map<string, string | null>([
      ["KAURA20", "AZ02B04 (Left)"],
      ["S.KAUR97", "AZ02B10P"],
    ]);

    const diff = computeStationDiff(parsed.rows, current);
    expect(diff.every((d) => d.kind === "unchanged")).toBe(true);
  });

  it("computes station diff separating initial, moved, and unchanged", () => {
    const parsed = parseGoogleSheetStations(
      "KAURA20\t\tAZ02B04 (Left)\nA.PILLAI5\t\tAZ01B02\nB.NEPALI\t\tAZ02B07"
    );
    const current = new Map<string, string | null>([
      ["KAURA20", "AZ02B04 (Left)"],
      ["A.PILLAI5", "AZ02B05 (Left)"],
    ]);

    const diff = computeStationDiff(parsed.rows, current);
    expect(diff.find((d) => d.username === "KAURA20")?.kind).toBe("unchanged");
    expect(diff.find((d) => d.username === "A.PILLAI5")).toMatchObject({
      kind: "moved",
      oldStation: "AZ02B05 (Left)",
      newStation: "AZ01B02",
    });
    expect(diff.find((d) => d.username === "B.NEPALI")?.kind).toBe("initial");
  });

  it("matches Full Name from dashboard scraper and restores P / (Left) decorations", () => {
    const paste = [
      "Name\tStation",
      "Amandeep Kaur\tCZ02B04",
      "S. Kaur\tCZ02B10",
      "Unknown Person\tCZ02B12",
    ].join("\n");

    const parsed = parseGoogleSheetStations(paste, {
      members: [
        { username: "KAURA20", displayName: "Amandeep Kaur" },
        { username: "S.KAUR97", displayName: "S. Kaur" },
      ],
      decoratedByBase: new Map([
        ["CZ02B04", "CZ02B04 (Left)"],
        ["CZ02B10", "CZ02B10P"],
      ]),
    });

    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({
      username: "KAURA20",
      station: "CZ02B04 (Left)",
      baseStation: "CZ02B04",
    });
    expect(parsed.rows[1]).toMatchObject({
      username: "S.KAUR97",
      station: "CZ02B10P",
      baseStation: "CZ02B10",
    });
    expect(parsed.unmatchedNames).toEqual(["Unknown Person"]);
  });

  it("parses exported dashboard TSV with blank column and filters by Area when chamberName is provided", () => {
    const tsv = [
      "User name\tZone activity\tZone inactivity\tStation\tStatus\tDuration\tUPH\tAvg. pick time\tUnits completed\t\tArea",
      "Birendra Nepali\t21773.73\t2871.36\tAZ02B33\tActive\t6875.46\t644.6483016945234\t6.33\t3899\t\tAmbient pick",
      "Peter Brinkman\t18975.47\t5669.62\tAZ01B34\tActive\t1378.94\t580.9185091465733\t7.66\t3062\t\tAmbient pick",
      "Chill Picker\t1000\t200\tCZ01B10\tActive\t500\t400\t8.0\t500\t\tChill pick",
      "No Station\t1000\t200\t\tActive\t500\t400\t8.0\t500\t\tAmbient pick",
    ].join("\n");

    const parsed = parseGoogleSheetStations(tsv, {
      members: [
        { username: "B.NEPALI", displayName: "Birendra Nepali" },
        { username: "P.BRINKMAN", displayName: "Peter Brinkman" },
      ],
      decoratedByBase: new Map([["AZ02B33", "AZ02B33 (Left)"]]),
      chamberName: "Ambient",
    });

    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({
      username: "B.NEPALI",
      station: "AZ02B33 (Left)",
      baseStation: "AZ02B33",
    });
    expect(parsed.rows[1]).toMatchObject({
      username: "P.BRINKMAN",
      station: "AZ01B34",
      baseStation: "AZ01B34",
    });
    expect(parsed.skippedOtherArea).toBe(1);
    expect(parsed.skippedBlankStations).toEqual(["No Station"]);
    expect(parsed.unmatchedNames).toHaveLength(0);
    expect(parsed.invalidLines).toHaveLength(0);
  });

  it("parses exported CSV with UTF-8 BOM, quoted fields, and reordered columns", () => {
    const csv = [
      '\uFEFFStation,"User name",Status,Units completed,,Area',
      'AZ02B50,"Thapa Pun, Saru",Active,"3,439",,Ambient pick',
      'AZ02B48,"Sunday Olusegun",Active,967,,Ambient pick',
    ].join("\r\n");

    const parsed = parseGoogleSheetStations(csv, {
      members: [
        { username: "S.THAPA", displayName: "Thapa Pun, Saru" },
        { username: "S.OLUSEGUN", displayName: "Sunday Olusegun" },
      ],
    });

    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({
      username: "S.THAPA",
      station: "AZ02B50",
    });
    expect(parsed.rows[1]).toMatchObject({
      username: "S.OLUSEGUN",
      station: "AZ02B48",
    });
  });
});
