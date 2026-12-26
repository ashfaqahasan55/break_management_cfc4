import { describe, expect, it } from "vitest";
import { computeLiveStatus, tallyLiveStatuses } from "../live-status";

const DD = "2026-12-26";

describe("live-status", () => {
  it("marks expected staff as Late 15 minutes after scheduled shift start", () => {
    const res = computeLiveStatus({
      deliveryDate: DD,
      nowMs: Date.UTC(2026, 11, 25, 18, 20, 0),
      member: {
        shiftType: "6pm",
        arrivedAt: null,
        goneAt: null,
        snoozedUntil: null,
        expectedEndAt: null,
        hasOpenToiletVisit: false,
        assignments: [],
      },
    });
    expect(res.status).toBe("Late");
  });

  it("never assumes a break started; flags needsNewTime 40m after slot start", () => {
    const res = computeLiveStatus({
      deliveryDate: DD,
      nowMs: Date.UTC(2026, 11, 25, 21, 45, 0),
      member: {
        shiftType: "6pm",
        arrivedAt: "2026-12-25T18:00:00Z",
        goneAt: null,
        snoozedUntil: null,
        expectedEndAt: null,
        hasOpenToiletVisit: false,
        assignments: [
          {
            id: "a1",
            breakNo: 1,
            startsAt: "2026-12-25T21:00:00Z",
            minutes: 40,
            startedAt: null,
            returnedAt: null,
          },
        ],
      },
    });
    expect(res.status).toBe("Break due");
    expect(res.needsNewTime).toBe(true);
  });

  it("shows Due back once break length has elapsed without confirmed return", () => {
    const res = computeLiveStatus({
      deliveryDate: DD,
      nowMs: Date.UTC(2026, 11, 25, 21, 42, 0),
      member: {
        shiftType: "6pm",
        arrivedAt: "2026-12-25T18:00:00Z",
        goneAt: null,
        snoozedUntil: null,
        expectedEndAt: null,
        hasOpenToiletVisit: false,
        assignments: [
          {
            id: "a1",
            breakNo: 1,
            startsAt: "2026-12-25T21:00:00Z",
            minutes: 40,
            startedAt: "2026-12-25T21:00:00Z",
            returnedAt: null,
          },
        ],
      },
    });
    expect(res.status).toBe("Due back");
  });

  it("flags infill staff past 04:30 without marking them Gone home automatically", () => {
    const res = computeLiveStatus({
      deliveryDate: DD,
      nowMs: Date.UTC(2026, 11, 26, 4, 35, 0),
      member: {
        shiftType: "infill",
        arrivedAt: "2026-12-25T21:00:00Z",
        goneAt: null,
        snoozedUntil: null,
        expectedEndAt: null,
        hasOpenToiletVisit: false,
        assignments: [],
      },
    });
    expect(res.status).toBe("Picking");
    expect(res.infillPastEnd).toBe(true);
  });

  it("flags early finishers past expected_end_at (e.g. 22:00 / 23:00) without removing them automatically", () => {
    const res = computeLiveStatus({
      deliveryDate: DD,
      nowMs: Date.UTC(2026, 11, 25, 22, 5, 0),
      member: {
        shiftType: "6pm",
        arrivedAt: "2026-12-25T18:00:00Z",
        goneAt: null,
        snoozedUntil: null,
        expectedEndAt: "2026-12-25T22:00:00Z",
        hasOpenToiletVisit: false,
        assignments: [],
      },
    });
    expect(res.status).toBe("Picking");
    expect(res.pastEndTime).toBe(true);
  });

  it("prioritises Toilet and tallies exactly to total", () => {
    const res = computeLiveStatus({
      deliveryDate: DD,
      nowMs: Date.UTC(2026, 11, 25, 21, 10, 0),
      member: {
        shiftType: "6pm",
        arrivedAt: "2026-12-25T18:00:00Z",
        goneAt: null,
        snoozedUntil: null,
        expectedEndAt: null,
        hasOpenToiletVisit: true,
        assignments: [],
      },
    });
    expect(res.status).toBe("Toilet");

    const counts = tallyLiveStatuses(["Picking", "Toilet", "Gone home", "On break"]);
    const sum = Object.values(counts).reduce((a, b) => a + b, 0);
    expect(sum).toBe(4);
  });
});
