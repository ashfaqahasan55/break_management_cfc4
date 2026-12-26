import { describe, expect, it } from "vitest";
import { allowsImmediateArrivalToggle, computeHeadcountSplit, getShiftTypes } from "../shift-types";

describe("shift-types", () => {
  it("includes infill as a default shift type that does not count in balance", () => {
    const types = getShiftTypes();
    const infill = types.find((t) => t.key === "infill");
    expect(infill).toBeDefined();
    expect(infill?.counts_in_balance).toBe(false);
    expect(infill?.break_time).toBe("00:20");
    expect(infill?.end_time).toBe("04:30");
  });

  it("only allows immediate arrival toggle for 6pm and infill", () => {
    expect(allowsImmediateArrivalToggle("6pm")).toBe(true);
    expect(allowsImmediateArrivalToggle("infill")).toBe(true);
    expect(allowsImmediateArrivalToggle("8pm")).toBe(false);
    expect(allowsImmediateArrivalToggle("10pm")).toBe(false);
  });

  it("separates main, infill, and total headcounts and excludes gone_at", () => {
    const split = computeHeadcountSplit([
      { shift_type: "6pm", arrived_at: "2026-12-25T18:00:00Z", gone_at: null },
      { shift_type: "8pm", arrived_at: null, gone_at: null },
      { shift_type: "10pm", arrived_at: null, gone_at: null },
      { shift_type: "infill", arrived_at: "2026-12-25T21:00:00Z", gone_at: null },
      { shift_type: "6pm", arrived_at: "2026-12-25T18:00:00Z", gone_at: "2026-12-25T20:00:00Z" },
    ]);

    expect(split.main).toBe(3);
    expect(split.infill).toBe(1);
    expect(split.total).toBe(4);
    expect(split.mainArrived).toBe(1);
    expect(split.mainExpected).toBe(2);
    expect(split.infillArrived).toBe(1);
    expect(split.infillExpected).toBe(0);
    expect(split.byShiftType["6pm"]).toBe(1);
  });
});
