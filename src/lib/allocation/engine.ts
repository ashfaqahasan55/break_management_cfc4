import type {
  AllocationConfig,
  AllocationConflict,
  AllocationMemberInput,
  AllocationResult,
  BurdenWeights,
  HalfBalanceStats,
  HistoricalBreakEntry,
  LateArrivalSuggestion,
  PlannedAssignment,
  SlotPosition,
} from "./types";

const POSITIONS: SlotPosition[] = [1, 2, 3, 4, 5];

export const DEFAULT_ALLOCATION_CONFIG: AllocationConfig = {
  maxSlotDiff: 2,
  friendGroupMaxSize: 4,
  eightPmPreferredPositions: [4, 5],
  unpopularPositions: [1, 2],
  burdenWeights: {
    "1": 2,
    "2": 1,
    "3": 0,
    "4": 0,
    "5": 0,
    half_life_shifts: 4,
  },
  firstBreakMinutes: 40,
  secondBreakMinutes: 40,
  tenPmBreakMinutes: 50,
  firstSlotLabels: ["21:00", "21:40", "22:20", "23:00", "23:40"],
  secondSlotLabels: ["01:00", "01:40", "02:20", "03:00", "03:40"],
};

function emptyCounts(): Record<SlotPosition, number> {
  return { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
}

function posLabel(pos: SlotPosition, labels: string[]): string {
  return labels[pos - 1] ?? `Slot ${pos}`;
}

/**
 * Calculates fairness burden score for an employee:
 * - Position 1 (21:00) = weight 2, Position 2 (21:40) = weight 1 (0 if preferred).
 * - Weight halves every `half_life_shifts` (default 4) shifts worked.
 */
export function computeBurdenScore(
  history: HistoricalBreakEntry[] | undefined,
  weights: BurdenWeights = DEFAULT_ALLOCATION_CONFIG.burdenWeights
): number {
  if (!history || history.length === 0) return 0;
  const halfLife = Math.max(0.5, weights.half_life_shifts || 4);
  let score = 0;

  for (const entry of history) {
    if (entry.wasPreferred) continue;
    const rawWeight = weights[String(entry.position) as keyof Omit<BurdenWeights, "half_life_shifts">] ?? 0;
    if (rawWeight <= 0) continue;
    const decay = Math.pow(0.5, entry.shiftsAgo / halfLife);
    score += rawWeight * decay;
  }

  return Number(score.toFixed(4));
}

export function computeHalfBalance(
  counts: Record<SlotPosition, number>,
  maxSlotDiff: number
): HalfBalanceStats {
  const total = POSITIONS.reduce((sum, p) => sum + counts[p], 0);
  const average = total / 5;
  const minAllowed = average - maxSlotDiff;
  const maxAllowed = average + maxSlotDiff;
  const outOfBalancePositions = POSITIONS.filter(
    (p) => counts[p] < minAllowed - 1e-9 || counts[p] > maxAllowed + 1e-9
  );

  return {
    counts: { ...counts },
    total,
    average: Number(average.toFixed(2)),
    minAllowed: Number(minAllowed.toFixed(2)),
    maxAllowed: Number(maxAllowed.toFixed(2)),
    outOfBalancePositions,
  };
}

function slotSpread(counts: Record<SlotPosition, number>): number {
  const vals = POSITIONS.map((p) => counts[p]);
  return Math.max(...vals) - Math.min(...vals);
}

function chooseBestPosition(
  candidates: SlotPosition[],
  firstCounts: Record<SlotPosition, number>,
  secondCounts: Record<SlotPosition, number>,
  weight: number = 1
): SlotPosition {
  const sorted = [...candidates].sort((a, b) => {
    const scoreA = Math.max(firstCounts[a], secondCounts[a]) * 100 + (firstCounts[a] + secondCounts[a]) * 10 + a;
    const scoreB = Math.max(firstCounts[b], secondCounts[b]) * 100 + (firstCounts[b] + secondCounts[b]) * 10 + b;
    // When placing a group of size `weight`, prefer the slot with lowest projected peak
    if (weight > 1) {
      const peakA = Math.max(firstCounts[a] + weight, secondCounts[a] + weight);
      const peakB = Math.max(firstCounts[b] + weight, secondCounts[b] + weight);
      if (peakA !== peakB) return peakA - peakB;
    }
    return scoreA - scoreB;
  });
  return sorted[0];
}

function deterministicCompare(a: AllocationMemberInput, b: AllocationMemberInput): number {
  const uCmp = a.username.localeCompare(b.username);
  if (uCmp !== 0) return uCmp;
  return a.employeeId.localeCompare(b.employeeId);
}

/**
 * Repeatable, deterministic break allocation engine.
 * Follows the exact priority order in docs/SPEC.md:
 *   1. Fixed requirements (beats friend groups)
 *   2. Friend groups (max size 4 by default)
 *   3. 8PM preferences (23:00 / 23:40)
 *   4. People who prefer unpopular slots (21:00 / 21:40) — rotate if oversubscribed
 *   5. Everyone else by fairness (lowest burden gets less popular slots)
 *   6. Improving swaps pass
 *
 * Excludes `infill`. Never auto-assigns `10pm` starters; already-assigned 10PM
 * starters ARE counted in the second half (positions 4 & 5) when balancing.
 */
export function allocateBreaks(
  members: AllocationMemberInput[],
  partialConfig: Partial<AllocationConfig> = {}
): AllocationResult {
  const config: AllocationConfig = {
    ...DEFAULT_ALLOCATION_CONFIG,
    ...partialConfig,
    burdenWeights: {
      ...DEFAULT_ALLOCATION_CONFIG.burdenWeights,
      ...(partialConfig.burdenWeights ?? {}),
    },
  };

  const firstCounts = emptyCounts();
  const secondCounts = emptyCounts();
  const conflicts: AllocationConflict[] = [];

  const excludedInfill: AllocationMemberInput[] = [];
  const pendingTenPm: AllocationMemberInput[] = [];
  const eligible: AllocationMemberInput[] = [];
  const assignmentsByMember = new Map<string, PlannedAssignment>();
  const lockedMembers = new Set<string>();
  const burdenMap = new Map<string, number>();

  // Deterministic input ordering
  const sortedMembers = [...members].sort(deterministicCompare);

  for (const m of sortedMembers) {
    const burden = computeBurdenScore(m.history, config.burdenWeights);
    burdenMap.set(m.shiftMemberId, burden);
    const typeKey = m.shiftType.trim().toLowerCase();

    if (typeKey === "infill") {
      excludedInfill.push(m);
      continue;
    }

    if (typeKey === "10pm") {
      // Already chosen by manager -> count in second half balancing!
      if (m.alreadyAssignedSecond) {
        secondCounts[m.alreadyAssignedSecond] += 1;
        assignmentsByMember.set(m.shiftMemberId, {
          shiftMemberId: m.shiftMemberId,
          employeeId: m.employeeId,
          username: m.username,
          shiftType: m.shiftType,
          firstPosition: null,
          secondPosition: m.alreadyAssignedSecond,
          firstMinutes: 0,
          secondMinutes: config.tenPmBreakMinutes,
          source: "manual",
          reason: `10PM starter assigned by manager to ${posLabel(m.alreadyAssignedSecond, config.secondSlotLabels)}.`,
          burdenScore: burden,
        });
        lockedMembers.add(m.shiftMemberId);
      } else {
        // NEVER auto-assign 10PM starters.
        pendingTenPm.push(m);
      }
      continue;
    }

    // Preserve already-assigned staff (never move anyone already assigned).
    if (m.alreadyAssignedFirst && m.alreadyAssignedSecond) {
      firstCounts[m.alreadyAssignedFirst] += 1;
      secondCounts[m.alreadyAssignedSecond] += 1;
      assignmentsByMember.set(m.shiftMemberId, {
        shiftMemberId: m.shiftMemberId,
        employeeId: m.employeeId,
        username: m.username,
        shiftType: m.shiftType,
        firstPosition: m.alreadyAssignedFirst,
        secondPosition: m.alreadyAssignedSecond,
        firstMinutes: config.firstBreakMinutes,
        secondMinutes: config.secondBreakMinutes,
        source: "manual",
        reason: "Already assigned — kept in place.",
        burdenScore: burden,
      });
      lockedMembers.add(m.shiftMemberId);
      continue;
    }

    eligible.push(m);
  }

  function assignPaired(
    m: AllocationMemberInput,
    pos: SlotPosition,
    source: "fixed" | "auto",
    reason: string,
    lock = false
  ) {
    firstCounts[pos] += 1;
    secondCounts[pos] += 1;
    assignmentsByMember.set(m.shiftMemberId, {
      shiftMemberId: m.shiftMemberId,
      employeeId: m.employeeId,
      username: m.username,
      shiftType: m.shiftType,
      firstPosition: pos,
      secondPosition: pos,
      firstMinutes: config.firstBreakMinutes,
      secondMinutes: config.secondBreakMinutes,
      source,
      reason,
      burdenScore: burdenMap.get(m.shiftMemberId) ?? 0,
    });
    if (lock) lockedMembers.add(m.shiftMemberId);
  }

  const assignedSet = new Set<string>(lockedMembers);

  // -------------------------------------------------------------------------
  // STEP 1: Fixed requirements (beats friend groups)
  // -------------------------------------------------------------------------
  const fixedMembers = eligible.filter((m) => m.fixedRequirementPosition != null);
  for (const m of fixedMembers) {
    const pos = m.fixedRequirementPosition!;
    assignPaired(
      m,
      pos,
      "fixed",
      `Fixed requirement for ${posLabel(pos, config.firstSlotLabels)} / ${posLabel(pos, config.secondSlotLabels)}.`,
      true
    );
    assignedSet.add(m.shiftMemberId);
  }

  // -------------------------------------------------------------------------
  // STEP 2: Friend groups (max size 4 by default)
  // -------------------------------------------------------------------------
  const groupsMap = new Map<string, { name: string; members: AllocationMemberInput[]; hadFixed: boolean }>();
  for (const m of eligible) {
    if (!m.friendGroupId) continue;
    const existing = groupsMap.get(m.friendGroupId) ?? {
      name: m.friendGroupName ?? "Friend group",
      members: [],
      hadFixed: false,
    };
    if (assignedSet.has(m.shiftMemberId)) {
      existing.hadFixed = true;
    } else {
      existing.members.push(m);
    }
    groupsMap.set(m.friendGroupId, existing);
  }

  const totalGroups = [...groupsMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [groupId, group] of totalGroups) {
    const totalGroupCount = group.members.length + (group.hadFixed ? 1 : 0);
    if (group.members.length === 0) continue;

    if (totalGroupCount > config.friendGroupMaxSize) {
      conflicts.push({
        kind: "friend_group_oversized",
        groupId,
        groupName: group.name,
        count: totalGroupCount,
        message: `Friend group "${group.name}" has ${totalGroupCount} people (max ${config.friendGroupMaxSize}). Confirm before splitting or exceeding the limit.`,
      });
    }

    if (group.hadFixed) {
      conflicts.push({
        kind: "friend_group_split_by_fixed",
        groupId,
        groupName: group.name,
        message: `A fixed requirement overrode friend group "${group.name}". Remaining members kept together where possible.`,
      });
    }

    // Choose the single best slot for the remaining members of this group
    const groupPrefPos = group.members.find((m) => m.preferredFirst)?.preferredFirst;
    const candidatePositions: SlotPosition[] =
      group.members.some((m) => m.shiftType.toLowerCase() === "8pm")
        ? config.eightPmPreferredPositions
        : groupPrefPos
        ? [groupPrefPos, ...POSITIONS.filter((p) => p !== groupPrefPos)]
        : POSITIONS;

    const chosenPos = chooseBestPosition(
      candidatePositions.length > 0 ? candidatePositions : POSITIONS,
      firstCounts,
      secondCounts,
      group.members.length
    );

    for (const m of group.members) {
      assignPaired(
        m,
        chosenPos,
        "auto",
        `Friend group "${group.name}" kept together on ${posLabel(chosenPos, config.firstSlotLabels)}.`,
        false
      );
      assignedSet.add(m.shiftMemberId);
    }
  }

  // -------------------------------------------------------------------------
  // STEP 3: 8PM preferences (23:00 or 23:40 by default)
  // -------------------------------------------------------------------------
  const eightPmUnassigned = eligible
    .filter((m) => !assignedSet.has(m.shiftMemberId) && m.shiftType.trim().toLowerCase() === "8pm")
    .sort((a, b) => {
      const diff = (burdenMap.get(a.shiftMemberId) ?? 0) - (burdenMap.get(b.shiftMemberId) ?? 0);
      return diff !== 0 ? diff : deterministicCompare(a, b);
    });

  for (const m of eightPmUnassigned) {
    const preferred =
      m.preferredFirst && config.eightPmPreferredPositions.includes(m.preferredFirst)
        ? [m.preferredFirst, ...config.eightPmPreferredPositions.filter((p) => p !== m.preferredFirst)]
        : config.eightPmPreferredPositions;
    const pos = chooseBestPosition(preferred.length > 0 ? preferred : [4, 5], firstCounts, secondCounts);
    assignPaired(
      m,
      pos,
      "auto",
      `8PM starter preference (${posLabel(pos, config.firstSlotLabels)} / ${posLabel(pos, config.secondSlotLabels)}).`
    );
    assignedSet.add(m.shiftMemberId);
  }

  // -------------------------------------------------------------------------
  // STEP 4: People who prefer unpopular slots (21:00 / 21:40)
  //   Get it every night unless oversubscribed, then rotate by lowest burden.
  // -------------------------------------------------------------------------
  const totalMainForAvg =
    eligible.length +
    members.filter((m) => m.shiftType.toLowerCase() === "10pm" && m.alreadyAssignedSecond).length;
  const maxPerSlotSoft = Math.floor(totalMainForAvg / 5 + config.maxSlotDiff);

  for (const unpopularPos of config.unpopularPositions) {
    const fans = eligible
      .filter((m) => !assignedSet.has(m.shiftMemberId) && m.preferredFirst === unpopularPos)
      .sort((a, b) => {
        const diff = (burdenMap.get(a.shiftMemberId) ?? 0) - (burdenMap.get(b.shiftMemberId) ?? 0);
        return diff !== 0 ? diff : deterministicCompare(a, b);
      });

    if (fans.length === 0) continue;

    const capacity = Math.max(0, maxPerSlotSoft - Math.max(firstCounts[unpopularPos], secondCounts[unpopularPos]));
    if (fans.length > capacity && totalMainForAvg >= 5) {
      conflicts.push({
        kind: "unpopular_slot_oversubscribed",
        position: unpopularPos,
        count: fans.length,
        message: `${fans.length} people preferred ${posLabel(unpopularPos, config.firstSlotLabels)}, but only ${capacity} fit within balance limits — rotated fairly.`,
      });
    }

    const grantedCount = totalMainForAvg < 5 ? fans.length : Math.min(fans.length, capacity);
    for (let i = 0; i < grantedCount; i++) {
      const m = fans[i];
      assignPaired(
        m,
        unpopularPos,
        "auto",
        `Preferred ${posLabel(unpopularPos, config.firstSlotLabels)} (0 burden).`
      );
      assignedSet.add(m.shiftMemberId);
    }
  }

  // -------------------------------------------------------------------------
  // STEP 5: Everyone else by fairness (lowest burden gets less popular slots)
  // -------------------------------------------------------------------------
  const remaining = eligible
    .filter((m) => !assignedSet.has(m.shiftMemberId))
    .sort((a, b) => {
      const diff = (burdenMap.get(a.shiftMemberId) ?? 0) - (burdenMap.get(b.shiftMemberId) ?? 0);
      return diff !== 0 ? diff : deterministicCompare(a, b);
    });

  for (const m of remaining) {
    const burden = burdenMap.get(m.shiftMemberId) ?? 0;
    const avgFirst = POSITIONS.reduce((s, p) => s + firstCounts[p], 0) / 5;
    const avgSecond = POSITIONS.reduce((s, p) => s + secondCounts[p], 0) / 5;

    // Pick candidates that are underfilled first
    const leastFilledPos = chooseBestPosition(POSITIONS, firstCounts, secondCounts);
    const minPeak = Math.max(firstCounts[leastFilledPos], secondCounts[leastFilledPos]);

    // Check if an unpopular slot is available near the minimum count so low-burden staff take it
    const availableUnpopular = config.unpopularPositions.find(
      (p) => Math.max(firstCounts[p], secondCounts[p]) <= minPeak
    );

    let chosenPos = leastFilledPos;
    let reason = `Balanced by fairness (burden ${burden.toFixed(1)}).`;

    if (m.preferredFirst && Math.max(firstCounts[m.preferredFirst], secondCounts[m.preferredFirst]) <= minPeak + 1) {
      const canUsePref =
        firstCounts[m.preferredFirst] + 1 <= avgFirst + config.maxSlotDiff &&
        secondCounts[m.preferredFirst] + 1 <= avgSecond + config.maxSlotDiff;
      if (canUsePref) {
        chosenPos = m.preferredFirst;
        reason = `Preferred ${posLabel(chosenPos, config.firstSlotLabels)} (fits balance).`;
      }
    } else if (availableUnpopular != null) {
      chosenPos = availableUnpopular;
      reason = `Fairness rotation — lowest burden (${burden.toFixed(1)}) placed on ${posLabel(chosenPos, config.firstSlotLabels)}.`;
    }

    assignPaired(m, chosenPos, "auto", reason);
    assignedSet.add(m.shiftMemberId);
  }

  // -------------------------------------------------------------------------
  // STEP 6: Improving swaps pass (reduce spread without breaking fixed/groups)
  // -------------------------------------------------------------------------
  let swapsApplied = 0;
  const maxPasses = 20;
  for (let pass = 0; pass < maxPasses; pass++) {
    const spread1 = slotSpread(firstCounts);
    const spread2 = slotSpread(secondCounts);
    if (spread1 <= 1 && spread2 <= 1) break;

    // Find an overfilled slot and an underfilled slot
    const overPos = [...POSITIONS].sort(
      (a, b) => Math.max(firstCounts[b], secondCounts[b]) - Math.max(firstCounts[a], secondCounts[a])
    )[0];
    const underPos = [...POSITIONS].sort(
      (a, b) => Math.max(firstCounts[a], secondCounts[a]) - Math.max(firstCounts[b], secondCounts[b])
    )[0];

    if (
      Math.max(firstCounts[overPos], secondCounts[overPos]) -
        Math.max(firstCounts[underPos], secondCounts[underPos]) <=
      1
    ) {
      break;
    }

    // Move a non-locked, non-grouped person from overPos to underPos
    const movable = eligible.find((m) => {
      if (lockedMembers.has(m.shiftMemberId)) return false;
      if (m.friendGroupId) return false;
      const a = assignmentsByMember.get(m.shiftMemberId);
      return a && a.firstPosition === overPos && a.secondPosition === overPos;
    });

    if (!movable) break;

    firstCounts[overPos] -= 1;
    secondCounts[overPos] -= 1;
    firstCounts[underPos] += 1;
    secondCounts[underPos] += 1;

    const existing = assignmentsByMember.get(movable.shiftMemberId)!;
    assignmentsByMember.set(movable.shiftMemberId, {
      ...existing,
      firstPosition: underPos,
      secondPosition: underPos,
      reason: `Improving swap from ${posLabel(overPos, config.firstSlotLabels)} to ${posLabel(underPos, config.firstSlotLabels)} to balance slots.`,
    });
    swapsApplied += 1;
  }

  // Final balance checks
  const firstHalfBalance = computeHalfBalance(firstCounts, config.maxSlotDiff);
  const secondHalfBalance = computeHalfBalance(secondCounts, config.maxSlotDiff);

  for (const pos of firstHalfBalance.outOfBalancePositions) {
    conflicts.push({
      kind: "balance_exceeded",
      half: 1,
      position: pos,
      count: firstHalfBalance.counts[pos],
      average: firstHalfBalance.average,
      message: `1st break slot ${posLabel(pos, config.firstSlotLabels)} has ${firstHalfBalance.counts[pos]} (avg ${firstHalfBalance.average}, limit ±${config.maxSlotDiff}). Manager confirmation required.`,
    });
  }

  for (const pos of secondHalfBalance.outOfBalancePositions) {
    conflicts.push({
      kind: "balance_exceeded",
      half: 2,
      position: pos,
      count: secondHalfBalance.counts[pos],
      average: secondHalfBalance.average,
      message: `2nd break slot ${posLabel(pos, config.secondSlotLabels)} has ${secondHalfBalance.counts[pos]} (avg ${secondHalfBalance.average}, limit ±${config.maxSlotDiff}). Manager confirmation required.`,
    });
  }

  const assignments = [...assignmentsByMember.values()].sort((a, b) => {
    const posA = a.firstPosition ?? a.secondPosition ?? 99;
    const posB = b.firstPosition ?? b.secondPosition ?? 99;
    if (posA !== posB) return posA - posB;
    return a.username.localeCompare(b.username);
  });

  return {
    assignments,
    pendingTenPm,
    excludedInfill,
    firstHalfBalance,
    secondHalfBalance,
    conflicts,
    swapsApplied,
  };
}

/**
 * Suggests future slots for late arrivals without moving anyone already assigned.
 * A late 6PM starter still gets two paired breaks.
 */
export function suggestLateArrivalSlots(options: {
  lateMembers: AllocationMemberInput[];
  currentFirstCounts: Record<SlotPosition, number>;
  currentSecondCounts: Record<SlotPosition, number>;
  earliestFirstPosition: SlotPosition;
  earliestSecondPosition: SlotPosition;
  config?: Partial<AllocationConfig>;
}): LateArrivalSuggestion[] {
  const {
    lateMembers,
    currentFirstCounts,
    currentSecondCounts,
    earliestFirstPosition,
    earliestSecondPosition,
    config: partialConfig,
  } = options;

  const config = { ...DEFAULT_ALLOCATION_CONFIG, ...(partialConfig ?? {}) };
  const fCounts = { ...currentFirstCounts };
  const sCounts = { ...currentSecondCounts };

  const sorted = [...lateMembers].sort(deterministicCompare);
  const suggestions: LateArrivalSuggestion[] = [];

  for (const m of sorted) {
    const typeKey = m.shiftType.trim().toLowerCase();
    if (typeKey === "infill") continue;
    if (typeKey === "10pm") {
      suggestions.push({
        shiftMemberId: m.shiftMemberId,
        username: m.username,
        suggestedFirstPosition: null,
        suggestedSecondPosition: null,
        reason: "10PM starter — manager picks 03:00 or 03:40.",
      });
      continue;
    }

    const startPos = Math.max(earliestFirstPosition, earliestSecondPosition) as SlotPosition;
    const futurePaired = POSITIONS.filter((p) => p >= startPos);
    const chosen = chooseBestPosition(
      futurePaired.length > 0 ? futurePaired : [5],
      fCounts,
      sCounts
    );
    fCounts[chosen] += 1;
    sCounts[chosen] += 1;

    suggestions.push({
      shiftMemberId: m.shiftMemberId,
      username: m.username,
      suggestedFirstPosition: chosen,
      suggestedSecondPosition: chosen,
      reason: `Late arrival suggestion: paired ${posLabel(chosen, config.firstSlotLabels)} / ${posLabel(chosen, config.secondSlotLabels)} (existing assignments unchanged).`,
    });
  }

  return suggestions;
}
