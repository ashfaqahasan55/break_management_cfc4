import { describe, expect, it } from "vitest";
import {
  allocateBreaks,
  computeBurdenScore,
  suggestLateArrivalSlots,
} from "../engine";
import type { AllocationMemberInput } from "../types";

function makeMember(
  index: number,
  overrides: Partial<AllocationMemberInput> = {}
): AllocationMemberInput {
  const username = `TEST${String(index).padStart(3, "0")}`;
  return {
    shiftMemberId: `sm-${index}`,
    employeeId: `emp-${index}`,
    username,
    shiftType: "6pm",
    ...overrides,
  };
}

describe("allocation engine", () => {
  it("computes burden with 21:00=2, 21:40=1 (0 if preferred) and halves every 4 shifts", () => {
    expect(
      computeBurdenScore([
        { shiftsAgo: 0, position: 1, wasPreferred: false },
        { shiftsAgo: 4, position: 1, wasPreferred: false },
        { shiftsAgo: 0, position: 2, wasPreferred: true },
      ])
    ).toBeCloseTo(3, 4);

    expect(
      computeBurdenScore([{ shiftsAgo: 0, position: 2, wasPreferred: false }])
    ).toBeCloseTo(1, 4);
  });

  it("never auto-assigns 10pm starters and excludes infill from balancing", () => {
    const members: AllocationMemberInput[] = [
      ...Array.from({ length: 10 }, (_, i) => makeMember(i + 1)),
      makeMember(11, { shiftType: "10pm" }),
      makeMember(12, { shiftType: "infill" }),
    ];

    const result = allocateBreaks(members);
    expect(result.pendingTenPm.map((m) => m.username)).toEqual(["TEST011"]);
    expect(result.excludedInfill.map((m) => m.username)).toEqual(["TEST012"]);
    expect(result.assignments).toHaveLength(10);
    expect(result.firstHalfBalance.total).toBe(10);
    expect(result.secondHalfBalance.total).toBe(10);
  });

  it("counts already-assigned 10pm starters in the second half balance", () => {
    const members: AllocationMemberInput[] = [
      ...Array.from({ length: 10 }, (_, i) => makeMember(i + 1)),
      makeMember(11, { shiftType: "10pm", alreadyAssignedSecond: 4 }),
      makeMember(12, { shiftType: "10pm", alreadyAssignedSecond: 5 }),
    ];

    const result = allocateBreaks(members);
    expect(result.pendingTenPm).toHaveLength(0);
    expect(result.firstHalfBalance.total).toBe(10);
    expect(result.secondHalfBalance.total).toBe(12);
    expect(result.secondHalfBalance.outOfBalancePositions).toEqual([]);
    expect(result.secondHalfBalance.counts[4]).toBeGreaterThan(result.firstHalfBalance.counts[4]);
    expect(result.secondHalfBalance.counts[5]).toBeGreaterThan(result.firstHalfBalance.counts[5]);
  });

  it("prioritises fixed requirements over friend groups and flags the conflict", () => {
    const members: AllocationMemberInput[] = [
      makeMember(1, { fixedRequirementPosition: 1, friendGroupId: "g1", friendGroupName: "Team A" }),
      makeMember(2, { friendGroupId: "g1", friendGroupName: "Team A" }),
      makeMember(3, { friendGroupId: "g1", friendGroupName: "Team A" }),
      ...Array.from({ length: 7 }, (_, i) => makeMember(i + 4)),
    ];

    const result = allocateBreaks(members);
    const fixed = result.assignments.find((a) => a.username === "TEST001");
    expect(fixed?.firstPosition).toBe(1);
    expect(fixed?.source).toBe("fixed");
    expect(result.conflicts.some((c) => c.kind === "friend_group_split_by_fixed")).toBe(true);
  });

  it("warns when a friend group exceeds the max size of 4", () => {
    const members: AllocationMemberInput[] = [
      ...Array.from({ length: 5 }, (_, i) =>
        makeMember(i + 1, { friendGroupId: "big", friendGroupName: "Big Crew" })
      ),
      ...Array.from({ length: 5 }, (_, i) => makeMember(i + 6)),
    ];

    const result = allocateBreaks(members);
    expect(result.conflicts.some((c) => c.kind === "friend_group_oversized")).toBe(true);
  });

  it("prefers 23:00/23:40 for 8pm starters", () => {
    const members: AllocationMemberInput[] = [
      makeMember(1, { shiftType: "8pm" }),
      makeMember(2, { shiftType: "8pm" }),
      ...Array.from({ length: 8 }, (_, i) => makeMember(i + 3)),
    ];

    const result = allocateBreaks(members);
    const eightPm1 = result.assignments.find((a) => a.username === "TEST001");
    const eightPm2 = result.assignments.find((a) => a.username === "TEST002");
    expect([4, 5]).toContain(eightPm1?.firstPosition);
    expect([4, 5]).toContain(eightPm2?.firstPosition);
  });

  it("honours preferred unpopular slot (21:00) and rotates fairly when oversubscribed", () => {
    const members: AllocationMemberInput[] = [
      makeMember(1, { preferredFirst: 1, history: [{ shiftsAgo: 0, position: 1, wasPreferred: false }] }),
      makeMember(2, { preferredFirst: 1, history: [] }),
      makeMember(3, { preferredFirst: 1, history: [] }),
      makeMember(4, { preferredFirst: 1, history: [] }),
      makeMember(5, { preferredFirst: 1, history: [] }),
      ...Array.from({ length: 5 }, (_, i) => makeMember(i + 6)),
    ];

    const result = allocateBreaks(members);
    expect(result.conflicts.some((c) => c.kind === "unpopular_slot_oversubscribed")).toBe(true);
    const slot1Assigned = result.assignments.filter((a) => a.firstPosition === 1);
    expect(slot1Assigned.length).toBeGreaterThanOrEqual(2);
    expect(slot1Assigned.length).toBeLessThanOrEqual(4);
  });

  it("is deterministic (same input yields identical output and reasons)", () => {
    const members = Array.from({ length: 30 }, (_, i) =>
      makeMember(i + 1, {
        shiftType: i % 10 === 0 ? "8pm" : "6pm",
        history: [{ shiftsAgo: i % 5, position: ((i % 2) + 1) as 1 | 2, wasPreferred: false }],
      })
    );

    const run1 = allocateBreaks(members);
    const run2 = allocateBreaks([...members].reverse());
    expect(run1.assignments).toEqual(run2.assignments);
  });

  it("keeps a 90-person chamber balanced within ±2 of average", () => {
    const members: AllocationMemberInput[] = Array.from({ length: 90 }, (_, i) =>
      makeMember(i + 1, {
        shiftType: i >= 80 ? "8pm" : "6pm",
        friendGroupId: i < 4 ? "fg1" : i < 7 ? "fg2" : null,
        friendGroupName: i < 4 ? "Group 1" : i < 7 ? "Group 2" : null,
        fixedRequirementPosition: i === 50 ? 2 : null,
      })
    );

    const result = allocateBreaks(members);
    expect(result.assignments).toHaveLength(90);
    expect(result.firstHalfBalance.outOfBalancePositions).toEqual([]);
    expect(result.secondHalfBalance.outOfBalancePositions).toEqual([]);
    expect(result.conflicts.filter((c) => c.kind === "balance_exceeded")).toEqual([]);
  });

  it("suggests paired future slots for late arrivals without moving existing staff", () => {
    const suggestions = suggestLateArrivalSlots({
      lateMembers: [makeMember(99, { shiftType: "6pm" })],
      currentFirstCounts: { 1: 4, 2: 4, 3: 4, 4: 3, 5: 4 },
      currentSecondCounts: { 1: 4, 2: 4, 3: 4, 4: 3, 5: 4 },
      earliestFirstPosition: 3,
      earliestSecondPosition: 3,
    });

    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].suggestedFirstPosition).toBe(4);
    expect(suggestions[0].suggestedSecondPosition).toBe(4);
  });
});
