import { describe, expect, it } from "vitest";
import {
  compareNumbers,
  compareStrings,
  compareTimestamps,
  formatDateWithDay,
  getIsoDateWeekday,
  naturalCompare,
  toggleSort,
} from "../sort-utils";

describe("sort-utils", () => {
  it("compares alphanumeric strings naturally", () => {
    const items = ["PICK10", "PICK2", "pick1", "AZ02B10", "AZ02B2"];
    const sorted = [...items].sort(naturalCompare);
    expect(sorted).toEqual(["AZ02B2", "AZ02B10", "pick1", "PICK2", "PICK10"]);
  });

  it("always places empty strings last in both asc and desc", () => {
    const items = [null, "B", "", "A", undefined];
    const asc = [...items].sort((a, b) => compareStrings(a, b, "asc"));
    const desc = [...items].sort((a, b) => compareStrings(a, b, "desc"));
    expect(asc.slice(0, 2)).toEqual(["A", "B"]);
    expect(desc.slice(0, 2)).toEqual(["B", "A"]);
  });

  it("always places null numbers last in both asc and desc", () => {
    const items = [null, 10, 2, undefined];
    expect([...items].sort((a, b) => compareNumbers(a, b, "asc"))).toEqual([2, 10, null, undefined]);
    expect([...items].sort((a, b) => compareNumbers(a, b, "desc"))).toEqual([10, 2, null, undefined]);
  });

  it("compares timestamps with missing values last", () => {
    const t1 = "2026-12-30T22:00:00Z";
    const t2 = "2026-12-31T01:00:00Z";
    const items = [null, t2, t1];
    expect([...items].sort((a, b) => compareTimestamps(a, b, "asc"))).toEqual([t1, t2, null]);
    expect([...items].sort((a, b) => compareTimestamps(a, b, "desc"))).toEqual([t2, t1, null]);
  });

  it("toggles sort direction or switches to defaultDir for new column", () => {
    expect(toggleSort({ key: "a", dir: "asc" }, "a")).toEqual({ key: "a", dir: "desc" });
    expect(toggleSort({ key: "a", dir: "desc" }, "a")).toEqual({ key: "a", dir: "asc" });
    expect(toggleSort({ key: "a", dir: "asc" }, "b", "desc")).toEqual({ key: "b", dir: "desc" });
  });

  it("returns weekday metadata and formats date with day", () => {
    expect(getIsoDateWeekday("2026-12-31")).toEqual({
      index: 4,
      short: "Thu",
      long: "Thursday",
    });
    expect(getIsoDateWeekday("invalid")).toBeNull();
    expect(formatDateWithDay("2026-12-31")).toContain("Thu");
    expect(formatDateWithDay("2026-12-31")).toContain("31");
  });
});
