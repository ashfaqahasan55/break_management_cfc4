import { describe, expect, it } from "vitest";
import { parsePasteInput } from "../paste-parser";

describe("parsePasteInput", () => {
  it("parses plain lines, skips header, normalises case, and flags new vs existing", () => {
    const result = parsePasteInput({
      text: "username\ntest001\nTEST002\nTest003\nTEST001",
      defaultShiftType: "6pm",
      existingUsernames: new Set(["TEST001"]),
      onShiftUsernames: new Set(["TEST002"]),
      autoCreateEmployees: true,
    });

    expect(result.rows).toHaveLength(4);
    expect(result.rows[0].status).toBe("ready_existing");
    expect(result.rows[1].status).toBe("duplicate_on_shift");
    expect(result.rows[2].status).toBe("ready_new");
    expect(result.rows[3].status).toBe("duplicate_in_paste");
    expect(result.counts.ready).toBe(2);
    expect(result.counts.readyNew).toBe(1);
    expect(result.counts.readyExisting).toBe(1);
    expect(result.counts.duplicateOnShift).toBe(1);
    expect(result.counts.duplicateInPaste).toBe(1);
  });

  it("supports CSV/TSV with display name and shift type including infill", () => {
    const result = parsePasteInput({
      text: "TEST010,Alex Picker,8pm\nTEST011\tInfill\nTEST012,10PM",
      defaultShiftType: "6pm",
      existingUsernames: new Set(),
      onShiftUsernames: new Set(),
      autoCreateEmployees: true,
    });

    expect(result.rows[0]).toMatchObject({
      username: "TEST010",
      displayName: "Alex Picker",
      shiftType: "8pm",
      status: "ready_new",
    });
    expect(result.rows[1]).toMatchObject({
      username: "TEST011",
      displayName: null,
      shiftType: "infill",
      status: "ready_new",
    });
    expect(result.rows[2]).toMatchObject({
      username: "TEST012",
      shiftType: "10pm",
      status: "ready_new",
    });
  });

  it("parses Google Sheet 3-column paste with blank note, stations, and unmanned rows", () => {
    const result = parsePasteInput({
      text: "KAURA20\t\tAZ02B04 (Left)\na.pillai5\t\tAZ02B05 (Left)\n\t\tAZ02B06P\ns.kaur97\t\tAZ02B10P",
      defaultShiftType: "6pm",
      existingUsernames: new Set(),
      onShiftUsernames: new Set(),
      autoCreateEmployees: true,
    });

    expect(result.rows).toHaveLength(3);
    expect(result.rows[0]).toMatchObject({
      username: "KAURA20",
      station: "AZ02B04 (Left)",
      shiftType: "6pm",
      status: "ready_new",
    });
    expect(result.rows[1]).toMatchObject({
      username: "A.PILLAI5",
      station: "AZ02B05 (Left)",
      status: "ready_new",
    });
    expect(result.rows[2]).toMatchObject({
      username: "S.KAUR97",
      station: "AZ02B10P",
      status: "ready_new",
    });
  });

  it("blocks unknown usernames when autoCreateEmployees is false", () => {
    const result = parsePasteInput({
      text: "TEST099\n!bad!",
      defaultShiftType: "6pm",
      existingUsernames: new Set(["TEST001"]),
      onShiftUsernames: new Set(),
      autoCreateEmployees: false,
    });

    expect(result.rows[0].status).toBe("unknown_blocked");
    expect(result.rows[1].status).toBe("invalid");
    expect(result.counts.unknownBlocked).toBe(1);
    expect(result.counts.invalid).toBe(1);
  });
});
