import { describe, expect, it } from "vitest";
import { parseRosterNamePaste } from "../roster-name-parser";
import type { Employee } from "../types";

const makeEmp = (username: string, display_name: string | null = null): Employee => ({
  id: `id-${username}`,
  username,
  display_name,
  home_chamber_id: "ch-1",
  active: true,
  created_at: "2026-01-01T00:00:00Z",
});

describe("parseRosterNamePaste", () => {
  it("parses the 4-column company Google Sheet format and handles Roster Name rows", () => {
    const existing = [
      makeEmp("KAURA20", null),
      makeEmp("A.PILLAI5", "Anil Pillai"),
      makeEmp("A.OWOLABI", null),
      makeEmp("M.DURA-RAY", "Old Name"),
    ];

    const paste = [
      "PS rostered but not scanned in",
      "(Working/OT/Business)",
      "Name\tBarcode\tExpected Start\tExpected End",
      "Amandeep Kaur\tKAURA20\t6:00 pm\t6:00 am",
      "Anil Pillai\ta.pillai5\t9:00 pm\t4:30 am",
      "Ademola Owolabi\tRoster Name\t6:00 pm\t6:00 am",
      "Makaila Dura-ray\tm.dura-ray\t6:00 pm\t6:00 am",
      "Birendra Nepali\tb.nepali\t6:00 pm\t6:00 am",
    ].join("\n");

    const res = parseRosterNamePaste(paste, existing);

    expect(res.counts).toEqual({
      readyUpdate: 2,
      unchanged: 1,
      readyNew: 1,
      missingBarcode: 1,
      duplicateInPaste: 0,
      invalid: 0,
    });

    expect(res.rows[0]).toMatchObject({
      username: "KAURA20",
      displayName: "Amandeep Kaur",
      expectedStart: "6:00 pm",
      expectedEnd: "6:00 am",
      status: "ready_update",
    });

    expect(res.rows[1]).toMatchObject({
      username: "A.PILLAI5",
      displayName: "Anil Pillai",
      status: "unchanged",
    });

    expect(res.rows[2]).toMatchObject({
      username: null,
      displayName: "Ademola Owolabi",
      status: "missing_barcode",
    });
    expect(res.rows[2].suggestedMatches.map((m) => m.username)).toEqual(["A.OWOLABI"]);

    expect(res.rows[3]).toMatchObject({
      username: "M.DURA-RAY",
      displayName: "Makaila Dura-ray",
      status: "ready_update",
    });

    expect(res.rows[4]).toMatchObject({
      username: "B.NEPALI",
      displayName: "Birendra Nepali",
      status: "ready_new",
    });
  });

  it("auto-detects swapped Barcode | Name columns and flags duplicates", () => {
    const existing = [makeEmp("MADUM", null)];
    const paste = [
      "MADUM\tMarvin Madu",
      "madum\tMarvin Madu",
    ].join("\n");

    const res = parseRosterNamePaste(paste, existing);
    expect(res.counts.readyUpdate).toBe(1);
    expect(res.counts.duplicateInPaste).toBe(1);
    expect(res.rows[0].username).toBe("MADUM");
    expect(res.rows[0].displayName).toBe("Marvin Madu");
  });
});
