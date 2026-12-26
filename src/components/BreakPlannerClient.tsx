"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Clock,
  Printer,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Users,
  XCircle,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  detectClockChangeNight,
  formatLondonTime,
  getShiftStartDate,
} from "@/lib/london-time";
import { getChamberTheme } from "@/lib/chamber-theme";
import {
  allocateBreaks,
  computeHalfBalance,
  DEFAULT_ALLOCATION_CONFIG,
} from "@/lib/allocation/engine";
import type {
  AllocationMemberInput,
  AllocationResult,
  SlotPosition,
} from "@/lib/allocation/types";
import type { Chamber, Shift, ShiftMemberWithEmployee } from "@/lib/types";

interface BreakSlotRow {
  id: string;
  shift_id: string;
  chamber_id: string;
  break_no: 1 | 2;
  position: SlotPosition;
  starts_at: string;
  minutes: number;
}

interface AssignmentRow {
  id: string;
  shift_member_id: string;
  break_no: 1 | 2;
  slot_id: string;
  minutes: number;
  source: "auto" | "fixed" | "manual";
  reason: string | null;
  started_at: string | null;
  returned_at: string | null;
}

interface PreferenceRow {
  id: string;
  employee_id: string;
  first_position: SlotPosition | null;
  second_position: SlotPosition | null;
}

interface RequirementRow {
  id: string;
  employee_id: string;
  position: SlotPosition;
  expires_on: string | null;
}

interface FriendGroupRow {
  id: string;
  name: string;
  shift_id: string | null;
  members?: { employee_id: string }[];
}

function makeRequestId(prefix: string): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return `${prefix}:${crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
}

const POSITIONS: SlotPosition[] = [1, 2, 3, 4, 5];

export function BreakPlannerClient({
  initialChambers,
  initialShiftDate,
}: {
  initialChambers: Chamber[];
  initialShiftDate: string;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [shiftDate, setShiftDate] = useState(initialShiftDate);
  const [selectedChamberId, setSelectedChamberId] = useState(initialChambers[0]?.id ?? "");

  const [shift, setShift] = useState<Shift | null>(null);
  const [members, setMembers] = useState<ShiftMemberWithEmployee[]>([]);
  const [allEmployees, setAllEmployees] = useState<{ id: string; username: string }[]>([]);
  const [slots, setSlots] = useState<BreakSlotRow[]>([]);
  const [assignments, setAssignments] = useState<AssignmentRow[]>([]);
  const [preferences, setPreferences] = useState<PreferenceRow[]>([]);
  const [requirements, setRequirements] = useState<RequirementRow[]>([]);
  const [friendGroups, setFriendGroups] = useState<FriendGroupRow[]>([]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [previewPlan, setPreviewPlan] = useState<AllocationResult | null>(null);
  const [selectedSwapIds, setSelectedSwapIds] = useState<string[]>([]);
  const [editingSlotId, setEditingSlotId] = useState<string | null>(null);
  const [editingSlotTime, setEditingSlotTime] = useState("");
  const [activeTab, setActiveTab] = useState<"plan" | "rules">("plan");
  const [searchQuery, setSearchQuery] = useState("");
  const [pairBreaks, setPairBreaks] = useState(true);

  // Rules form states
  const [prefEmpId, setPrefEmpId] = useState("");
  const [prefPos, setPrefPos] = useState<SlotPosition | "">("");
  const [editingReqId, setEditingReqId] = useState<string | null>(null);
  const [reqEmpId, setReqEmpId] = useState("");
  const [reqPos, setReqPos] = useState<SlotPosition>(1);
  const [reqExpires, setReqExpires] = useState("");
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [groupName, setGroupName] = useState("");
  const [groupEmpIds, setGroupEmpIds] = useState<string[]>([]);

  const clockChange = useMemo(() => detectClockChangeNight(shiftDate), [shiftDate]);
  const shiftStartDate = useMemo(() => getShiftStartDate(shiftDate), [shiftDate]);
  const selectedChamber = useMemo(
    () => initialChambers.find((c) => c.id === selectedChamberId) ?? null,
    [initialChambers, selectedChamberId]
  );

  const loadPlannerData = useCallback(
    async (dateISO: string, chamberId: string) => {
      if (!chamberId) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setErrorBanner(null);

      try {
        const { data: ensuredShift, error: shiftErr } = await supabase.rpc("ensure_shift", {
          p_shift_date: dateISO,
          p_request_id: makeRequestId("planner_shift"),
        });
        if (shiftErr) {
          setErrorBanner(shiftErr.message);
          return;
        }
        const loadedShift = ensuredShift as Shift;
        setShift(loadedShift);

        const { data: slotRows, error: slotErr } = await supabase.rpc("ensure_break_slots", {
          p_shift_id: loadedShift.id,
          p_chamber_id: chamberId,
          p_request_id: makeRequestId("planner_slots"),
        });
        if (slotErr) {
          setErrorBanner(slotErr.message);
          return;
        }

        const [
          { data: memberRows, error: mErr },
          { data: empRows },
          { data: prefRows },
          { data: reqRows },
          { data: groupRows },
        ] = await Promise.all([
          supabase
            .from("shift_members")
            .select("*, employee:employees(*)")
            .eq("shift_id", loadedShift.id)
            .eq("chamber_id", chamberId)
            .is("gone_at", null)
            .order("created_at", { ascending: true }),
          supabase.from("employees").select("id, username").eq("active", true).order("username"),
          supabase.from("preferences").select("*"),
          supabase.from("requirements").select("*"),
          supabase
            .from("friend_groups")
            .select("*, members:friend_group_members(employee_id)")
            .or(`shift_id.is.null,shift_id.eq.${loadedShift.id}`),
        ]);

        if (mErr) {
          setErrorBanner(mErr.message);
          return;
        }

        const loadedMembers = (memberRows ?? []) as ShiftMemberWithEmployee[];
        setMembers(loadedMembers);
        setAllEmployees((empRows ?? []) as { id: string; username: string }[]);
        setSlots((slotRows ?? []) as BreakSlotRow[]);
        setPreferences((prefRows ?? []) as PreferenceRow[]);
        setRequirements((reqRows ?? []) as RequirementRow[]);
        setFriendGroups((groupRows ?? []) as FriendGroupRow[]);

        if (loadedMembers.length > 0) {
          const { data: asgnRows, error: aErr } = await supabase
            .from("assignments")
            .select("*")
            .in(
              "shift_member_id",
              loadedMembers.map((m) => m.id)
            );
          if (aErr) {
            setErrorBanner(aErr.message);
            return;
          }
          setAssignments((asgnRows ?? []) as AssignmentRow[]);
        } else {
          setAssignments([]);
        }
      } catch {
        setErrorBanner("Could not load planner data. Check your connection.");
      } finally {
        setLoading(false);
      }
    },
    [supabase]
  );

  useEffect(() => {
    setPreviewPlan(null);
    setSelectedSwapIds([]);
    loadPlannerData(shiftDate, selectedChamberId);
  }, [shiftDate, selectedChamberId, loadPlannerData]);

  // Realtime sync on assignments & break_slots
  useEffect(() => {
    if (!shift?.id || !selectedChamberId) return;
    const channel = supabase
      .channel(`planner-${shift.id}-${selectedChamberId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "assignments" },
        () => loadPlannerData(shiftDate, selectedChamberId)
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "break_slots" },
        () => loadPlannerData(shiftDate, selectedChamberId)
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [supabase, shift?.id, selectedChamberId, shiftDate, loadPlannerData]);

  const slotByKey = useMemo(() => {
    const map = new Map<string, BreakSlotRow>();
    for (const s of slots) map.set(`${s.break_no}:${s.position}`, s);
    return map;
  }, [slots]);

  const slotById = useMemo(() => {
    const map = new Map<string, BreakSlotRow>();
    for (const s of slots) map.set(s.id, s);
    return map;
  }, [slots]);

  const assignmentByMember = useMemo(() => {
    const map = new Map<string, { first?: AssignmentRow; second?: AssignmentRow }>();
    for (const a of assignments) {
      const entry = map.get(a.shift_member_id) ?? {};
      if (a.break_no === 1) entry.first = a;
      else entry.second = a;
      map.set(a.shift_member_id, entry);
    }
    return map;
  }, [assignments]);

  const firstLabels = useMemo(
    () => POSITIONS.map((p) => formatLondonTime(slotByKey.get(`1:${p}`)?.starts_at ?? null)),
    [slotByKey]
  );
  const secondLabels = useMemo(
    () => POSITIONS.map((p) => formatLondonTime(slotByKey.get(`2:${p}`)?.starts_at ?? null)),
    [slotByKey]
  );

  const maxSlotDiff = Number(shift?.settings?.max_slot_diff ?? DEFAULT_ALLOCATION_CONFIG.maxSlotDiff);
  const autoAllocationEnabled = Boolean(shift?.settings?.auto_allocation_enabled ?? false);

  const currentBalances = useMemo(() => {
    const f: Record<SlotPosition, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const s: Record<SlotPosition, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const m of members) {
      if (m.shift_type.toLowerCase() === "infill") continue;
      const entry = assignmentByMember.get(m.id);
      if (entry?.first) {
        const sl = slotById.get(entry.first.slot_id);
        if (sl) f[sl.position] += 1;
      }
      if (entry?.second) {
        const sl = slotById.get(entry.second.slot_id);
        if (sl) s[sl.position] += 1;
      }
    }
    return {
      first: computeHalfBalance(f, maxSlotDiff),
      second: computeHalfBalance(s, maxSlotDiff),
    };
  }, [members, assignmentByMember, slotById, maxSlotDiff]);

  const displayFirstBalance = previewPlan?.firstHalfBalance ?? currentBalances.first;
  const displaySecondBalance = previewPlan?.secondHalfBalance ?? currentBalances.second;

  const infillMembers = useMemo(
    () => members.filter((m) => m.shift_type.toLowerCase() === "infill"),
    [members]
  );
  const tenPmMembers = useMemo(
    () => members.filter((m) => m.shift_type.toLowerCase() === "10pm"),
    [members]
  );
  const mainMembers = useMemo(
    () => members.filter((m) => m.shift_type.toLowerCase() !== "infill" && m.shift_type.toLowerCase() !== "10pm"),
    [members]
  );

  const filteredMainMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return mainMembers;
    return mainMembers.filter(
      (m) =>
        m.employee.username.toLowerCase().includes(q) ||
        (m.employee.display_name ?? "").toLowerCase().includes(q) ||
        (m.station ?? "").toLowerCase().includes(q)
    );
  }, [mainMembers, searchQuery]);

  function buildEngineInputs(): AllocationMemberInput[] {
    const prefMap = new Map<string, PreferenceRow>();
    for (const p of preferences) prefMap.set(p.employee_id, p);

    const activeReqMap = new Map<string, RequirementRow>();
    for (const r of requirements) {
      if (r.expires_on && r.expires_on < shiftDate) continue;
      activeReqMap.set(r.employee_id, r);
    }

    const groupByEmp = new Map<string, { id: string; name: string }>();
    for (const g of friendGroups) {
      for (const gm of g.members ?? []) {
        groupByEmp.set(gm.employee_id, { id: g.id, name: g.name });
      }
    }

    return members.map((m) => {
      const existing = assignmentByMember.get(m.id);
      const pref = prefMap.get(m.employee_id);
      const req = activeReqMap.get(m.employee_id);
      const grp = groupByEmp.get(m.employee_id);

      return {
        shiftMemberId: m.id,
        employeeId: m.employee_id,
        username: m.employee.username,
        shiftType: m.shift_type,
        alreadyAssignedFirst: existing?.first ? slotById.get(existing.first.slot_id)?.position ?? null : null,
        alreadyAssignedSecond: existing?.second ? slotById.get(existing.second.slot_id)?.position ?? null : null,
        fixedRequirementPosition: req?.position ?? null,
        preferredFirst: pref?.first_position ?? null,
        preferredSecond: pref?.second_position ?? null,
        friendGroupId: grp?.id ?? null,
        friendGroupName: grp?.name ?? null,
      };
    });
  }

  function handleRunAutoAllocate() {
    setErrorBanner(null);
    setStatusBanner(null);
    const result = allocateBreaks(buildEngineInputs(), {
      maxSlotDiff,
      friendGroupMaxSize: Number(shift?.settings?.friend_group_max_size ?? 4),
      firstSlotLabels: firstLabels,
      secondSlotLabels: secondLabels,
    });
    setPreviewPlan(result);
    setStatusBanner(
      `Preview ready for ${result.assignments.length} staff (${result.conflicts.length} warnings, ${result.swapsApplied} improving swaps). Click Apply Plan to save.`
    );
  }

  async function handleApplyPlan() {
    if (!shift || !selectedChamberId || !previewPlan) return;
    setErrorBanner(null);
    setStatusBanner(null);
    setSaving(true);

    try {
      const items: {
        shift_member_id: string;
        break_no: number;
        slot_id: string;
        minutes: number;
        source: string;
        reason: string;
      }[] = [];

      for (const a of previewPlan.assignments) {
        if (a.source === "manual" && a.shiftType.toLowerCase() === "10pm") continue;
        if (a.firstPosition) {
          const s1 = slotByKey.get(`1:${a.firstPosition}`);
          if (s1) {
            items.push({
              shift_member_id: a.shiftMemberId,
              break_no: 1,
              slot_id: s1.id,
              minutes: a.firstMinutes,
              source: a.source,
              reason: a.reason,
            });
          }
        }
        if (a.secondPosition) {
          const s2 = slotByKey.get(`2:${a.secondPosition}`);
          if (s2) {
            items.push({
              shift_member_id: a.shiftMemberId,
              break_no: 2,
              slot_id: s2.id,
              minutes: a.secondMinutes,
              source: a.source,
              reason: a.reason,
            });
          }
        }
      }

      const { error: rpcError } = await supabase.rpc("apply_allocations", {
        p_shift_id: shift.id,
        p_chamber_id: selectedChamberId,
        p_items: items,
        p_request_id: makeRequestId("apply_plan"),
      });

      if (rpcError) {
        setErrorBanner(rpcError.message);
        return;
      }

      setPreviewPlan(null);
      setStatusBanner(`Saved break plan (${items.length} break slots written).`);
      await loadPlannerData(shiftDate, selectedChamberId);
    } catch {
      setErrorBanner("Failed to save break plan. Check your connection.");
    } finally {
      setSaving(false);
    }
  }

  async function handleAssignPairedSlot(
    member: ShiftMemberWithEmployee,
    position: SlotPosition
  ) {
    const slot1 = slotByKey.get(`1:${position}`);
    const slot2 = slotByKey.get(`2:${position}`);
    if (!slot1) return;
    setErrorBanner(null);
    setStatusBanner(null);
    setSaving(true);

    try {
      const { data: res1, error: err1 } = await supabase.rpc("override_assignment", {
        p_shift_member_id: member.id,
        p_expected_version: member.version,
        p_break_no: 1,
        p_slot_id: slot1.id,
        p_minutes: slot1.minutes,
        p_source: "manual",
        p_reason: `Manager assigned ${formatLondonTime(slot1.starts_at)}`,
        p_request_id: makeRequestId("pair_b1"),
      });
      if (err1) {
        setErrorBanner(err1.message);
        return;
      }
      const r1 = res1 as { status: string; message?: string };
      if (r1.status === "conflict") {
        setErrorBanner(r1.message ?? "Updated on another device. Refreshing…");
        await loadPlannerData(shiftDate, selectedChamberId);
        return;
      }

      if (pairBreaks && slot2) {
        const { error: err2 } = await supabase.rpc("override_assignment", {
          p_shift_member_id: member.id,
          p_expected_version: member.version + 1,
          p_break_no: 2,
          p_slot_id: slot2.id,
          p_minutes: slot2.minutes,
          p_source: "manual",
          p_reason: `Manager paired ${formatLondonTime(slot2.starts_at)}`,
          p_request_id: makeRequestId("pair_b2"),
        });
        if (err2) {
          setErrorBanner(err2.message);
          await loadPlannerData(shiftDate, selectedChamberId);
          return;
        }
        setStatusBanner(
          `Assigned ${member.employee.username} to ${formatLondonTime(slot1.starts_at)} / ${formatLondonTime(slot2.starts_at)}.`
        );
      } else {
        setStatusBanner(`Assigned ${member.employee.username} 1st break to ${formatLondonTime(slot1.starts_at)}.`);
      }

      await loadPlannerData(shiftDate, selectedChamberId);
    } finally {
      setSaving(false);
    }
  }

  async function handleUpdateStation(member: ShiftMemberWithEmployee, stationValue: string) {
    const cleaned = stationValue.trim();
    if ((member.station ?? "") === cleaned) return;
    setErrorBanner(null);

    const { data, error: rpcError } = await supabase.rpc("update_shift_member", {
      p_shift_member_id: member.id,
      p_expected_version: member.version,
      p_station: cleaned || null,
      p_clear_station: cleaned === "",
      p_reason: "Updated station on Break Planner",
      p_request_id: makeRequestId("planner_station"),
    });
    if (rpcError) {
      setErrorBanner(rpcError.message);
      return;
    }
    const res = data as { status: string; message?: string };
    if (res.status === "conflict") {
      setErrorBanner(res.message ?? "Updated on another device. Refreshing…");
    }
    await loadPlannerData(shiftDate, selectedChamberId);
  }

  async function handleAssignSlot(
    member: ShiftMemberWithEmployee,
    breakNo: 1 | 2,
    position: SlotPosition,
    minutes?: number
  ) {
    const slot = slotByKey.get(`${breakNo}:${position}`);
    if (!slot) return;
    setErrorBanner(null);
    setStatusBanner(null);
    setSaving(true);

    try {
      const { data, error: rpcError } = await supabase.rpc("override_assignment", {
        p_shift_member_id: member.id,
        p_expected_version: member.version,
        p_break_no: breakNo,
        p_slot_id: slot.id,
        p_minutes: minutes ?? (member.shift_type.toLowerCase() === "10pm" ? 50 : slot.minutes),
        p_source: "manual",
        p_reason:
          member.shift_type.toLowerCase() === "10pm"
            ? `Manager picked 10PM starter slot ${formatLondonTime(slot.starts_at)}`
            : `Manager override to ${formatLondonTime(slot.starts_at)}`,
        p_request_id: makeRequestId("override"),
      });

      if (rpcError) {
        setErrorBanner(rpcError.message);
        return;
      }
      const res = data as { status: string; message?: string };
      if (res.status === "conflict") {
        setErrorBanner(res.message ?? "Updated on another device. Refreshing…");
      } else {
        setStatusBanner(`Updated ${member.employee.username} break ${breakNo} to ${formatLondonTime(slot.starts_at)}.`);
      }
      await loadPlannerData(shiftDate, selectedChamberId);
    } finally {
      setSaving(false);
    }
  }

  async function handleSwapSelected() {
    if (selectedSwapIds.length < 2) return;
    setErrorBanner(null);
    setStatusBanner(null);
    setSaving(true);

    try {
      const selected = selectedSwapIds
        .map((id) => members.find((m) => m.id === id))
        .filter((m): m is ShiftMemberWithEmployee => Boolean(m));

      const swaps: {
        shift_member_id: string;
        expected_version: number;
        break_no: number;
        slot_id: string;
        minutes: number;
      }[] = [];

      // Rotate assignments cyclically across the selected people in one transaction
      for (let i = 0; i < selected.length; i++) {
        const targetMember = selected[i];
        const donorMember = selected[(i + 1) % selected.length];
        const donorAssign = assignmentByMember.get(donorMember.id);
        if (donorAssign?.first) {
          swaps.push({
            shift_member_id: targetMember.id,
            expected_version: targetMember.version,
            break_no: 1,
            slot_id: donorAssign.first.slot_id,
            minutes: donorAssign.first.minutes,
          });
        }
        if (donorAssign?.second) {
          swaps.push({
            shift_member_id: targetMember.id,
            expected_version: targetMember.version,
            break_no: 2,
            slot_id: donorAssign.second.slot_id,
            minutes: donorAssign.second.minutes,
          });
        }
      }

      if (swaps.length < 2) {
        setErrorBanner("Select people who already have assigned breaks to swap.");
        return;
      }

      const { data, error: rpcError } = await supabase.rpc("swap_assignments", {
        p_swaps: swaps,
        p_reason: `Swapped ${selected.map((s) => s.employee.username).join(" ↔ ")}`,
        p_request_id: makeRequestId("swap"),
      });

      if (rpcError) {
        setErrorBanner(rpcError.message);
        return;
      }
      const res = data as { status: string; message?: string };
      if (res.status === "conflict") {
        setErrorBanner(res.message ?? "Conflict detected. Refreshing…");
      } else {
        setStatusBanner(`Swapped breaks for ${selected.length} staff in one transaction.`);
        setSelectedSwapIds([]);
      }
      await loadPlannerData(shiftDate, selectedChamberId);
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveSlotTime(slotId: string) {
    if (!/^\d{2}:\d{2}$/.test(editingSlotTime)) {
      setErrorBanner("Enter time as HH:MM (e.g. 21:00 or 03:40).");
      return;
    }
    setSaving(true);
    try {
      const { error: rpcError } = await supabase.rpc("update_break_slot_time", {
        p_slot_id: slotId,
        p_hhmm: editingSlotTime,
        p_reason: clockChange ? "Clock-change night adjustment" : "Manual slot time edit",
        p_request_id: makeRequestId("slot_time"),
      });
      if (rpcError) {
        setErrorBanner(rpcError.message);
        return;
      }
      setEditingSlotId(null);
      setStatusBanner(`Updated slot time to ${editingSlotTime}.`);
      await loadPlannerData(shiftDate, selectedChamberId);
    } finally {
      setSaving(false);
    }
  }

  async function handleSavePreference(e: React.FormEvent) {
    e.preventDefault();
    if (!prefEmpId) return;
    const posVal = prefPos === "" ? null : Number(prefPos);
    const { error: rpcError } = await supabase.rpc("upsert_preference", {
      p_employee_id: prefEmpId,
      p_first_position: posVal,
      p_second_position: posVal,
    });
    if (rpcError) {
      setErrorBanner(rpcError.message);
      return;
    }
    setStatusBanner("Preference saved.");
    setPrefEmpId("");
    setPrefPos("");
    await loadPlannerData(shiftDate, selectedChamberId);
  }

  async function handleSaveRequirement(e: React.FormEvent) {
    e.preventDefault();
    if (!reqEmpId) return;
    const { error: rpcError } = await supabase.rpc("upsert_requirement", {
      p_employee_id: reqEmpId,
      p_position: reqPos,
      p_expires_on: reqExpires || null,
      p_requirement_id: editingReqId,
    });
    if (rpcError) {
      setErrorBanner(rpcError.message);
      return;
    }
    setStatusBanner(
      reqExpires
        ? `Fixed requirement saved until ${reqExpires}.`
        : "Permanent fixed requirement saved (applies every shift, no medical reason stored)."
    );
    setEditingReqId(null);
    setReqEmpId("");
    setReqPos(1);
    setReqExpires("");
    await loadPlannerData(shiftDate, selectedChamberId);
  }

  async function handleDeleteRequirement(reqId: string) {
    const { error: rpcError } = await supabase.rpc("delete_requirement", {
      p_requirement_id: reqId,
    });
    if (rpcError) {
      setErrorBanner(rpcError.message);
      return;
    }
    setStatusBanner("Fixed requirement removed.");
    if (editingReqId === reqId) {
      setEditingReqId(null);
      setReqEmpId("");
      setReqExpires("");
    }
    await loadPlannerData(shiftDate, selectedChamberId);
  }

  async function handleClearPreference(employeeId: string) {
    const { error: rpcError } = await supabase.rpc("upsert_preference", {
      p_employee_id: employeeId,
      p_first_position: null,
      p_second_position: null,
    });
    if (rpcError) {
      setErrorBanner(rpcError.message);
      return;
    }
    setStatusBanner("Preference cleared.");
    await loadPlannerData(shiftDate, selectedChamberId);
  }

  async function handleSaveGroup(e: React.FormEvent) {
    e.preventDefault();
    if (!groupName.trim() || groupEmpIds.length === 0) return;
    const { error: rpcError } = await supabase.rpc("upsert_friend_group", {
      p_name: groupName.trim(),
      p_employee_ids: groupEmpIds,
      p_shift_id: null,
      p_group_id: editingGroupId,
    });
    if (rpcError) {
      setErrorBanner(rpcError.message);
      return;
    }
    setStatusBanner(
      editingGroupId
        ? `Updated friend group "${groupName.trim()}".`
        : `Saved permanent friend group "${groupName.trim()}".`
    );
    setEditingGroupId(null);
    setGroupName("");
    setGroupEmpIds([]);
    await loadPlannerData(shiftDate, selectedChamberId);
  }

  async function handleDeleteGroup(groupId: string, name: string) {
    const { error: rpcError } = await supabase.rpc("delete_friend_group", {
      p_group_id: groupId,
    });
    if (rpcError) {
      setErrorBanner(rpcError.message);
      return;
    }
    setStatusBanner(`Deleted friend group "${name}".`);
    if (editingGroupId === groupId) {
      setEditingGroupId(null);
      setGroupName("");
      setGroupEmpIds([]);
    }
    await loadPlannerData(shiftDate, selectedChamberId);
  }

  const employeeNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of allEmployees) map.set(e.id, e.username);
    for (const m of members) map.set(m.employee_id, m.employee.username);
    return map;
  }, [allEmployees, members]);

  /**
   * Same-chamber friend group suggestions ONLY.
   * Friends in another chamber are intentionally excluded so one chamber's break
   * never affects or modifies another chamber.
   */
  const sameChamberFriendHints = useMemo(() => {
    const byEmployee = new Map<string, { groupName: string; friends: string[] }[]>();
    const currentMemberByEmp = new Map<string, ShiftMemberWithEmployee>();
    for (const m of members) currentMemberByEmp.set(m.employee_id, m);

    for (const g of friendGroups) {
      const sameChamberEmpIds = (g.members ?? [])
        .map((gm) => gm.employee_id)
        .filter((empId) => currentMemberByEmp.has(empId));

      if (sameChamberEmpIds.length < 2) continue;

      for (const empId of sameChamberEmpIds) {
        const friends = sameChamberEmpIds
          .filter((id) => id !== empId)
          .map((id) => {
            const fm = currentMemberByEmp.get(id)!;
            const fa = assignmentByMember.get(fm.id)?.first;
            const pos = fa ? slotById.get(fa.slot_id)?.position : null;
            const timeStr = pos ? firstLabels[pos - 1] : "unassigned";
            return `${fm.employee.username} (${timeStr})`;
          });

        const list = byEmployee.get(empId) ?? [];
        list.push({ groupName: g.name, friends });
        byEmployee.set(empId, list);
      }
    }
    return byEmployee;
  }, [friendGroups, members, assignmentByMember, slotById, firstLabels]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Break Planner</h1>
          <p className="text-sm text-slate-600">
            {selectedChamber?.name ?? "Chamber"} ·{" "}
            <span className="font-mono font-semibold text-slate-900">DD {shiftDate}</span> (starts
            18:00 on <span className="font-mono">{shiftStartDate}</span>) ·{" "}
            {mainMembers.length} main · {tenPmMembers.length} 10PM ·{" "}
            <span className="text-indigo-700 font-medium">{infillMembers.length} infill (excluded)</span>
          </p>
        </div>

        <div className="no-print flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
            <span>DD</span>
            <input
              type="date"
              value={shiftDate}
              onChange={(e) => setShiftDate(e.target.value)}
              className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900"
            />
          </label>
          <button
            type="button"
            onClick={() => loadPlannerData(shiftDate, selectedChamberId)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Printer className="h-3.5 w-3.5" />
            <span>Print plan</span>
          </button>
        </div>
      </div>

      {/* DST warning */}
      {clockChange && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          <div>
            <div className="font-bold">Clock-change night — review slot times</div>
            <p className="mt-0.5 text-amber-900">{clockChange.message} Click any slot time below to edit it for tonight.</p>
          </div>
        </div>
      )}

      {/* Chamber switcher & mode tabs */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          {initialChambers.map((c) => {
            const cTheme = getChamberTheme(c.name);
            const active = c.id === selectedChamberId;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedChamberId(c.id)}
                className={`min-h-[42px] rounded-xl border px-5 text-sm font-bold transition ${
                  active ? cTheme.activeButton : cTheme.inactiveButton
                }`}
              >
                {c.name}
              </button>
            );
          })}
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setActiveTab("plan")}
            className={`min-h-[42px] rounded-lg px-4 text-sm font-semibold ${
              activeTab === "plan" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"
            }`}
          >
            Plan &amp; Balance
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("rules")}
            className={`min-h-[42px] rounded-lg px-4 text-sm font-semibold ${
              activeTab === "rules" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"
            }`}
          >
            Preferences &amp; Groups
          </button>
        </div>
      </div>

      {/* Banners */}
      {errorBanner && (
        <div role="alert" className="no-print flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-900">
          <XCircle className="h-4 w-4 shrink-0" />
          <span>{errorBanner}</span>
        </div>
      )}
      {statusBanner && (
        <div className="no-print flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{statusBanner}</span>
        </div>
      )}

      {/* Slot Balance Strip */}
      <div className="grid gap-4 lg:grid-cols-2">
        {([
          { label: "1st Break Half", breakNo: 1 as const, stats: displayFirstBalance, labels: firstLabels },
          { label: "2nd Break Half", breakNo: 2 as const, stats: displaySecondBalance, labels: secondLabels },
        ]).map((half) => (
          <div key={half.breakNo} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wide text-slate-600">
                {half.label} {previewPlan ? "(Preview)" : ""}
              </span>
              <span className="text-xs text-slate-500">
                Avg: <strong className="text-slate-900">{half.stats.average}</strong> (limit ±{maxSlotDiff})
              </span>
            </div>
            <div className="grid grid-cols-5 gap-2">
              {POSITIONS.map((pos, idx) => {
                const slot = slotByKey.get(`${half.breakNo}:${pos}`);
                const count = half.stats.counts[pos];
                const bad = half.stats.outOfBalancePositions.includes(pos);
                const isEditing = editingSlotId === slot?.id;
                return (
                  <div
                    key={pos}
                    className={`rounded-lg border p-2 text-center ${
                      bad
                        ? "border-red-300 bg-red-50 text-red-900"
                        : "border-slate-200 bg-slate-50 text-slate-900"
                    }`}
                  >
                    {isEditing && slot ? (
                      <div className="space-y-1">
                        <input
                          type="text"
                          value={editingSlotTime}
                          onChange={(e) => setEditingSlotTime(e.target.value)}
                          placeholder="HH:MM"
                          className="w-full rounded border border-slate-300 bg-white px-1 py-0.5 text-center font-mono text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => handleSaveSlotTime(slot.id)}
                          className="w-full rounded bg-slate-900 py-0.5 text-[10px] font-semibold text-white"
                        >
                          Save
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          if (!slot) return;
                          setEditingSlotId(slot.id);
                          setEditingSlotTime(half.labels[idx]);
                        }}
                        className="w-full font-mono text-xs font-semibold text-slate-600 hover:text-slate-900"
                        title="Click to edit slot time"
                      >
                        {half.labels[idx]}
                      </button>
                    )}
                    <div className="mt-1 text-xl font-bold">{count}</div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Conflicts / Manager prompts */}
      {previewPlan && previewPlan.conflicts.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-2">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-950">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <span>Manager review needed before applying ({previewPlan.conflicts.length})</span>
          </div>
          <ul className="list-disc pl-5 text-xs text-amber-900 space-y-1">
            {previewPlan.conflicts.map((c, idx) => (
              <li key={idx}>{c.message}</li>
            ))}
          </ul>
        </div>
      )}

      {activeTab === "plan" ? (
        <>
          {/* Action bar (manual station-by-station mode by default) */}
          <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Find by station or username…"
                className="min-h-[42px] w-64 rounded-lg border border-slate-300 bg-slate-50 px-3 text-sm focus:border-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />

              <label className="flex min-h-[42px] cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800">
                <input
                  type="checkbox"
                  checked={pairBreaks}
                  onChange={(e) => setPairBreaks(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                <span>Pair 1st &amp; 2nd break</span>
              </label>

              {autoAllocationEnabled ? (
                <>
                  <button
                    type="button"
                    disabled={saving || members.length === 0}
                    onClick={handleRunAutoAllocate}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>Run Auto-Allocate</span>
                  </button>

                  {previewPlan && (
                    <>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={handleApplyPlan}
                        className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-emerald-700 px-4 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        <span>{saving ? "Applying…" : "Apply Plan"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewPlan(null)}
                        className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Discard preview
                      </button>
                    </>
                  )}
                </>
              ) : (
                <span className="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600">
                  Manual mode (auto-allocate off in Settings)
                </span>
              )}
            </div>

            {selectedSwapIds.length > 0 && (
              <button
                type="button"
                disabled={saving || selectedSwapIds.length < 2}
                onClick={handleSwapSelected}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-indigo-700 px-4 text-sm font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
              >
                <ArrowLeftRight className="h-4 w-4" />
                <span>Swap selected ({selectedSwapIds.length})</span>
              </button>
            )}
          </div>

          {/* 10PM Starters Picker (never auto-assigned) */}
          {tenPmMembers.length > 0 && (
            <section className="rounded-xl border border-sky-200 bg-sky-50/70 p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-bold text-sky-950">
                <Clock className="h-4 w-4 text-sky-700" />
                <span>10PM Starters — manager picks break (never auto-assigned)</span>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {tenPmMembers.map((m) => {
                  const chosen = assignmentByMember.get(m.id)?.second;
                  const chosenPos = chosen ? slotById.get(chosen.slot_id)?.position : null;
                  return (
                    <div key={m.id} className="flex items-center justify-between gap-2 rounded-lg border border-sky-200 bg-white p-3">
                      <div>
                        <div className="font-mono text-sm font-bold text-slate-900">{m.employee.username}</div>
                        <div className="text-xs text-slate-500">50 min break</div>
                      </div>
                      <div className="flex gap-1.5">
                        {([4, 5] as const).map((pos) => (
                          <button
                            key={pos}
                            type="button"
                            onClick={() => handleAssignSlot(m, 2, pos, 50)}
                            className={`min-h-[36px] rounded-lg px-2.5 text-xs font-semibold ${
                              chosenPos === pos
                                ? "bg-sky-700 text-white"
                                : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                            }`}
                          >
                            {secondLabels[pos - 1]}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Main Plan Table */}
          <section className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
                  <tr>
                    <th className="no-print px-3 py-3 w-10">Swap</th>
                    <th className="px-4 py-3">Username</th>
                    <th className="px-3 py-3">Station</th>
                    <th className="px-3 py-3">Shift</th>
                    <th className="px-4 py-3">1st Break (tap to assign)</th>
                    <th className="px-4 py-3">2nd Break</th>
                    <th className="px-4 py-3">Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredMainMembers.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-500">
                        {mainMembers.length === 0
                          ? "No main shift staff on this chamber yet. Add staff in Shift Setup first."
                          : "No staff match that station or username search."}
                      </td>
                    </tr>
                  ) : (
                    filteredMainMembers.map((m) => {
                      const preview = previewPlan?.assignments.find((a) => a.shiftMemberId === m.id);
                      const existing = assignmentByMember.get(m.id);
                      const pos1 = preview?.firstPosition ?? (existing?.first ? slotById.get(existing.first.slot_id)?.position : null) ?? null;
                      const pos2 = preview?.secondPosition ?? (existing?.second ? slotById.get(existing.second.slot_id)?.position : null) ?? null;
                      const reason = preview?.reason ?? existing?.first?.reason ?? "—";
                      const isChecked = selectedSwapIds.includes(m.id);

                      return (
                        <tr key={m.id} className={preview ? "bg-emerald-50/30" : "hover:bg-slate-50"}>
                          <td className="no-print px-3 py-2.5">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) =>
                                setSelectedSwapIds((prev) =>
                                  e.target.checked ? [...prev, m.id] : prev.filter((id) => id !== m.id)
                                )
                              }
                              className="h-4 w-4 rounded border-slate-300"
                              aria-label={`Select ${m.employee.username} to swap`}
                            />
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="font-mono font-bold text-slate-900">
                              {m.employee.username}
                            </div>
                            {(sameChamberFriendHints.get(m.employee_id) ?? []).map((hint) => (
                              <div
                                key={hint.groupName}
                                className="mt-0.5 inline-flex flex-wrap items-center gap-1 rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-800 border border-sky-200"
                              >
                                <span className="font-semibold">{hint.groupName}:</span>
                                <span>{hint.friends.join(", ")}</span>
                              </div>
                            ))}
                          </td>
                          <td className="px-3 py-2.5">
                            <input
                              type="text"
                              defaultValue={m.station ?? ""}
                              onBlur={(e) => handleUpdateStation(m, e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.currentTarget.blur();
                                }
                              }}
                              placeholder="e.g. A12"
                              className="w-20 min-h-[34px] rounded border border-slate-300 bg-white px-2 font-mono text-xs font-semibold uppercase"
                            />
                          </td>
                          <td className="px-3 py-2.5 uppercase text-xs font-semibold text-slate-600">
                            <div>{m.shift_type}</div>
                            {m.expected_end_at && (
                              <span className="mt-0.5 inline-flex rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold normal-case text-amber-900">
                                Ends {formatLondonTime(m.expected_end_at)} (no break)
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex flex-wrap gap-1">
                              {POSITIONS.map((p, i) => (
                                <button
                                  key={p}
                                  type="button"
                                  disabled={saving}
                                  onClick={() => handleAssignPairedSlot(m, p)}
                                  className={`min-h-[34px] rounded px-2 font-mono text-xs font-semibold transition ${
                                    pos1 === p
                                      ? "bg-slate-900 text-white shadow-xs"
                                      : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                                  }`}
                                >
                                  {firstLabels[i]}
                                </button>
                              ))}
                            </div>
                          </td>
                          <td className="px-4 py-2.5">
                            <select
                              value={pos2 ?? ""}
                              onChange={(e) =>
                                e.target.value && handleAssignSlot(m, 2, Number(e.target.value) as SlotPosition)
                              }
                              className="min-h-[34px] rounded border border-slate-300 bg-white px-2 font-mono text-xs font-semibold"
                            >
                              <option value="">—</option>
                              {POSITIONS.map((p, i) => (
                                <option key={p} value={p}>{secondLabels[i]}</option>
                              ))}
                            </select>
                          </td>
                          <td className="px-4 py-2.5 text-xs text-slate-600">{reason}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        /* RULES & GROUPS TAB */
        <div className="grid gap-5 lg:grid-cols-3">
          {/* Preferences */}
          <div className="space-y-4">
            <form onSubmit={handleSavePreference} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
              <h2 className="text-sm font-bold text-slate-900">Preferred Slot</h2>
              <p className="text-xs text-slate-500">Applies every shift when available.</p>
              <select
                required
                value={prefEmpId}
                onChange={(e) => setPrefEmpId(e.target.value)}
                className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
              >
                <option value="">Select staff…</option>
                {allEmployees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.username}
                  </option>
                ))}
              </select>
              <select
                value={prefPos}
                onChange={(e) => setPrefPos(e.target.value === "" ? "" : (Number(e.target.value) as SlotPosition))}
                className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
              >
                <option value="">No preference</option>
                {POSITIONS.map((p, i) => (
                  <option key={p} value={p}>
                    Slot {p} ({firstLabels[i]} / {secondLabels[i]})
                  </option>
                ))}
              </select>
              <button type="submit" className="w-full min-h-[40px] rounded-lg bg-slate-900 text-sm font-semibold text-white">
                Save preference
              </button>
            </form>

            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-2">
              <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Saved Preferences ({preferences.filter((p) => p.first_position).length})
              </div>
              {preferences.filter((p) => p.first_position).length === 0 ? (
                <p className="text-xs text-slate-400">No saved preferences yet.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {preferences
                    .filter((p) => p.first_position)
                    .map((p) => (
                      <div key={p.id} className="flex items-center justify-between py-2 text-xs">
                        <div>
                          <div className="font-mono font-bold text-slate-900">
                            {employeeNameMap.get(p.employee_id) ?? "Unknown"}
                          </div>
                          <div className="text-slate-500">
                            Slot {p.first_position} ({firstLabels[(p.first_position ?? 1) - 1]})
                          </div>
                        </div>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setPrefEmpId(p.employee_id);
                              setPrefPos(p.first_position ?? "");
                            }}
                            className="rounded border border-slate-300 px-2 py-1 font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleClearPreference(p.employee_id)}
                            className="rounded border border-red-200 px-2 py-1 font-semibold text-red-700 hover:bg-red-50"
                          >
                            Clear
                          </button>
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>

          {/* Fixed Requirements (permanent when expiry blank; no medical reason) */}
          <div className="space-y-4">
            <form onSubmit={handleSaveRequirement} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
              <div className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                <ShieldCheck className="h-4 w-4 text-purple-700" />
                <span>{editingReqId ? "Edit Fixed Requirement" : "Fixed Requirement"}</span>
              </div>
              <p className="text-xs text-slate-500">
                Leave expiry blank to keep it <strong>permanent (every shift they work)</strong>.
                Beats friend groups. No medical reason is stored.
              </p>
              <select
                required
                value={reqEmpId}
                onChange={(e) => setReqEmpId(e.target.value)}
                className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
              >
                <option value="">Select staff…</option>
                {allEmployees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.username}
                  </option>
                ))}
              </select>
              <select
                value={reqPos}
                onChange={(e) => setReqPos(Number(e.target.value) as SlotPosition)}
                className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
              >
                {POSITIONS.map((p, i) => (
                  <option key={p} value={p}>
                    Slot {p} ({firstLabels[i]} / {secondLabels[i]})
                  </option>
                ))}
              </select>
              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-slate-600">
                  Expires on (leave empty = permanent forever)
                </span>
                <input
                  type="date"
                  value={reqExpires}
                  onChange={(e) => setReqExpires(e.target.value)}
                  className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
                />
              </label>
              <div className="flex gap-2">
                <button type="submit" className="flex-1 min-h-[40px] rounded-lg bg-purple-700 text-sm font-semibold text-white">
                  {editingReqId ? "Update requirement" : "Save requirement"}
                </button>
                {editingReqId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingReqId(null);
                      setReqEmpId("");
                      setReqPos(1);
                      setReqExpires("");
                    }}
                    className="min-h-[40px] rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>

            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-2">
              <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Active Fixed Requirements ({requirements.length})
              </div>
              {requirements.length === 0 ? (
                <p className="text-xs text-slate-400">No fixed requirements saved yet.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {requirements.map((r) => (
                    <div key={r.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                      <div>
                        <div className="font-mono font-bold text-slate-900">
                          {employeeNameMap.get(r.employee_id) ?? "Unknown"}
                        </div>
                        <div className="text-slate-600">
                          Slot {r.position} ({firstLabels[r.position - 1]} / {secondLabels[r.position - 1]})
                        </div>
                        <span
                          className={`mt-0.5 inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            r.expires_on
                              ? "bg-amber-100 text-amber-800"
                              : "bg-purple-100 text-purple-800"
                          }`}
                        >
                          {r.expires_on ? `Until ${r.expires_on}` : "Permanent (every shift)"}
                        </span>
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingReqId(r.id);
                            setReqEmpId(r.employee_id);
                            setReqPos(r.position);
                            setReqExpires(r.expires_on ?? "");
                          }}
                          className="rounded border border-slate-300 px-2 py-1 font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteRequirement(r.id)}
                          className="rounded border border-red-200 px-2 py-1 font-semibold text-red-700 hover:bg-red-50"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Friend Groups */}
          <div className="space-y-4">
            <form onSubmit={handleSaveGroup} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
              <div className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                <Users className="h-4 w-4 text-slate-700" />
                <span>{editingGroupId ? "Edit Friend Group" : "Friend Group (max 4)"}</span>
              </div>
              <p className="text-xs text-slate-500">Permanent groups stay together every shift.</p>
              <input
                type="text"
                required
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="Group name (e.g. Crew A)"
                className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
              />
              <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 p-2 space-y-1">
                {allEmployees.map((e) => (
                  <label key={e.id} className="flex items-center gap-2 text-xs font-mono">
                    <input
                      type="checkbox"
                      checked={groupEmpIds.includes(e.id)}
                      onChange={(ev) =>
                        setGroupEmpIds((prev) =>
                          ev.target.checked
                            ? [...prev, e.id]
                            : prev.filter((id) => id !== e.id)
                        )
                      }
                    />
                    <span>{e.username}</span>
                  </label>
                ))}
              </div>
              <div className="flex gap-2">
                <button type="submit" className="flex-1 min-h-[40px] rounded-lg bg-slate-900 text-sm font-semibold text-white">
                  {editingGroupId ? "Update group" : "Save friend group"}
                </button>
                {editingGroupId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingGroupId(null);
                      setGroupName("");
                      setGroupEmpIds([]);
                    }}
                    className="min-h-[40px] rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>

            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-2">
              <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Existing Friend Groups ({friendGroups.length})
              </div>
              {friendGroups.length === 0 ? (
                <p className="text-xs text-slate-400">No friend groups created yet.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {friendGroups.map((g) => {
                    const empIds = (g.members ?? []).map((gm) => gm.employee_id);
                    const memberNames = empIds.map((id) => employeeNameMap.get(id) ?? "Unknown");
                    return (
                      <div key={g.id} className="flex items-start justify-between gap-2 py-2.5 text-xs">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-slate-900">{g.name}</span>
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                              {g.shift_id ? "This shift" : "Permanent"}
                            </span>
                          </div>
                          <div className="mt-1 font-mono text-[11px] text-slate-600 break-words">
                            {memberNames.length > 0 ? memberNames.join(", ") : "No members"}
                          </div>
                        </div>
                        <div className="flex shrink-0 gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingGroupId(g.id);
                              setGroupName(g.name);
                              setGroupEmpIds(empIds);
                            }}
                            className="rounded border border-slate-300 px-2 py-1 font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteGroup(g.id, g.name)}
                            className="rounded border border-red-200 px-2 py-1 font-semibold text-red-700 hover:bg-red-50"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
