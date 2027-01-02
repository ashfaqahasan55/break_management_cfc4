import { describe, expect, it } from "vitest";
import {
  buildAisleFloorLayout,
  classifyStationStatus,
  extractStationNumber,
  isMk2Station,
  parseStationStatusSheet,
} from "../station-status";
import type { Station } from "../types";

function makeStation(overrides: Partial<Station>): Station {
  return {
    id: overrides.base_code ?? "id",
    chamber_id: "ch1",
    station_code: overrides.station_code ?? "AZ02B04 (Left)",
    base_code: overrides.base_code ?? "AZ02B04",
    aisle: overrides.aisle ?? "02",
    station_number: overrides.station_number ?? 4,
    side: overrides.side ?? "left",
    is_platform: overrides.is_platform ?? false,
    status: overrides.status ?? "OK",
    note: overrides.note ?? null,
    scanner_type: overrides.scanner_type ?? null,
    updated_at: "2027-01-02T00:00:00Z",
    updated_by: null,
  };
}

describe("station-status helpers", () => {
  it("classifies only OK as ok, Disabled as disabled, everything else as out_of_order", () => {
    expect(classifyStationStatus("OK")).toBe("ok");
    expect(classifyStationStatus(" ok ")).toBe("ok");
    expect(classifyStationStatus("Disabled")).toBe("disabled");
    expect(classifyStationStatus("Gui Issue")).toBe("out_of_order");
    expect(classifyStationStatus("Grid/Dash/Bot")).toBe("out_of_order");
    expect(classifyStationStatus("Robotic")).toBe("out_of_order");
    expect(classifyStationStatus("Audit")).toBe("out_of_order");
    expect(classifyStationStatus("Scanner Issue")).toBe("out_of_order");
  });

  it("detects MK2 slow stations case-insensitively", () => {
    expect(isMk2Station({ note: "MK2", scanner_type: null })).toBe(true);
    expect(isMk2Station({ note: "mk2", scanner_type: null })).toBe(true);
    expect(isMk2Station({ note: "No NUC , NO SCREEN AND MK2 Station", scanner_type: null })).toBe(true);
    expect(isMk2Station({ note: "MR", scanner_type: "MK3" })).toBe(false);
    expect(isMk2Station({ note: null, scanner_type: null })).toBe(false);
  });

  it("extracts station number", () => {
    expect(extractStationNumber("AZ02B04")).toBe(4);
    expect(extractStationNumber("CZ01B96")).toBe(96);
    expect(extractStationNumber("AZ01B27")).toBe(27);
  });

  it("parses side-by-side Google Sheet CSV export (Chill + Ambient)", () => {
    const csv = [
      "Chill Pick,,,,Ambient Pick,,",
      "Total Stations,97,,,Total Stations,131,",
      "Stations Operational,85,Ticket Ref,,Stations Operational,88,Ticket Ref",
      "CZ01B01 (Left),OK,,MK3,Aisle 2,,",
      "CZ01B02P,OK,,MK3,AZ02B01,Disabled,Doesn't exist",
      "CZ02B23P,OK,,MK3,AZ02B06P,OK,MR",
      "CZ01B40 (Left),Robotic,MK2,,AZ02B11P,Gui Issue,",
      'CZ01B38,Disabled,"No NUC , NO SCREEN AND MK2 Station",,AZ01B27,OK,',
    ].join("\n");

    const parsed = parseStationStatusSheet(csv);
    expect(parsed.chill).toHaveLength(5);
    expect(parsed.ambient).toHaveLength(4);

    // Chill typo CZ02B23P is kept under Chill aisle 01
    const cz23 = parsed.chill.find((s) => s.base_code === "CZ02B23");
    expect(cz23?.aisle).toBe("01");
    expect(cz23?.is_platform).toBe(true);
    expect(cz23?.scanner_type).toBe("MK3");

    const az06 = parsed.ambient.find((s) => s.base_code === "AZ02B06");
    expect(az06?.note).toBe("MR");
    expect(az06?.status).toBe("OK");
    expect(az06?.aisle).toBe("02");

    const az27 = parsed.ambient.find((s) => s.base_code === "AZ01B27");
    expect(az27?.aisle).toBe("01");
    expect(az27?.station_number).toBe(27);
  });

  it("parses single-chamber TSV paste from Google Sheet", () => {
    const tsv = [
      "AZ02B04 (Left)\tOK\t",
      "AZ02B06P\tOK\tMR",
      "AZ02B07\tDisabled\tDoesn't exist",
      "AZ02B11P\tGui Issue\t",
      "AZ02B12 (Left)\tGrid/Dash/Bot\t",
    ].join("\n");

    const parsed = parseStationStatusSheet(tsv, "Ambient");
    expect(parsed.ambient).toHaveLength(5);
    expect(parsed.chill).toHaveLength(0);
    expect(parsed.ambient[1].note).toBe("MR");
    expect(parsed.ambient[3].status).toBe("Gui Issue");
  });

  it("builds Ambient floor layout high-to-low (bird's-eye view), Aisle 2 then Aisle 1, evens left & odds right, hiding disabled by default", () => {
    const stations: Station[] = [
      makeStation({ base_code: "AZ02B01", station_code: "AZ02B01", aisle: "02", station_number: 1, status: "Disabled" }),
      makeStation({ base_code: "AZ02B04", station_code: "AZ02B04 (Left)", aisle: "02", station_number: 4, status: "OK" }),
      makeStation({ base_code: "AZ02B10", station_code: "AZ02B10P", aisle: "02", station_number: 10, status: "OK" }),
      makeStation({ base_code: "AZ02B05", station_code: "AZ02B05 (Left)", aisle: "02", station_number: 5, status: "OK" }),
      makeStation({ base_code: "AZ01B27", station_code: "AZ01B27", aisle: "01", station_number: 27, status: "OK" }),
      makeStation({ base_code: "AZ01B28", station_code: "AZ01B28 (Left)", aisle: "01", station_number: 28, status: "OK" }),
    ];

    const layout = buildAisleFloorLayout(stations, "Ambient");
    expect(layout.map((a) => a.aisle)).toEqual(["02", "01"]);
    // Disabled station AZ02B01 is hidden
    expect(layout[0].totalCount).toBe(3);
    // Higher numbers at the top (B10 before B04)
    expect(layout[0].rows[0].left?.base_code).toBe("AZ02B10");
    // Aisle 01 B28 (even) on left, B27 (odd) on right in same row
    expect(layout[1].rows[0].left?.base_code).toBe("AZ01B28");
    expect(layout[1].rows[0].right?.base_code).toBe("AZ01B27");
  });

  it("supports admin floor config: asc direction, swapped columns, aisle_order, and per-station overrides", () => {
    const stations: Station[] = [
      makeStation({ base_code: "AZ02B04", station_code: "AZ02B04", aisle: "02", station_number: 4, status: "OK", layout_column: "right" }),
      makeStation({ base_code: "AZ02B10", station_code: "AZ02B10", aisle: "02", station_number: 10, status: "OK" }),
      makeStation({ base_code: "AZ01B02", station_code: "AZ01B02", aisle: "01", station_number: 2, status: "OK" }),
    ];

    const layout = buildAisleFloorLayout(stations, "Ambient", {
      config: {
        order_direction: "asc",
        swap_columns: true,
        aisle_order: ["01", "02"],
      },
    });
    expect(layout.map((a) => a.aisle)).toEqual(["01", "02"]);
    // Asc puts B04 before B10; forced layout_column='right' overrides even/swap
    expect(layout[1].rows[0].right?.base_code).toBe("AZ02B04");
    expect(layout[1].rows[1].right?.base_code).toBe("AZ02B10");
    expect(layout[1].leftLabel).toBe("Odds (Left)");
  });
});
