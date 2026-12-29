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

  it("parses full Google Sheet rows with station, status, break slot, start time, finish time, and Not Rostered", () => {
    const sample = [
      "\t\tAZ02B04 (Left)\tOK\t4 - 23:00 & 03:00\t\t",
      "d.iyeoluwa\t\tAZ02B05 (Left)\tOK\t5 - 23:40 & 03:40\t18:00\t6:00",
      "j.kinsambwe\t\tAZ02B06P\tOK\t1 - 21:00 & 01:00\t18:00\t6:00",
      "\t\tAZ02B07\tDisabled\t2 - 21:40 & 01:40\t\t",
      "KAURSUK\t\tAZ02B13 (Left)\tOK\t3 - 22:20 & 02:20\t19:00\t6:00",
      "j.dadhwal\t\tAZ02B16 (Left)\tGrid/Dash/Bot\t1 - 21:00 & 01:00\t18:00\t6:00",
      "d.jones36\t\tAZ02B18P\tOK\t3 - 22:20 & 02:20\t20:00\t6:00",
      "i.ayoola\t\tAZ02B21 (Left)\tOK\t1 - 21:00 & 01:00\tNot Rostered\tNot Rostered",
      "early.fin\t\tAZ02B22P\tOK\t2 - 21:40 & 01:40\t18:00\t02:00",
      "typo.nr\t\tAZ02B23P\tOK\t3 - 22:20 & 02:20\tnot roastered\tnot roastered",
    ].join("\n");

    const result = parsePasteInput({
      text: sample,
      defaultShiftType: "6pm",
      existingUsernames: new Set(),
      onShiftUsernames: new Set(),
      autoCreateEmployees: true,
    });

    expect(result.rows).toHaveLength(8);
    expect(result.rows[0]).toMatchObject({
      username: "D.IYEOLUWA",
      station: "AZ02B05 (Left)",
      shiftType: "6pm",
      startTime: "18:00",
      finishTime: "06:00",
      usedDefaultStart: false,
      isNotRostered: false,
    });
    expect(result.rows[2]).toMatchObject({
      username: "KAURSUK",
      station: "AZ02B13 (Left)",
      shiftType: "custom:19:00",
      startTime: "19:00",
      finishTime: "06:00",
      usedDefaultStart: false,
    });
    expect(result.rows[3]).toMatchObject({
      username: "J.DADHWAL",
      station: "AZ02B16 (Left)",
      shiftType: "6pm",
      startTime: "18:00",
      finishTime: "06:00",
    });
    expect(result.rows[4]).toMatchObject({
      username: "D.JONES36",
      station: "AZ02B18P",
      shiftType: "8pm",
      startTime: "20:00",
      finishTime: "06:00",
    });
    expect(result.rows[5]).toMatchObject({
      username: "I.AYOOLA",
      station: "AZ02B21 (Left)",
      shiftType: "6pm",
      startTime: null,
      finishTime: null,
      usedDefaultStart: true,
      isNotRostered: true,
    });
    expect(result.rows[6]).toMatchObject({
      username: "EARLY.FIN",
      station: "AZ02B22P",
      shiftType: "6pm",
      startTime: "18:00",
      finishTime: "02:00",
    });
    expect(result.rows[7]).toMatchObject({
      username: "TYPO.NR",
      shiftType: "6pm",
      startTime: null,
      finishTime: null,
      usedDefaultStart: true,
      isNotRostered: true,
    });
  });

  it("uses the selected default shift type (e.g. 8pm or custom) for Not Rostered rows", () => {
    const result = parsePasteInput({
      text: "i.ayoola\t\tAZ02B21 (Left)\tOK\t1 - 21:00 & 01:00\tNot Rostered\tNot Rostered",
      defaultShiftType: "8pm",
      existingUsernames: new Set(),
      onShiftUsernames: new Set(),
      autoCreateEmployees: true,
    });

    expect(result.rows[0]).toMatchObject({
      username: "I.AYOOLA",
      shiftType: "8pm",
      usedDefaultStart: true,
      isNotRostered: true,
    });
  });
});
