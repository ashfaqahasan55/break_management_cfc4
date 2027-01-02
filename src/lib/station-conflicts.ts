import { normalizeStationCode } from "./station-paste-parser";

export interface StationMemberRef {
  id: string;
  username: string;
  station: string | null;
}

export interface DuplicateStationGroup<T extends StationMemberRef> {
  baseStation: string;
  displayStation: string;
  members: T[];
}

export interface MemberStationConflict {
  baseStation: string;
  otherUsernames: string[];
}

export interface DuplicateStationsResult<T extends StationMemberRef> {
  conflicts: DuplicateStationGroup<T>[];
  byMemberId: Map<string, MemberStationConflict>;
  membersByBaseStation: Map<string, T[]>;
}

/**
 * Finds all stations currently assigned to 2 or more members.
 * Uses `normalizeStationCode` so case differences, whitespace, `(Left)`/`(Right)`,
 * and trailing `P` suffixes are treated as the same physical station.
 */
export function findDuplicateStations<T extends StationMemberRef>(
  members: T[]
): DuplicateStationsResult<T> {
  const membersByBaseStation = new Map<string, T[]>();

  for (const member of members) {
    const raw = member.station?.trim();
    if (!raw) continue;
    const base = normalizeStationCode(raw);
    if (!base) continue;
    const group = membersByBaseStation.get(base) ?? [];
    group.push(member);
    membersByBaseStation.set(base, group);
  }

  const conflicts: DuplicateStationGroup<T>[] = [];
  const byMemberId = new Map<string, MemberStationConflict>();

  const sortedEntries = [...membersByBaseStation.entries()].sort(([a], [b]) =>
    a.localeCompare(b)
  );

  for (const [baseStation, group] of sortedEntries) {
    if (group.length < 2) continue;

    conflicts.push({
      baseStation,
      displayStation: baseStation,
      members: group,
    });

    for (const member of group) {
      byMemberId.set(member.id, {
        baseStation,
        otherUsernames: group
          .filter((other) => other.id !== member.id)
          .map((other) => other.username),
      });
    }
  }

  return { conflicts, byMemberId, membersByBaseStation };
}

/**
 * Returns existing members already assigned to the candidate station code.
 */
export function findStationOwners<T extends StationMemberRef>(
  membersByBaseStation: Map<string, T[]>,
  candidateStation: string | null | undefined
): T[] {
  const raw = candidateStation?.trim();
  if (!raw) return [];
  const base = normalizeStationCode(raw);
  if (!base) return [];
  return membersByBaseStation.get(base) ?? [];
}

export interface PasteStationRowRef {
  lineNumber: number;
  username: string;
  station: string | null;
  status: string;
}

/**
 * Detects duplicate stations in a paste preview, checking both:
 * 1) other ready rows within the same paste batch, and
 * 2) staff already on the current shift.
 *
 * Returns a Map from `lineNumber` to the list of conflicting usernames.
 */
export function findPasteStationConflicts(
  rows: PasteStationRowRef[],
  existingMembersByBaseStation: Map<string, StationMemberRef[]>
): Map<number, string[]> {
  const result = new Map<number, string[]>();
  const pasteOwnersByBase = new Map<string, { lineNumber: number; username: string }[]>();

  const isReady = (status: string) =>
    status === "ready_existing" || status === "ready_new";

  for (const row of rows) {
    if (!isReady(row.status)) continue;
    const raw = row.station?.trim();
    if (!raw) continue;
    const base = normalizeStationCode(raw);
    if (!base) continue;
    const list = pasteOwnersByBase.get(base) ?? [];
    list.push({ lineNumber: row.lineNumber, username: row.username });
    pasteOwnersByBase.set(base, list);
  }

  for (const row of rows) {
    if (!isReady(row.status)) continue;
    const raw = row.station?.trim();
    if (!raw) continue;
    const base = normalizeStationCode(raw);
    if (!base) continue;

    const others = new Set<string>();
    for (const entry of pasteOwnersByBase.get(base) ?? []) {
      if (entry.lineNumber !== row.lineNumber) {
        others.add(entry.username);
      }
    }
    for (const existing of existingMembersByBaseStation.get(base) ?? []) {
      if (existing.username.toUpperCase() !== row.username.toUpperCase()) {
        others.add(existing.username);
      }
    }

    if (others.size > 0) {
      result.set(row.lineNumber, [...others]);
    }
  }

  return result;
}
