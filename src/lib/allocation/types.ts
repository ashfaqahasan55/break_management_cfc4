export type SlotPosition = 1 | 2 | 3 | 4 | 5;

export interface BurdenWeights {
  "1": number;
  "2": number;
  "3": number;
  "4": number;
  "5": number;
  half_life_shifts: number;
}

export interface AllocationConfig {
  maxSlotDiff: number;
  friendGroupMaxSize: number;
  eightPmPreferredPositions: SlotPosition[];
  unpopularPositions: SlotPosition[];
  burdenWeights: BurdenWeights;
  firstBreakMinutes: number;
  secondBreakMinutes: number;
  tenPmBreakMinutes: number;
  firstSlotLabels: string[];
  secondSlotLabels: string[];
}

export interface HistoricalBreakEntry {
  /** Number of shifts worked since that break (0 = most recent shift). */
  shiftsAgo: number;
  position: SlotPosition;
  wasPreferred: boolean;
}

export interface AllocationMemberInput {
  shiftMemberId: string;
  employeeId: string;
  username: string;
  shiftType: string;
  /** True if the manager already assigned breaks (e.g. locked / already started / chosen 10pm). */
  alreadyAssignedFirst?: SlotPosition | null;
  alreadyAssignedSecond?: SlotPosition | null;
  /** True if this person is a fixed requirement for this night. */
  fixedRequirementPosition?: SlotPosition | null;
  /** Employee's preferred positions (1-5). */
  preferredFirst?: SlotPosition | null;
  preferredSecond?: SlotPosition | null;
  /** Friend group id if the employee belongs to a group. */
  friendGroupId?: string | null;
  friendGroupName?: string | null;
  /** Recent break history for burden calculation. */
  history?: HistoricalBreakEntry[];
}

export interface PlannedAssignment {
  shiftMemberId: string;
  employeeId: string;
  username: string;
  shiftType: string;
  firstPosition: SlotPosition | null;
  secondPosition: SlotPosition | null;
  firstMinutes: number;
  secondMinutes: number;
  source: "fixed" | "auto" | "manual";
  reason: string;
  burdenScore: number;
}

export type ConflictKind =
  | "balance_exceeded"
  | "friend_group_oversized"
  | "friend_group_split_by_fixed"
  | "friend_group_split_for_balance"
  | "unpopular_slot_oversubscribed";

export interface AllocationConflict {
  kind: ConflictKind;
  message: string;
  groupId?: string;
  groupName?: string;
  half?: 1 | 2;
  position?: SlotPosition;
  count?: number;
  average?: number;
}

export interface HalfBalanceStats {
  counts: Record<SlotPosition, number>;
  total: number;
  average: number;
  minAllowed: number;
  maxAllowed: number;
  outOfBalancePositions: SlotPosition[];
}

export interface AllocationResult {
  assignments: PlannedAssignment[];
  /** 10PM starters that were intentionally left unassigned for manager choice. */
  pendingTenPm: AllocationMemberInput[];
  /** Infill staff excluded from break slot balancing. */
  excludedInfill: AllocationMemberInput[];
  firstHalfBalance: HalfBalanceStats;
  secondHalfBalance: HalfBalanceStats;
  conflicts: AllocationConflict[];
  swapsApplied: number;
}

export interface LateArrivalSuggestion {
  shiftMemberId: string;
  username: string;
  suggestedFirstPosition: SlotPosition | null;
  suggestedSecondPosition: SlotPosition | null;
  reason: string;
}
