import { describe, expect, it } from "vitest";
import { allocateBreaks, suggestLateArrivalSlots } from "../allocation/engine";
import { computeLiveStatus, tallyLiveStatuses } from "../live-status";
import { computeHeadcountSplit } from "../shift-types";
import type { AllocationMemberInput } from "../allocation/types";

function buildSimulatedChamber(count: number, prefix: string): AllocationMemberInput[] {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    const isInfill = n > count - Math.min(10, Math.floor(count * 0.1));
    const is10Pm = !isInfill && n % 17 === 0;
    const is8Pm = !isInfill && !is10Pm && n % 9 === 0;
    return {
      shiftMemberId: `${prefix}-sm-${n}`,
      employeeId: `${prefix}-emp-${n}`,
      username: `${prefix}${String(n).padStart(3, "0")}`,
      shiftType: isInfill ? "infill" : is10Pm ? "10pm" : is8Pm ? "8pm" : "6pm",
      fixedRequirementPosition: n === 3 ? 2 : null,
      friendGroupId: n <= 4 ? `${prefix}-fg1` : null,
      friendGroupName: n <= 4 ? "Night Crew" : null,
      history: [{ shiftsAgo: n % 4, position: ((n % 2) + 1) as 1 | 2, wasPreferred: false }],
    };
  });
}

describe("Stage 6 simulated nights (20, 50, 90 people per chamber)", () => {
  for (const size of [20, 50, 90]) {
    it(`balances a ${size}-person chamber cleanly, excludes infill, and leaves 10PM unassigned`, () => {
      const chill = buildSimulatedChamber(size, "CZ");
      const ambient = buildSimulatedChamber(size, "AZ");

      const chillPlan = allocateBreaks(chill);
      const ambientPlan = allocateBreaks(ambient);

      // Infill excluded from balancing
      expect(chillPlan.excludedInfill.length).toBeGreaterThan(0);
      expect(ambientPlan.excludedInfill.length).toBeGreaterThan(0);

      // Balance within ±2 for both halves
      expect(chillPlan.firstHalfBalance.outOfBalancePositions).toEqual([]);
      expect(chillPlan.secondHalfBalance.outOfBalancePositions).toEqual([]);
      expect(ambientPlan.firstHalfBalance.outOfBalancePositions).toEqual([]);
      expect(ambientPlan.secondHalfBalance.outOfBalancePositions).toEqual([]);

      // Total accounted for equals main (non-infill, non-10pm) + pending 10pm + infill
      expect(
        chillPlan.assignments.length +
          chillPlan.pendingTenPm.length +
          chillPlan.excludedInfill.length
      ).toBe(size);

      // Headcount split sums exactly
      const split = computeHeadcountSplit(
        chill.map((m) => ({
          shift_type: m.shiftType,
          arrived_at: "2026-12-25T18:00:00Z",
          gone_at: null,
        }))
      );
      expect(split.main + split.infill).toBe(split.total);
      expect(split.total).toBe(size);
    });
  }

  it("handles late arrivals without moving already assigned staff", () => {
    const existing = buildSimulatedChamber(50, "AZ");
    const plan = allocateBreaks(existing);

    const late = [
      {
        shiftMemberId: "late-1",
        employeeId: "late-emp-1",
        username: "TEST901",
        shiftType: "6pm",
      },
      {
        shiftMemberId: "late-2",
        employeeId: "late-emp-2",
        username: "TEST902",
        shiftType: "6pm",
      },
    ];

    const suggestions = suggestLateArrivalSlots({
      lateMembers: late,
      currentFirstCounts: plan.firstHalfBalance.counts,
      currentSecondCounts: plan.secondHalfBalance.counts,
      earliestFirstPosition: 3,
      earliestSecondPosition: 3,
    });

    expect(suggestions).toHaveLength(2);
    for (const s of suggestions) {
      expect(s.suggestedFirstPosition).toBeGreaterThanOrEqual(3);
      expect(s.suggestedSecondPosition).toBe(s.suggestedFirstPosition);
    }
  });

  it("tallies live statuses summing exactly to chamber total during a busy 90-person shift", () => {
    const DD = "2026-12-26";
    const nowMs = Date.UTC(2026, 11, 25, 21, 50, 0);

    const statuses = Array.from({ length: 90 }, (_, i) => {
      const goneAt = i >= 85 ? "2026-12-25T21:30:00Z" : null;
      const hasOpenToiletVisit = i === 10 || i === 11;
      const isOnBreak = i >= 20 && i < 35;
      const isOverdueReturn = i >= 35 && i < 38;
      const isDueBreak = i >= 40 && i < 45;

      return computeLiveStatus({
        deliveryDate: DD,
        nowMs,
        member: {
          shiftType: i >= 80 ? "infill" : "6pm",
          arrivedAt: "2026-12-25T18:00:00Z",
          goneAt,
          snoozedUntil: null,
          expectedEndAt: null,
          hasOpenToiletVisit,
          assignments: isOnBreak
            ? [{ id: `a-${i}`, breakNo: 1, startsAt: "2026-12-25T21:40:00Z", minutes: 40, startedAt: "2026-12-25T21:40:00Z", returnedAt: null }]
            : isOverdueReturn
            ? [{ id: `a-${i}`, breakNo: 1, startsAt: "2026-12-25T21:00:00Z", minutes: 40, startedAt: "2026-12-25T21:00:00Z", returnedAt: null }]
            : isDueBreak
            ? [{ id: `a-${i}`, breakNo: 1, startsAt: "2026-12-25T21:40:00Z", minutes: 40, startedAt: null, returnedAt: null }]
            : [],
        },
      }).status;
    });

    const tally = tallyLiveStatuses(statuses);
    const total = Object.values(tally).reduce((a, b) => a + b, 0);
    expect(total).toBe(90);
    expect(tally.Toilet).toBe(2);
    expect(tally["Gone home"]).toBe(5);
    expect(tally["On break"]).toBe(15);
    expect(tally["Due back"]).toBe(3);
    expect(tally["Break due"]).toBe(5);
  });
});
