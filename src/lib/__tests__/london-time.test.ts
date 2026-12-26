import { describe, expect, it } from "vitest";
import {
  detectClockChangeNight,
  getDefaultShiftDate,
  getShiftStartDate,
  getShiftWindowStatus,
} from "../london-time";

describe("london-time (Delivery Date / DD)", () => {
  it("uses the current day as DD before 08:00 London time (already past midnight)", () => {
    // 2026-12-26 02:30 GMT -> shift started 18:00 on 25 Dec -> DD 2026-12-26
    const earlyMorning = new Date("2026-12-26T02:30:00Z");
    expect(getDefaultShiftDate(earlyMorning)).toBe("2026-12-26");
  });

  it("uses the next day as DD from 08:00 London time onwards", () => {
    // 2026-12-25 18:00 GMT -> shift starts 18:00 on 25 Dec -> DD 2026-12-26
    const evening = new Date("2026-12-25T18:00:00Z");
    expect(getDefaultShiftDate(evening)).toBe("2026-12-26");

    // 2026-07-10 18:00 BST (17:00 UTC) -> DD 2026-07-11
    const summerEvening = new Date("2026-07-10T17:00:00Z");
    expect(getDefaultShiftDate(summerEvening)).toBe("2026-07-11");
  });

  it("derives the evening start date as DD minus 1 day", () => {
    expect(getShiftStartDate("2026-12-26")).toBe("2026-12-25");
  });

  it("detects UK spring-forward clock change night by DD", () => {
    // Last Sunday of March 2026 is 2026-03-29; shift starts 18:00 on 28 Mar -> DD 2026-03-29
    const info = detectClockChangeNight("2026-03-29");
    expect(info).not.toBeNull();
    expect(info?.kind).toBe("spring_forward");
  });

  it("detects UK fall-back clock change night by DD", () => {
    // Last Sunday of October 2026 is 2026-10-25; shift starts 18:00 on 24 Oct -> DD 2026-10-25
    const info = detectClockChangeNight("2026-10-25");
    expect(info).not.toBeNull();
    expect(info?.kind).toBe("fall_back");
  });

  it("returns null on a normal night", () => {
    expect(detectClockChangeNight("2026-06-15")).toBeNull();
    expect(detectClockChangeNight("2026-12-26")).toBeNull();
  });

  it("tracks shift lifecycle automatically: upcoming -> active at 18:00 (DD-1) -> finished at 08:00 (DD)", () => {
    // 25 Dec 17:59 GMT -> DD 26 Dec is still upcoming
    expect(getShiftWindowStatus("2026-12-26", new Date("2026-12-25T17:59:00Z"))).toBe("upcoming");
    // 25 Dec 18:00 GMT -> DD 26 Dec becomes active automatically
    expect(getShiftWindowStatus("2026-12-26", new Date("2026-12-25T18:00:00Z"))).toBe("active");
    // 26 Dec 03:00 GMT -> still active
    expect(getShiftWindowStatus("2026-12-26", new Date("2026-12-26T03:00:00Z"))).toBe("active");
    // 26 Dec 08:00 GMT -> finished
    expect(getShiftWindowStatus("2026-12-26", new Date("2026-12-26T08:00:00Z"))).toBe("finished");
  });
});
