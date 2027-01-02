import { describe, expect, it } from "vitest";
import {
  findDuplicateStations,
  findPasteStationConflicts,
  findStationOwners,
} from "../station-conflicts";

describe("station-conflicts", () => {
  it("flags two members with the same exact station", () => {
    const res = findDuplicateStations([
      { id: "1", username: "USER1", station: "AZ02B04" },
      { id: "2", username: "USER2", station: "AZ02B04" },
      { id: "3", username: "USER3", station: "AZ02B05" },
    ]);

    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0].baseStation).toBe("AZ02B04");
    expect(res.conflicts[0].members.map((m) => m.username)).toEqual(["USER1", "USER2"]);
    expect(res.byMemberId.get("1")?.otherUsernames).toEqual(["USER2"]);
    expect(res.byMemberId.get("2")?.otherUsernames).toEqual(["USER1"]);
    expect(res.byMemberId.has("3")).toBe(false);
  });

  it("normalizes case, whitespace, (Left)/(Right), and P suffixes", () => {
    const res = findDuplicateStations([
      { id: "1", username: "USER1", station: "az02b04 (Left)" },
      { id: "2", username: "USER2", station: "AZ02B04" },
      { id: "3", username: "USER3", station: "AZ02B10P" },
      { id: "4", username: "USER4", station: "AZ02B10" },
    ]);

    expect(res.conflicts).toHaveLength(2);
    expect(res.conflicts.map((c) => c.baseStation)).toEqual(["AZ02B04", "AZ02B10"]);
  });

  it("ignores blank and null stations", () => {
    const res = findDuplicateStations([
      { id: "1", username: "USER1", station: null },
      { id: "2", username: "USER2", station: "" },
      { id: "3", username: "USER3", station: "   " },
    ]);

    expect(res.conflicts).toHaveLength(0);
    expect(res.byMemberId.size).toBe(0);
  });

  it("stops flagging once manager assigns different stations", () => {
    const res = findDuplicateStations([
      { id: "1", username: "USER1", station: "AZ02B04" },
      { id: "2", username: "USER2", station: "AZ02B05" },
    ]);

    expect(res.conflicts).toHaveLength(0);
    expect(res.byMemberId.size).toBe(0);
  });

  it("finds existing owners for a candidate station", () => {
    const { membersByBaseStation } = findDuplicateStations([
      { id: "1", username: "USER1", station: "AZ02B04 (Left)" },
    ]);

    expect(findStationOwners(membersByBaseStation, "az02b04").map((m) => m.username)).toEqual([
      "USER1",
    ]);
    expect(findStationOwners(membersByBaseStation, "AZ02B09")).toEqual([]);
    expect(findStationOwners(membersByBaseStation, null)).toEqual([]);
  });

  it("detects duplicate stations in paste against both paste batch and existing shift", () => {
    const { membersByBaseStation } = findDuplicateStations([
      { id: "1", username: "EXISTING1", station: "AZ02B01" },
    ]);

    const conflicts = findPasteStationConflicts(
      [
        { lineNumber: 1, username: "NEW1", station: "AZ02B01", status: "ready_new" },
        { lineNumber: 2, username: "NEW2", station: "AZ02B02", status: "ready_new" },
        { lineNumber: 3, username: "NEW3", station: "AZ02B02 (Left)", status: "ready_existing" },
        { lineNumber: 4, username: "NEW4", station: "AZ02B03", status: "ready_new" },
        { lineNumber: 5, username: "DUP", station: "AZ02B03", status: "duplicate_on_shift" },
      ],
      membersByBaseStation
    );

    expect(conflicts.get(1)).toEqual(["EXISTING1"]);
    expect(conflicts.get(2)).toEqual(["NEW3"]);
    expect(conflicts.get(3)).toEqual(["NEW2"]);
    expect(conflicts.has(4)).toBe(false);
    expect(conflicts.has(5)).toBe(false);
  });
});
