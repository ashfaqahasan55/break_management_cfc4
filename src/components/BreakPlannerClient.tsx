"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  Clock,
  History,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Upload,
  Users,
  XCircle,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  buildDecoratedStationMap,
  computeStationDiff,
  parseGoogleSheetStations,
} from "@/lib/station-paste-parser";
import {
  detectClockChangeNight,
  formatLondonTime,
  getShiftStartDate,
} from "@/lib/london-time";
import { getChamberTheme } from "@/lib/chamber-theme";
import { compareStrings } from "@/lib/sort-utils";
import { BreakHistoryPanel } from "./BreakHistoryPanel";
import { StaffBreakHistoryModal } from "./StaffBreakHistoryModal";
import { UpdateStationsModal } from "./UpdateStationsModal";
import { ActionHistoryBar, UndoToast } from "./ActionHistoryBar";
import { useActionHistory } from "./useActionHistory";
import { useSyncChamberTheme } from "./ChamberThemeProvider";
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

function SearchableStaffSelect({
  employees,
  selectedId,
  onSelect,
  searchQuery,
  onSearchChange,
  ariaLabel,
  employeeNameMap,
  placeholder = "Search staff by username…",
}: {
  employees: { id: string; username: string }[];
  selectedId: string;
  onSelect: (id: string) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  ariaLabel: string;
  employeeNameMap: Map<string, string>;
  placeholder?: string;
}) {
  const q = searchQuery.trim().toLowerCase();
  const filteredEmployees = q
    ? employees.filter((e) => e.username.toLowerCase().includes(q))
    : employees;

  return (
    <div className="space-y-2">
      <input
        type="search"
        aria-label={ariaLabel}
        value={searchQuery}
        onChange={(e) => onSearchChange(e.target.value)}
        placeholder={placeholder}
        className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-slate-50 px-3 text-xs focus:border-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-900/15"
      />
      {selectedId && (
        <div className="flex flex-wrap gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-slate-800">
            {employeeNameMap.get(selectedId) ?? "Unknown"}
            <button
              type="button"
              aria-label={`Clear ${employeeNameMap.get(selectedId) ?? "selected staff"}`}
              onClick={() => onSelect("")}
              className="text-slate-500 hover:text-slate-900"
            >
              ×
            </button>
          </span>
        </div>
      )}
      <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 p-1.5 space-y-0.5">
        {filteredEmployees.length === 0 ? (
          <p className="py-2 text-center text-xs text-slate-400">
            No staff match &ldquo;{searchQuery.trim()}&rdquo;
          </p>
        ) : (
          filteredEmployees.map((e) => {
            const isSelected = e.id === selectedId;
            return (
              <button
                key={e.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => onSelect(e.id)}
                className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left font-mono text-xs transition-colors ${
                  isSelected
                    ? "bg-slate-900 font-semibold text-white"
                    : "text-slate-700 hover:bg-slate-100"
                }`}
              >
                <span>{e.username}</span>
                {isSelected && <span className="text-[10px]">Selected</span>}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

export function BreakPlannerClient({
  initialChambers,
  initialShiftDate,
  initialTab = "plan",
  initialStaffFilter = "",
}: {
  initialChambers: Chamber[];
  initialShiftDate: string;
  initialTab?: "plan" | "rules" | "history";
  initialStaffFilter?: string;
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
  const [liveAutoAllocationEnabled, setLiveAutoAllocationEnabled] = useState<boolean | null>(null);

  const [previewPlan, setPreviewPlan] = useState<AllocationResult | null>(null);
  const [selectedSwapIds, setSelectedSwapIds] = useState<string[]>([]);
  const [editingSlotId, setEditingSlotId] = useState<string | null>(null);
  const [editingSlotTime, setEditingSlotTime] = useState("");
  const [activeTab, setActiveTab] = useState<"plan" | "rules" | "history">(initialTab);
  const [historyStaffFilter] = useState(initialStaffFilter);
  const [historyModalMember, setHistoryModalMember] = useState<ShiftMemberWithEmployee | null>(null);
type QuickPrefValue = SlotPosition | "early" | "late" | null;

function doesPreferenceMatch(pref: QuickPrefValue, pos: SlotPosition | null): boolean {
  if (pref === null || pos === null) return true;
  if (pref === "early") return pos === 1 || pos === 2;
  if (pref === "late") return pos === 3 || pos === 4 || pos === 5;
  return pos === pref;
}

  const [searchQuery, setSearchQuery] = useState("");
  const [slotFilter, setSlotFilter] = useState<string>("all");
  const [earlyLatePrefs, setEarlyLatePrefs] = useState<Record<string, "early" | "late">>({});
  const [sortBy, setSortBy] = useState<
    | "default"
    | "missing_first"
    | "break1_asc"
    | "break1_desc"
    | "station_asc"
    | "station_desc"
    | "new_station_asc"
    | "new_station_desc"
    | "username_asc"
    | "username_desc"
    | "shift_asc"
  >("default");
  const [pairBreaks, setPairBreaks] = useState(true);
  const [showStationModal, setShowStationModal] = useState(false);
  const [stationPasteText, setStationPasteText] = useState("");
  const [showSwapsModal, setShowSwapsModal] = useState(false);
  const [showAllSwapCandidates, setShowAllSwapCandidates] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);

  // Multi-step Undo/Redo history for planner edits + 10s floating toast
  const loadPlannerRef = useRef<() => Promise<void>>(async () => {});
  const canRunPlannerUndo = useCallback(
    () => (typeof navigator !== "undefined" && !navigator.onLine ? "Offline — cannot undo right now." : null),
    []
  );
  const handleAfterPlannerHistory = useCallback(async () => {
    await loadPlannerRef.current();
  }, []);
  const handlePlannerHistoryStatus = useCallback((msg: string) => {
    setErrorBanner(null);
    setStatusBanner(msg);
  }, []);
  const handlePlannerHistoryError = useCallback((msg: string) => {
    setStatusBanner(null);
    setErrorBanner(msg);
  }, []);
  const plannerHistory = useActionHistory({
    maxSize: 20,
    toastSeconds: 10,
    canRun: canRunPlannerUndo,
    onAfterChange: handleAfterPlannerHistory,
    onStatus: handlePlannerHistoryStatus,
    onError: handlePlannerHistoryError,
    setBusy: setSaving,
    busy: saving,
  });
  const pushPlannerUndo = plannerHistory.push;

  const fetchMemberVersions = useCallback(
    async (ids: string[]): Promise<Map<string, number>> => {
      const uniqueIds = Array.from(new Set(ids));
      const map = new Map<string, number>();
      if (uniqueIds.length === 0) return map;
      const { data, error } = await supabase
        .from("shift_members")
        .select("id, version")
        .in("id", uniqueIds);
      if (error) throw new Error(error.message);
      for (const row of (data ?? []) as { id: string; version: number }[]) {
        map.set(row.id, row.version);
      }
      return map;
    },
    [supabase]
  );

  // Rules form states
  const [prefEmpId, setPrefEmpId] = useState("");
  const [prefPos, setPrefPos] = useState<SlotPosition | "">("");
  const [prefStaffSearch, setPrefStaffSearch] = useState("");
  const [editingReqId, setEditingReqId] = useState<string | null>(null);
  const [reqEmpId, setReqEmpId] = useState("");
  const [reqPos, setReqPos] = useState<SlotPosition>(1);
  const [reqExpires, setReqExpires] = useState("");
  const [reqStaffSearch, setReqStaffSearch] = useState("");
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [groupName, setGroupName] = useState("");
  const [groupEmpIds, setGroupEmpIds] = useState<string[]>([]);
  const [groupStaffSearch, setGroupStaffSearch] = useState("");

  const clockChange = useMemo(() => detectClockChangeNight(shiftDate), [shiftDate]);
  const shiftStartDate = useMemo(() => getShiftStartDate(shiftDate), [shiftDate]);
  const selectedChamber = useMemo(
    () => initialChambers.find((c) => c.id === selectedChamberId) ?? null,
    [initialChambers, selectedChamberId]
  );
  useSyncChamberTheme(selectedChamber?.name);

  const shiftRef = useRef<Shift | null>(null);
  const ensuredSlotsKeyRef = useRef<string | null>(null);
  const loadInFlightRef = useRef(false);
  const pendingReloadRef = useRef<{ dateISO: string; chamberId: string } | null>(null);
  const realtimeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    shiftRef.current = shift;
  }, [shift]);

  const loadPlannerData = useCallback(
    async (
      dateISO: string,
      chamberId: string,
      options?: { silent?: boolean; forceRpc?: boolean }
    ) => {
      if (!chamberId) {
        setLoading(false);
        return;
      }

      if (loadInFlightRef.current) {
        pendingReloadRef.current = { dateISO, chamberId };
        return;
      }
      loadInFlightRef.current = true;

      const isInitialForDate =
        !shiftRef.current || shiftRef.current.shift_date !== dateISO;
      const silent = options?.silent ?? !isInitialForDate;

      if (!silent) {
        setLoading(true);
        setErrorBanner(null);
      }

      try {
        let loadedShift = shiftRef.current;
        if (options?.forceRpc || !loadedShift || loadedShift.shift_date !== dateISO) {
          const { data: ensuredShift, error: shiftErr } = await supabase.rpc("ensure_shift", {
            p_shift_date: dateISO,
            p_request_id: makeRequestId("planner_shift"),
          });
          if (shiftErr) {
            setErrorBanner(shiftErr.message);
            return;
          }
          loadedShift = ensuredShift as Shift;
          shiftRef.current = loadedShift;
          setShift(loadedShift);
        }

        if (!loadedShift) return;

        const slotsCacheKey = `${loadedShift.id}:${chamberId}`;
        let loadedSlots: BreakSlotRow[] | null = null;
        if (options?.forceRpc || ensuredSlotsKeyRef.current !== slotsCacheKey) {
          const { data: slotRows, error: slotErr } = await supabase.rpc("ensure_break_slots", {
            p_shift_id: loadedShift.id,
            p_chamber_id: chamberId,
            p_request_id: makeRequestId("planner_slots"),
          });
          if (slotErr) {
            setErrorBanner(slotErr.message);
            return;
          }
          loadedSlots = (slotRows ?? []) as BreakSlotRow[];
          ensuredSlotsKeyRef.current = slotsCacheKey;
        }

        const [
          { data: memberRows, error: mErr },
          { data: empRows },
          { data: prefRows },
          { data: reqRows },
          { data: groupRows },
          { data: autoAllocSetting },
          slotQueryRes,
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
          supabase
            .from("settings")
            .select("value")
            .is("chamber_id", null)
            .eq("key", "auto_allocation_enabled")
            .maybeSingle(),
          loadedSlots
            ? Promise.resolve({ data: loadedSlots })
            : supabase
                .from("break_slots")
                .select("*")
                .eq("shift_id", loadedShift.id)
                .eq("chamber_id", chamberId)
                .order("break_no", { ascending: true })
                .order("position", { ascending: true }),
        ]);

        if (mErr) {
          setErrorBanner(mErr.message);
          return;
        }

        const loadedMembers = (memberRows ?? []) as ShiftMemberWithEmployee[];
        setMembers(loadedMembers);
        setAllEmployees((empRows ?? []) as { id: string; username: string }[]);
        setSlots((slotQueryRes.data ?? []) as BreakSlotRow[]);
        setPreferences((prefRows ?? []) as PreferenceRow[]);
        setRequirements((reqRows ?? []) as RequirementRow[]);
        setFriendGroups((groupRows ?? []) as FriendGroupRow[]);
        if (autoAllocSetting && autoAllocSetting.value !== undefined) {
          setLiveAutoAllocationEnabled(Boolean(autoAllocSetting.value));
        } else {
          setLiveAutoAllocationEnabled(null);
        }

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
        if (!silent) {
          setErrorBanner("Could not load planner data. Check your connection.");
        }
      } finally {
        loadInFlightRef.current = false;
        if (!silent) {
          setLoading(false);
        }
        const pending = pendingReloadRef.current;
        if (pending) {
          pendingReloadRef.current = null;
          void loadPlannerData(pending.dateISO, pending.chamberId, { silent: true });
        }
      }
    },
    [supabase]
  );

  useEffect(() => {
    loadPlannerRef.current = () => loadPlannerData(shiftDate, selectedChamberId);
    setPreviewPlan(null);
    setSelectedSwapIds([]);
    loadPlannerData(shiftDate, selectedChamberId, { silent: false });
  }, [shiftDate, selectedChamberId, loadPlannerData]);

  // Debounced realtime sync on assignments & break_slots
  useEffect(() => {
    if (!shift?.id || !selectedChamberId) return;
    const scheduleRefresh = () => {
      if (realtimeTimerRef.current) {
        clearTimeout(realtimeTimerRef.current);
      }
      realtimeTimerRef.current = setTimeout(() => {
        realtimeTimerRef.current = null;
        void loadPlannerData(shiftDate, selectedChamberId, { silent: true });
      }, 300);
    };

    const channel = supabase
      .channel(`planner-${shift.id}-${selectedChamberId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "assignments" },
        scheduleRefresh
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "break_slots",
          filter: `shift_id=eq.${shift.id}`,
        },
        scheduleRefresh
      )
      .subscribe();

    return () => {
      if (realtimeTimerRef.current) {
        clearTimeout(realtimeTimerRef.current);
        realtimeTimerRef.current = null;
      }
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
  const autoAllocationEnabled =
    liveAutoAllocationEnabled ?? Boolean(shift?.settings?.auto_allocation_enabled ?? false);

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

  const earlyLateStorageKey = `bp_early_late_${shiftDate}_${selectedChamberId}`;

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(earlyLateStorageKey);
      setEarlyLatePrefs(raw ? (JSON.parse(raw) as Record<string, "early" | "late">) : {});
    } catch {
      setEarlyLatePrefs({});
    }
  }, [earlyLateStorageKey]);

  const getEffectivePref = useCallback(
    (employeeId: string): QuickPrefValue => {
      const el = earlyLatePrefs[employeeId];
      if (el) return el;
      const dbPref = preferences.find((p) => p.employee_id === employeeId);
      return dbPref?.first_position ?? null;
    },
    [earlyLatePrefs, preferences]
  );

  const getMemberPositions = useCallback(
    (m: ShiftMemberWithEmployee) => {
      const preview = previewPlan?.assignments.find((a) => a.shiftMemberId === m.id);
      const existing = assignmentByMember.get(m.id);
      const pos1 =
        preview?.firstPosition ??
        (existing?.first ? slotById.get(existing.first.slot_id)?.position : null) ??
        null;
      const pos2 =
        preview?.secondPosition ??
        (existing?.second ? slotById.get(existing.second.slot_id)?.position : null) ??
        null;
      return { pos1, pos2 };
    },
    [previewPlan, assignmentByMember, slotById]
  );

  const missingBreakSummary = useMemo(() => {
    let missingAny = 0;
    let missingFirst = 0;
    let missingSecond = 0;
    for (const m of mainMembers) {
      const { pos1, pos2 } = getMemberPositions(m);
      if (pos1 === null) missingFirst += 1;
      if (pos2 === null) missingSecond += 1;
      if (pos1 === null || pos2 === null) missingAny += 1;
    }
    const missingTenPm = tenPmMembers.filter((m) => !assignmentByMember.get(m.id)?.second).length;
    return { missingAny, missingFirst, missingSecond, missingTenPm };
  }, [mainMembers, tenPmMembers, getMemberPositions, assignmentByMember]);

  const filteredMainMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = mainMembers.filter((m) => {
      if (q) {
        const matchesSearch =
          m.employee.username.toLowerCase().includes(q) ||
          (m.employee.display_name ?? "").toLowerCase().includes(q) ||
          (m.station ?? "").toLowerCase().includes(q) ||
          (m.new_station ?? "").toLowerCase().includes(q);
        if (!matchesSearch) return false;
      }

      if (slotFilter !== "all") {
        const { pos1, pos2 } = getMemberPositions(m);

        if (slotFilter === "unassigned") {
          if (pos1 !== null && pos2 !== null) return false;
        } else if (slotFilter === "prefs_mismatch") {
          const wanted = getEffectivePref(m.employee_id);
          if (wanted === null || pos1 === null || doesPreferenceMatch(wanted, pos1)) return false;
        } else if (slotFilter === "pref:early") {
          if (getEffectivePref(m.employee_id) !== "early") return false;
        } else if (slotFilter === "pref:late") {
          if (getEffectivePref(m.employee_id) !== "late") return false;
        } else if (slotFilter.startsWith("pref:")) {
          const targetPrefPos = Number(slotFilter.slice(5));
          if (getEffectivePref(m.employee_id) !== targetPrefPos) return false;
        } else if (slotFilter.startsWith("b1:")) {
          const targetPos = Number(slotFilter.slice(3));
          if (pos1 !== targetPos) return false;
        } else if (slotFilter.startsWith("b2:")) {
          const targetPos = Number(slotFilter.slice(3));
          if (pos2 !== targetPos) return false;
        }
      }

      return true;
    });

    if (sortBy === "default") return filtered;

    const compareStation = (aVal: string | null | undefined, bVal: string | null | undefined, desc = false) =>
      compareStrings(aVal, bVal, desc ? "desc" : "asc");

    const tieBreak = (a: ShiftMemberWithEmployee, b: ShiftMemberWithEmployee) => {
      const st = compareStation(a.new_station ?? a.station, b.new_station ?? b.station);
      if (st !== 0) return st;
      return compareStrings(a.employee.username, b.employee.username);
    };

    return [...filtered].sort((a, b) => {
      if (sortBy === "missing_first") {
        const aPos = getMemberPositions(a);
        const bPos = getMemberPositions(b);
        const aMissing = aPos.pos1 === null ? 0 : aPos.pos2 === null ? 1 : 2;
        const bMissing = bPos.pos1 === null ? 0 : bPos.pos2 === null ? 1 : 2;
        if (aMissing !== bMissing) return aMissing - bMissing;
        return tieBreak(a, b);
      }
      if (sortBy === "break1_asc" || sortBy === "break1_desc") {
        const aP = getMemberPositions(a).pos1;
        const bP = getMemberPositions(b).pos1;
        if (aP === null && bP === null) return tieBreak(a, b);
        if (aP === null) return 1;
        if (bP === null) return -1;
        if (aP !== bP) return sortBy === "break1_asc" ? aP - bP : bP - aP;
        return tieBreak(a, b);
      }
      if (sortBy === "station_asc") return compareStation(a.station, b.station) || tieBreak(a, b);
      if (sortBy === "station_desc") return compareStation(a.station, b.station, true) || tieBreak(a, b);
      if (sortBy === "new_station_asc") return compareStation(a.new_station, b.new_station) || tieBreak(a, b);
      if (sortBy === "new_station_desc") return compareStation(a.new_station, b.new_station, true) || tieBreak(a, b);
      if (sortBy === "username_asc") return compareStrings(a.employee.username, b.employee.username, "asc");
      if (sortBy === "username_desc") return compareStrings(a.employee.username, b.employee.username, "desc");
      if (sortBy === "shift_asc") {
        const sCmp = compareStrings(a.shift_type, b.shift_type, "asc");
        return sCmp !== 0 ? sCmp : tieBreak(a, b);
      }
      return 0;
    });
  }, [mainMembers, searchQuery, slotFilter, sortBy, getMemberPositions, getEffectivePref]);

  const preferenceSummary = useMemo(() => {
    const byPos = new Map<SlotPosition, { total: number; mismatched: number }>();
    for (const pos of POSITIONS) byPos.set(pos, { total: 0, mismatched: 0 });
    const earlyStat = { total: 0, mismatched: 0 };
    const lateStat = { total: 0, mismatched: 0 };

    let totalRequested = 0;
    let totalMismatched = 0;

    for (const m of mainMembers) {
      const wanted = getEffectivePref(m.employee_id);
      if (!wanted) continue;
      totalRequested += 1;
      const preview = previewPlan?.assignments.find((a) => a.shiftMemberId === m.id);
      const existing = assignmentByMember.get(m.id);
      const pos1 =
        preview?.firstPosition ??
        (existing?.first ? slotById.get(existing.first.slot_id)?.position : null) ??
        null;
      const isMismatch = pos1 !== null && !doesPreferenceMatch(wanted, pos1);
      if (isMismatch) totalMismatched += 1;

      if (wanted === "early") {
        earlyStat.total += 1;
        if (isMismatch) earlyStat.mismatched += 1;
      } else if (wanted === "late") {
        lateStat.total += 1;
        if (isMismatch) lateStat.mismatched += 1;
      } else {
        const entry = byPos.get(wanted)!;
        entry.total += 1;
        if (isMismatch) entry.mismatched += 1;
      }
    }

    return { totalRequested, totalMismatched, byPos, earlyStat, lateStat };
  }, [mainMembers, getEffectivePref, previewPlan, assignmentByMember, slotById]);

  const stationDiffPreview = useMemo(() => {
    if (!stationPasteText.trim()) return null;
    const decoratedByBase = buildDecoratedStationMap(
      members.flatMap((m) => [m.station, m.new_station])
    );
    const parsed = parseGoogleSheetStations(stationPasteText, {
      members: members.map((m) => ({
        username: m.employee.username,
        displayName: m.employee.display_name,
      })),
      decoratedByBase,
      chamberName: selectedChamber?.name ?? null,
    });
    const currentMap = new Map<string, string | null>();
    for (const m of members) {
      currentMap.set(m.employee.username.toUpperCase(), m.new_station ?? m.station ?? null);
    }
    const diff = computeStationDiff(parsed.rows, currentMap);
    return { parsed, diff };
  }, [stationPasteText, members, selectedChamber?.name]);

  async function handleApplyStationPaste() {
    if (!shift || !stationDiffPreview) return;
    const toUpdate = stationDiffPreview.diff
      .filter((d) => d.kind === "moved" || d.kind === "initial")
      .map((d) => ({ username: d.username, new_station: d.newStation }));
    if (toUpdate.length === 0) return;

    setErrorBanner(null);
    setStatusBanner(null);
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc("batch_update_new_stations", {
        p_shift_id: shift.id,
        p_chamber_id: selectedChamberId,
        p_items: toUpdate,
        p_request_id: makeRequestId("planner_station_paste"),
      });
      if (error) {
        setErrorBanner(error.message);
        return;
      }
      const res = data as { updated: number };
      setStatusBanner(`Updated ${res.updated} current station record(s).`);
      setStationPasteText("");
      setShowStationModal(false);
      await loadPlannerData(shiftDate, selectedChamberId);
    } finally {
      setSaving(false);
    }
  }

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

  function recomputePreviewPlan(
    current: AllocationResult,
    nextAssignments: AllocationResult["assignments"]
  ): AllocationResult {
    const f: Record<SlotPosition, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const s: Record<SlotPosition, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const a of nextAssignments) {
      if (a.shiftType.toLowerCase() === "infill") continue;
      if (a.firstPosition) f[a.firstPosition] += 1;
      if (a.secondPosition) s[a.secondPosition] += 1;
    }
    const firstHalfBalance = computeHalfBalance(f, maxSlotDiff);
    const secondHalfBalance = computeHalfBalance(s, maxSlotDiff);
    const nonBalanceConflicts = current.conflicts.filter((c) => c.kind !== "balance_exceeded");
    const balanceConflicts: AllocationResult["conflicts"] = [];
    for (const pos of firstHalfBalance.outOfBalancePositions) {
      balanceConflicts.push({
        kind: "balance_exceeded",
        half: 1,
        position: pos,
        count: firstHalfBalance.counts[pos],
        average: firstHalfBalance.average,
        message: `1st break slot ${firstLabels[pos - 1] ?? `Slot ${pos}`} has ${firstHalfBalance.counts[pos]} (avg ${firstHalfBalance.average}, limit ±${maxSlotDiff}). Manager confirmation required.`,
      });
    }
    for (const pos of secondHalfBalance.outOfBalancePositions) {
      balanceConflicts.push({
        kind: "balance_exceeded",
        half: 2,
        position: pos,
        count: secondHalfBalance.counts[pos],
        average: secondHalfBalance.average,
        message: `2nd break slot ${secondLabels[pos - 1] ?? `Slot ${pos}`} has ${secondHalfBalance.counts[pos]} (avg ${secondHalfBalance.average}, limit ±${maxSlotDiff}). Manager confirmation required.`,
      });
    }
    return {
      ...current,
      assignments: nextAssignments,
      firstHalfBalance,
      secondHalfBalance,
      conflicts: [...nonBalanceConflicts, ...balanceConflicts],
    };
  }

  async function handleClearBreak(
    member: ShiftMemberWithEmployee,
    breaks: (1 | 2)[]
  ) {
    if (previewPlan) {
      const nextAssignments = previewPlan.assignments.map((a) => {
        if (a.shiftMemberId !== member.id) return a;
        return {
          ...a,
          firstPosition: breaks.includes(1) ? null : a.firstPosition,
          secondPosition: breaks.includes(2) ? null : a.secondPosition,
          firstMinutes: breaks.includes(1) ? 0 : a.firstMinutes,
          secondMinutes: breaks.includes(2) ? 0 : a.secondMinutes,
          source: "manual" as const,
          reason:
            breaks.length === 2
              ? "Cleared breaks in preview"
              : `Cleared break ${breaks[0]} in preview`,
        };
      });
      setPreviewPlan(recomputePreviewPlan(previewPlan, nextAssignments));
      setStatusBanner(
        breaks.length === 2
          ? `Preview updated: cleared breaks for ${member.employee.username}. Click Apply Plan to save.`
          : `Preview updated: cleared break ${breaks[0]} for ${member.employee.username}. Click Apply Plan to save.`
      );
      return;
    }

    const existingAssign = assignmentByMember.get(member.id);
    const prevFirst = existingAssign?.first;
    const prevSecond = existingAssign?.second;

    setErrorBanner(null);
    setStatusBanner(null);
    setSaving(true);
    try {
      const { error: delErr } = await supabase
        .from("assignments")
        .delete()
        .eq("shift_member_id", member.id)
        .in("break_no", breaks);
      if (delErr) {
        setErrorBanner(delErr.message);
        return;
      }

      const label =
        breaks.length === 2
          ? `Cleared breaks for ${member.employee.username}`
          : `Cleared ${member.employee.username} break ${breaks[0]}`;
      setStatusBanner(`${label}.`);

      if ((breaks.includes(1) && prevFirst) || (breaks.includes(2) && prevSecond)) {
        pushPlannerUndo(
          label,
          async () => {
            const versions = await fetchMemberVersions([member.id]);
            let expectedVersion = versions.get(member.id) ?? member.version;
            if (breaks.includes(1) && prevFirst) {
              const { error: undoErr } = await supabase.rpc("override_assignment", {
                p_shift_member_id: member.id,
                p_expected_version: expectedVersion,
                p_break_no: 1,
                p_slot_id: prevFirst.slot_id,
                p_minutes: prevFirst.minutes,
                p_source: prevFirst.source,
                p_reason: "Undo clear break 1",
                p_request_id: makeRequestId("undo_clear_b1"),
              });
              if (undoErr) throw new Error(undoErr.message);
              expectedVersion += 1;
            }
            if (breaks.includes(2) && prevSecond) {
              const { error: undoErr } = await supabase.rpc("override_assignment", {
                p_shift_member_id: member.id,
                p_expected_version: expectedVersion,
                p_break_no: 2,
                p_slot_id: prevSecond.slot_id,
                p_minutes: prevSecond.minutes,
                p_source: prevSecond.source,
                p_reason: "Undo clear break 2",
                p_request_id: makeRequestId("undo_clear_b2"),
              });
              if (undoErr) throw new Error(undoErr.message);
            }
          },
          async () => {
            for (const b of breaks) {
              const { error: delErr } = await supabase
                .from("assignments")
                .delete()
                .eq("shift_member_id", member.id)
                .eq("break_no", b);
              if (delErr) throw new Error(delErr.message);
            }
          }
        );
      }

      await loadPlannerData(shiftDate, selectedChamberId);
    } finally {
      setSaving(false);
    }
  }

  async function handleAssignPairedSlot(
    member: ShiftMemberWithEmployee,
    position: SlotPosition
  ) {
    const { pos1 } = getMemberPositions(member);
    if (pos1 === position) {
      await handleClearBreak(member, pairBreaks ? [1, 2] : [1]);
      return;
    }

    const slot1 = slotByKey.get(`1:${position}`);
    const slot2 = slotByKey.get(`2:${position}`);
    if (!slot1) return;

    if (previewPlan) {
      const nextAssignments = previewPlan.assignments.some((a) => a.shiftMemberId === member.id)
        ? previewPlan.assignments.map((a) =>
            a.shiftMemberId === member.id
              ? {
                  ...a,
                  firstPosition: position,
                  secondPosition: pairBreaks ? position : a.secondPosition,
                  firstMinutes: slot1.minutes,
                  secondMinutes: pairBreaks && slot2 ? slot2.minutes : a.secondMinutes,
                  source: "manual" as const,
                  reason: pairBreaks
                    ? `Manual override in preview to ${formatLondonTime(slot1.starts_at)}${slot2 ? ` / ${formatLondonTime(slot2.starts_at)}` : ""}`
                    : `Manual override in preview to ${formatLondonTime(slot1.starts_at)}`,
                }
              : a
          )
        : [
            ...previewPlan.assignments,
            {
              shiftMemberId: member.id,
              employeeId: member.employee_id,
              username: member.employee.username,
              shiftType: member.shift_type,
              firstPosition: position,
              secondPosition: pairBreaks && slot2 ? position : null,
              firstMinutes: slot1.minutes,
              secondMinutes: pairBreaks && slot2 ? slot2.minutes : 0,
              source: "manual" as const,
              reason: `Manual override in preview to ${formatLondonTime(slot1.starts_at)}`,
              burdenScore: 0,
            },
          ];
      setPreviewPlan(recomputePreviewPlan(previewPlan, nextAssignments));
      setStatusBanner(
        pairBreaks && slot2
          ? `Preview updated: ${member.employee.username} → ${formatLondonTime(slot1.starts_at)} / ${formatLondonTime(slot2.starts_at)}. Click Apply Plan to save.`
          : `Preview updated: ${member.employee.username} 1st break → ${formatLondonTime(slot1.starts_at)}. Click Apply Plan to save.`
      );
      return;
    }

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

    if (previewPlan) {
      const nextMinutes = minutes ?? (member.shift_type.toLowerCase() === "10pm" ? 50 : slot.minutes);
      const nextAssignments = previewPlan.assignments.some((a) => a.shiftMemberId === member.id)
        ? previewPlan.assignments.map((a) =>
            a.shiftMemberId === member.id
              ? {
                  ...a,
                  firstPosition: breakNo === 1 ? position : a.firstPosition,
                  secondPosition: breakNo === 2 ? position : a.secondPosition,
                  firstMinutes: breakNo === 1 ? nextMinutes : a.firstMinutes,
                  secondMinutes: breakNo === 2 ? nextMinutes : a.secondMinutes,
                  source: "manual" as const,
                  reason: `Manual override in preview (B${breakNo} → ${formatLondonTime(slot.starts_at)})`,
                }
              : a
          )
        : [
            ...previewPlan.assignments,
            {
              shiftMemberId: member.id,
              employeeId: member.employee_id,
              username: member.employee.username,
              shiftType: member.shift_type,
              firstPosition: breakNo === 1 ? position : null,
              secondPosition: breakNo === 2 ? position : null,
              firstMinutes: breakNo === 1 ? nextMinutes : 0,
              secondMinutes: breakNo === 2 ? nextMinutes : 0,
              source: "manual" as const,
              reason: `Manual override in preview (B${breakNo} → ${formatLondonTime(slot.starts_at)})`,
              burdenScore: 0,
            },
          ];
      setPreviewPlan(recomputePreviewPlan(previewPlan, nextAssignments));
      setStatusBanner(
        `Preview updated: ${member.employee.username} break ${breakNo} → ${formatLondonTime(slot.starts_at)}. Click Apply Plan to save.`
      );
      return;
    }

    const existingAssign = assignmentByMember.get(member.id);
    const prevAsgn = breakNo === 1 ? existingAssign?.first : existingAssign?.second;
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
        const targetMinutes = minutes ?? (member.shift_type.toLowerCase() === "10pm" ? 50 : slot.minutes);
        setStatusBanner(`Updated ${member.employee.username} break ${breakNo} to ${formatLondonTime(slot.starts_at)}.`);
        pushPlannerUndo(
          `${member.employee.username} B${breakNo} → ${formatLondonTime(slot.starts_at)}`,
          async () => {
            if (prevAsgn) {
              const versions = await fetchMemberVersions([member.id]);
              const { error: undoErr } = await supabase.rpc("override_assignment", {
                p_shift_member_id: member.id,
                p_expected_version: versions.get(member.id) ?? member.version + 1,
                p_break_no: breakNo,
                p_slot_id: prevAsgn.slot_id,
                p_minutes: prevAsgn.minutes,
                p_source: "manual",
                p_reason: "Undo break slot change",
                p_request_id: makeRequestId("undo_override"),
              });
              if (undoErr) throw new Error(undoErr.message);
            } else {
              const { error: delErr } = await supabase
                .from("assignments")
                .delete()
                .eq("shift_member_id", member.id)
                .eq("break_no", breakNo);
              if (delErr) throw new Error(delErr.message);
            }
          },
          async () => {
            const versions = await fetchMemberVersions([member.id]);
            const { error: redoErr } = await supabase.rpc("override_assignment", {
              p_shift_member_id: member.id,
              p_expected_version: versions.get(member.id) ?? member.version,
              p_break_no: breakNo,
              p_slot_id: slot.id,
              p_minutes: targetMinutes,
              p_source: "manual",
              p_reason: `Redo override to ${formatLondonTime(slot.starts_at)}`,
              p_request_id: makeRequestId("redo_override"),
            });
            if (redoErr) throw new Error(redoErr.message);
          }
        );
      }
      await loadPlannerData(shiftDate, selectedChamberId);
    } finally {
      setSaving(false);
    }
  }

  const fixedRequirementEmpIds = useMemo(() => {
    const set = new Set<string>();
    for (const r of requirements) {
      if (r.expires_on && r.expires_on < shiftDate) continue;
      set.add(r.employee_id);
    }
    return set;
  }, [requirements, shiftDate]);

  const mutualSwapPairs = useMemo(() => {
    const mismatched = mainMembers
      .filter((m) => !fixedRequirementEmpIds.has(m.employee_id))
      .map((m) => {
        const asgn = assignmentByMember.get(m.id);
        const pos = asgn?.first ? slotById.get(asgn.first.slot_id)?.position ?? null : null;
        const pref = getEffectivePref(m.employee_id);
        if (!pos || !pref || doesPreferenceMatch(pref, pos)) return null;
        return { member: m, pos, pref };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const usedIds = new Set<string>();
    const pairs: {
      a: { member: ShiftMemberWithEmployee; pos: SlotPosition; pref: QuickPrefValue };
      b: { member: ShiftMemberWithEmployee; pos: SlotPosition; pref: QuickPrefValue };
    }[] = [];

    for (let i = 0; i < mismatched.length; i++) {
      const a = mismatched[i];
      if (usedIds.has(a.member.id)) continue;
      for (let j = i + 1; j < mismatched.length; j++) {
        const b = mismatched[j];
        if (usedIds.has(b.member.id)) continue;
        if (doesPreferenceMatch(a.pref, b.pos) && doesPreferenceMatch(b.pref, a.pos)) {
          usedIds.add(a.member.id);
          usedIds.add(b.member.id);
          pairs.push({ a, b });
          break;
        }
      }
    }

    return pairs;
  }, [mainMembers, fixedRequirementEmpIds, assignmentByMember, slotById, getEffectivePref]);

  const swapSuggestions = useMemo(() => {
    if (selectedSwapIds.length !== 1) return null;
    const selectedMember = mainMembers.find((m) => m.id === selectedSwapIds[0]);
    if (!selectedMember) return null;

    const myAssign = assignmentByMember.get(selectedMember.id);
    const myPos = myAssign?.first ? slotById.get(myAssign.first.slot_id)?.position ?? null : null;
    if (!myPos) {
      return { selectedMember, myPos: null as SlotPosition | null, myPref: null as QuickPrefValue, candidates: [] };
    }

    const myPref = getEffectivePref(selectedMember.employee_id);

    const candidates = mainMembers
      .filter((m) => m.id !== selectedMember.id && !fixedRequirementEmpIds.has(m.employee_id))
      .map((m) => {
        const asgn = assignmentByMember.get(m.id);
        const pos = asgn?.first ? slotById.get(asgn.first.slot_id)?.position ?? null : null;
        const pref = getEffectivePref(m.employee_id);
        if (!pos || pos === myPos) return null;

        const inMyWanted = myPref !== null && doesPreferenceMatch(myPref, pos);
        const wantsMine = pref !== null && doesPreferenceMatch(pref, myPos);
        const isMutual = inMyWanted && wantsMine;
        const score = isMutual ? 3 : inMyWanted ? 2 : wantsMine ? 1 : 0;

        return { member: m, pos, pref, isMutual, inMyWanted, wantsMine, score };
      })
      .filter((c): c is NonNullable<typeof c> => c !== null)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (a.pos !== b.pos) return a.pos - b.pos;
        return a.member.employee.username.localeCompare(b.member.employee.username);
      });

    return { selectedMember, myPos, myPref, candidates };
  }, [selectedSwapIds, mainMembers, fixedRequirementEmpIds, assignmentByMember, slotById, getEffectivePref]);

  async function handleSwapSelected(overrideIds?: string[]) {
    const idsToSwap = overrideIds ?? selectedSwapIds;
    if (idsToSwap.length < 2) return;
    setErrorBanner(null);
    setStatusBanner(null);

    if (previewPlan) {
      const selected = idsToSwap
        .map((id) => members.find((m) => m.id === id))
        .filter((m): m is ShiftMemberWithEmployee => Boolean(m));
      const previewById = new Map(previewPlan.assignments.map((a) => [a.shiftMemberId, a]));
      const updates = new Map<
        string,
        {
          firstPosition: SlotPosition | null;
          secondPosition: SlotPosition | null;
          firstMinutes: number;
          secondMinutes: number;
        }
      >();
      for (let i = 0; i < selected.length; i++) {
        const target = selected[i];
        const donor = selected[(i + 1) % selected.length];
        const donorPreview = previewById.get(donor.id);
        if (!donorPreview) continue;
        updates.set(target.id, {
          firstPosition: donorPreview.firstPosition,
          secondPosition: donorPreview.secondPosition,
          firstMinutes: donorPreview.firstMinutes,
          secondMinutes: donorPreview.secondMinutes,
        });
      }
      if (updates.size < 2) {
        setErrorBanner("Select people who already have assigned breaks in the preview to swap.");
        return;
      }
      const swapReason = `Swapped in preview: ${selected.map((s) => s.employee.username).join(" ↔ ")}`;
      const nextAssignments = previewPlan.assignments.map((a) => {
        const u = updates.get(a.shiftMemberId);
        return u ? { ...a, ...u, source: "manual" as const, reason: swapReason } : a;
      });
      setPreviewPlan(recomputePreviewPlan(previewPlan, nextAssignments));
      setSelectedSwapIds([]);
      setStatusBanner(`${swapReason}. Click Apply Plan to save.`);
      return;
    }

    setSaving(true);

    try {
      const selected = idsToSwap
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
        const undoLabel = `Swapped ${selected.map((s) => s.employee.username).join(" ↔ ")}`;
        const reverseSwaps: {
          shift_member_id: string;
          expected_version: number;
          break_no: number;
          slot_id: string;
          minutes: number;
        }[] = [];
        for (const targetMember of selected) {
          const origAssign = assignmentByMember.get(targetMember.id);
          if (origAssign?.first) {
            reverseSwaps.push({
              shift_member_id: targetMember.id,
              expected_version: targetMember.version + 1,
              break_no: 1,
              slot_id: origAssign.first.slot_id,
              minutes: origAssign.first.minutes,
            });
          }
          if (origAssign?.second) {
            reverseSwaps.push({
              shift_member_id: targetMember.id,
              expected_version: targetMember.version + 1,
              break_no: 2,
              slot_id: origAssign.second.slot_id,
              minutes: origAssign.second.minutes,
            });
          }
        }
        setStatusBanner(`Swapped breaks for ${selected.length} staff in one transaction.`);
        setSelectedSwapIds([]);
        if (reverseSwaps.length >= 2) {
          const forwardSwaps = swaps.map((s) => ({ ...s }));
          pushPlannerUndo(
            undoLabel,
            async () => {
              const versions = await fetchMemberVersions(reverseSwaps.map((s) => s.shift_member_id));
              const { error: undoErr } = await supabase.rpc("swap_assignments", {
                p_swaps: reverseSwaps.map((s) => ({
                  ...s,
                  expected_version: versions.get(s.shift_member_id) ?? s.expected_version,
                })),
                p_reason: `Undo: ${undoLabel}`,
                p_request_id: makeRequestId("undo_swap"),
              });
              if (undoErr) throw new Error(undoErr.message);
            },
            async () => {
              const versions = await fetchMemberVersions(forwardSwaps.map((s) => s.shift_member_id));
              const { error: redoErr } = await supabase.rpc("swap_assignments", {
                p_swaps: forwardSwaps.map((s) => ({
                  ...s,
                  expected_version: versions.get(s.shift_member_id) ?? s.expected_version,
                })),
                p_reason: `Redo: ${undoLabel}`,
                p_request_id: makeRequestId("redo_swap"),
              });
              if (redoErr) throw new Error(redoErr.message);
            }
          );
        }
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

  async function handleQuickPreference(employeeId: string, val: QuickPrefValue) {
    setErrorBanner(null);

    if (val === "early" || val === "late") {
      setEarlyLatePrefs((prev) => {
        const next = { ...prev, [employeeId]: val };
        try {
          window.localStorage.setItem(earlyLateStorageKey, JSON.stringify(next));
        } catch {
          // ignore storage errors
        }
        return next;
      });
      const existingDb = preferences.find((p) => p.employee_id === employeeId);
      if (existingDb?.first_position) {
        await supabase.rpc("upsert_preference", {
          p_employee_id: employeeId,
          p_first_position: null,
          p_second_position: null,
        });
      }
      return;
    }

    setEarlyLatePrefs((prev) => {
      if (!(employeeId in prev)) return prev;
      const next = { ...prev };
      delete next[employeeId];
      try {
        window.localStorage.setItem(earlyLateStorageKey, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });

    const { error: rpcError } = await supabase.rpc("upsert_preference", {
      p_employee_id: employeeId,
      p_first_position: val,
      p_second_position: val,
    });
    if (rpcError) {
      setErrorBanner(rpcError.message);
      return;
    }
    setPreferences((prev) => {
      const idx = prev.findIndex((p) => p.employee_id === employeeId);
      if (idx === -1) {
        return [
          ...prev,
          { id: `temp-${employeeId}`, employee_id: employeeId, first_position: val, second_position: val },
        ];
      }
      const next = [...prev];
      next[idx] = { ...next[idx], first_position: val, second_position: val };
      return next;
    });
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
    setPrefStaffSearch("");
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
    setReqStaffSearch("");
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
      setReqStaffSearch("");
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
    setGroupStaffSearch("");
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
      <div className="print:hidden flex flex-wrap items-end justify-between gap-4">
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
            onClick={() => loadPlannerData(shiftDate, selectedChamberId, { silent: false, forceRpc: true })}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 shadow-xs transition-colors hover:border-slate-300 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setShowQrModal(true)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <QrCode className="h-3.5 w-3.5" />
            <span>Staff QR</span>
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

        <div className="flex flex-wrap items-center gap-2">
          <ActionHistoryBar
            past={plannerHistory.past}
            future={plannerHistory.future}
            disabled={saving}
            onUndo={plannerHistory.undo}
            onRedo={plannerHistory.redo}
            onUndoTo={plannerHistory.undoTo}
          />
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
          <button
            type="button"
            onClick={() => setActiveTab("history")}
            className={`min-h-[42px] rounded-lg px-4 text-sm font-semibold ${
              activeTab === "history" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"
            }`}
          >
            Break History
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
      {activeTab !== "history" && (
      <>
      <div className="print:hidden grid gap-4 lg:grid-cols-2">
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
                const filterKey = `b${half.breakNo}:${pos}`;
                const isFiltered = slotFilter === filterKey;
                return (
                  <div
                    key={pos}
                    className={`rounded-lg border p-2 text-center transition ${
                      isFiltered
                        ? "border-slate-900 bg-slate-900/5 ring-2 ring-slate-900"
                        : bad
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
                    <button
                      type="button"
                      onClick={() => setSlotFilter((prev) => (prev === filterKey ? "all" : filterKey))}
                      title={isFiltered ? "Click to show all slots" : `Filter table to ${half.labels[idx]}`}
                      className="mt-1 w-full rounded py-0.5 text-xl font-bold hover:bg-black/5"
                    >
                      {count}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Compact 1-Line Preferences & Mutual Swaps Bar */}
      {(preferenceSummary.totalRequested > 0 || mutualSwapPairs.length > 0) && (
        <div className="print:hidden flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 shadow-sm text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {preferenceSummary.totalRequested > 0 && (
              <button
                type="button"
                onClick={() => setShowSwapsModal(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-slate-50 px-3 py-1 font-semibold text-slate-800 hover:bg-slate-100"
              >
                <span>Preferences: {preferenceSummary.totalRequested} asked</span>
                {preferenceSummary.totalMismatched > 0 && (
                  <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                    {preferenceSummary.totalMismatched} mismatched
                  </span>
                )}
              </button>
            )}

            {mutualSwapPairs.length > 0 && (
              <button
                type="button"
                onClick={() => setShowSwapsModal(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400 bg-emerald-100 px-3 py-1 font-bold text-emerald-950 hover:bg-emerald-200"
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
                <span>Mutual swaps ready ({mutualSwapPairs.length})</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {preferenceSummary.totalMismatched > 0 && (
              <button
                type="button"
                onClick={() =>
                  setSlotFilter((prev) => (prev === "prefs_mismatch" ? "all" : "prefs_mismatch"))
                }
                className={`rounded-full border px-2.5 py-1 font-semibold transition ${
                  slotFilter === "prefs_mismatch"
                    ? "border-amber-700 bg-amber-700 text-white"
                    : "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                }`}
              >
                {slotFilter === "prefs_mismatch" ? "Showing mismatched (Clear)" : "Filter mismatched"}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowSwapsModal(true)}
              className="font-semibold text-slate-700 hover:text-slate-900 underline"
            >
              Open panel
            </button>
          </div>
        </div>
      )}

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
      </>
      )}

      {activeTab === "history" ? (
        <BreakHistoryPanel
          chambers={initialChambers}
          selectedChamberId={selectedChamberId}
          currentShiftDate={shiftDate}
          initialStaffFilter={historyStaffFilter}
        />
      ) : activeTab === "plan" ? (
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

              <select
                aria-label="Filter by break slot"
                value={slotFilter}
                onChange={(e) => setSlotFilter(e.target.value)}
                className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800"
              >
                <option value="all">Slot: All</option>
                <option value="unassigned">
                  Missing break ({missingBreakSummary.missingAny})
                </option>
                {preferenceSummary.totalMismatched > 0 && (
                  <option value="prefs_mismatch">
                    Prefs: Mismatched ({preferenceSummary.totalMismatched})
                  </option>
                )}
                {POSITIONS.map((p, i) => (
                  <option key={`b1-${p}`} value={`b1:${p}`}>
                    1st Break: {firstLabels[i]}
                  </option>
                ))}
                {POSITIONS.map((p, i) => (
                  <option key={`b2-${p}`} value={`b2:${p}`}>
                    2nd Break: {secondLabels[i]}
                  </option>
                ))}
              </select>

              {mainMembers.length > 0 && (
                missingBreakSummary.missingAny > 0 ? (
                  <button
                    type="button"
                    onClick={() =>
                      setSlotFilter((prev) => (prev === "unassigned" ? "all" : "unassigned"))
                    }
                    title={`${missingBreakSummary.missingFirst} missing 1st break · ${missingBreakSummary.missingSecond} missing 2nd break`}
                    className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border px-3 text-xs font-bold transition ${
                      slotFilter === "unassigned"
                        ? "border-amber-700 bg-amber-700 text-white"
                        : "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                    }`}
                  >
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Missing break: {missingBreakSummary.missingAny}
                    </span>
                  </button>
                ) : (
                  <span className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-emerald-800">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span>All breaks assigned</span>
                  </span>
                )
              )}

              <select
                aria-label="Sort break planner rows"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800"
              >
                <option value="default">Sort: Default</option>
                <optgroup label="Break">
                  <option value="missing_first">Missing break first</option>
                  <option value="break1_asc">1st Break (Early → Late)</option>
                  <option value="break1_desc">1st Break (Late → Early)</option>
                </optgroup>
                <optgroup label="Station">
                  <option value="station_asc">Station (A → Z)</option>
                  <option value="station_desc">Station (Z → A)</option>
                  <option value="new_station_asc">Current Station (A → Z)</option>
                  <option value="new_station_desc">Current Station (Z → A)</option>
                </optgroup>
                <optgroup label="Staff">
                  <option value="username_asc">Username (A → Z)</option>
                  <option value="username_desc">Username (Z → A)</option>
                  <option value="shift_asc">Shift type (A → Z)</option>
                </optgroup>
              </select>

              <button
                type="button"
                onClick={() => setShowStationModal(true)}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Update Stations</span>
              </button>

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
                onClick={() => handleSwapSelected()}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-indigo-700 px-4 text-sm font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
              >
                <ArrowLeftRight className="h-4 w-4" />
                <span>Swap selected ({selectedSwapIds.length})</span>
              </button>
            )}
          </div>

          {/* Swap Suggestions when 1 person is checked */}
          {swapSuggestions && (
            <div className="no-print rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-indigo-950">
                  Swap suggestions for{" "}
                  <span className="font-mono">{swapSuggestions.selectedMember.employee.username}</span>
                  {swapSuggestions.myPos ? (
                    <>
                      {" "}
                      (on <span className="font-mono">{firstLabels[swapSuggestions.myPos - 1]}</span>
                      {swapSuggestions.myPref === "early"
                        ? " · wants Early"
                        : swapSuggestions.myPref === "late"
                        ? " · wants Late"
                        : swapSuggestions.myPref
                        ? ` · wants ${firstLabels[swapSuggestions.myPref - 1]}`
                        : ""}
                      )
                    </>
                  ) : (
                    " (no break assigned yet)"
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedSwapIds([])}
                  className="text-xs font-semibold text-indigo-700 hover:underline"
                >
                  Clear selection
                </button>
              </div>

              {!swapSuggestions.myPos ? (
                <p className="text-xs text-indigo-900">
                  Assign a 1st break to this person first before swapping.
                </p>
              ) : swapSuggestions.candidates.length === 0 ? (
                <p className="text-xs text-indigo-900">
                  No staff on other break slots available to swap with yet.
                </p>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(showAllSwapCandidates
                      ? swapSuggestions.candidates
                      : swapSuggestions.candidates.slice(0, 5)
                    ).map((c) => {
                      const stationTag = c.member.new_station ?? c.member.station;
                      const slotLabel = firstLabels[c.pos - 1];
                      const prefLabel =
                        c.pref === "early"
                          ? "Early"
                          : c.pref === "late"
                          ? "Late"
                          : c.pref
                          ? firstLabels[c.pref - 1]
                          : null;
                      return (
                        <button
                          key={c.member.id}
                          type="button"
                          disabled={saving}
                          onClick={() =>
                            handleSwapSelected([swapSuggestions.selectedMember.id, c.member.id])
                          }
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition disabled:opacity-50 ${
                            c.isMutual
                              ? "border-emerald-400 bg-emerald-100 font-bold text-emerald-950 hover:bg-emerald-200"
                              : c.inMyWanted
                              ? "border-amber-300 bg-amber-100 font-semibold text-amber-950 hover:bg-amber-200"
                              : c.wantsMine
                              ? "border-sky-300 bg-sky-100 font-semibold text-sky-950 hover:bg-sky-200"
                              : "border-slate-300 bg-white text-slate-800 hover:bg-slate-100"
                          }`}
                        >
                          <ArrowLeftRight className="h-3 w-3 shrink-0" />
                          <span className="font-mono font-bold">{c.member.employee.username}</span>
                          {stationTag && (
                            <span className="font-mono text-[11px] opacity-80">({stationTag})</span>
                          )}
                          <span className="rounded bg-black/10 px-1.5 py-0.5 font-mono text-[10px]">
                            {slotLabel}
                          </span>
                          {c.isMutual ? (
                            <span className="text-[10px] text-emerald-900">★ Mutual match</span>
                          ) : prefLabel ? (
                            <span className="text-[10px] opacity-80">wants {prefLabel}</span>
                          ) : null}
                        </button>
                      );
                    })}
                    {swapSuggestions.candidates.length > 5 && (
                      <button
                        type="button"
                        onClick={() => setShowAllSwapCandidates((prev) => !prev)}
                        className="rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-indigo-800 hover:bg-indigo-100"
                      >
                        {showAllSwapCandidates
                          ? "Show fewer"
                          : `+${swapSuggestions.candidates.length - 5} more`}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 10PM Starters Picker (never auto-assigned) */}
          {tenPmMembers.length > 0 && (
            <section className="print:hidden rounded-xl border border-sky-200 bg-sky-50/70 p-4 space-y-3">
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
          <section className="print:hidden rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
                  <tr>
                    <th className="no-print px-3 py-3 w-10">Swap</th>
                    <th className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() =>
                          setSortBy((prev) => (prev === "username_asc" ? "username_desc" : "username_asc"))
                        }
                        className={`inline-flex items-center gap-1 font-semibold uppercase tracking-wide hover:text-slate-900 ${
                          sortBy === "username_asc" || sortBy === "username_desc" ? "text-slate-900" : ""
                        }`}
                      >
                        <span>Username</span>
                        {sortBy === "username_asc" ? (
                          <ArrowUp className="h-3 w-3" />
                        ) : sortBy === "username_desc" ? (
                          <ArrowDown className="h-3 w-3" />
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-50" />
                        )}
                      </button>
                    </th>
                    <th className="px-3 py-3">
                      <button
                        type="button"
                        onClick={() =>
                          setSortBy((prev) => (prev === "station_asc" ? "station_desc" : "station_asc"))
                        }
                        className={`inline-flex items-center gap-1 font-semibold uppercase tracking-wide hover:text-slate-900 ${
                          sortBy === "station_asc" || sortBy === "station_desc" ? "text-slate-900" : ""
                        }`}
                      >
                        <span>Station</span>
                        {sortBy === "station_asc" ? (
                          <ArrowUp className="h-3 w-3" />
                        ) : sortBy === "station_desc" ? (
                          <ArrowDown className="h-3 w-3" />
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-50" />
                        )}
                      </button>
                    </th>
                    <th className="px-3 py-3">
                      <button
                        type="button"
                        onClick={() =>
                          setSortBy((prev) =>
                            prev === "new_station_asc" ? "new_station_desc" : "new_station_asc"
                          )
                        }
                        className={`inline-flex items-center gap-1 font-semibold uppercase tracking-wide hover:text-slate-900 ${
                          sortBy === "new_station_asc" || sortBy === "new_station_desc"
                            ? "text-slate-900"
                            : ""
                        }`}
                      >
                        <span>Current Station</span>
                        {sortBy === "new_station_asc" ? (
                          <ArrowUp className="h-3 w-3" />
                        ) : sortBy === "new_station_desc" ? (
                          <ArrowDown className="h-3 w-3" />
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-50" />
                        )}
                      </button>
                    </th>
                    <th className="px-3 py-3">
                      <button
                        type="button"
                        onClick={() =>
                          setSortBy((prev) => (prev === "shift_asc" ? "default" : "shift_asc"))
                        }
                        className={`inline-flex items-center gap-1 font-semibold uppercase tracking-wide hover:text-slate-900 ${
                          sortBy === "shift_asc" ? "text-slate-900" : ""
                        }`}
                      >
                        <span>Shift</span>
                        {sortBy === "shift_asc" ? (
                          <ArrowUp className="h-3 w-3" />
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-50" />
                        )}
                      </button>
                    </th>
                    <th className="px-4 py-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() =>
                          setSortBy((prev) => (prev === "break1_asc" ? "break1_desc" : "break1_asc"))
                        }
                        className={`inline-flex items-center gap-1 font-semibold uppercase tracking-wide hover:text-slate-900 ${
                          sortBy === "break1_asc" || sortBy === "break1_desc" ? "text-slate-900" : ""
                        }`}
                      >
                        <span>1st Break (tap again to clear)</span>
                        {sortBy === "break1_asc" ? (
                          <ArrowUp className="h-3 w-3" />
                        ) : sortBy === "break1_desc" ? (
                          <ArrowDown className="h-3 w-3" />
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-50" />
                        )}
                      </button>
                    </th>
                    <th className="px-4 py-3">2nd Break</th>
                    <th className="px-4 py-3">Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredMainMembers.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-10 text-center text-sm text-slate-500">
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

                      const isMissingBreak = pos1 === null || pos2 === null;

                      return (
                        <tr
                          key={m.id}
                          className={
                            isMissingBreak
                              ? "bg-amber-50/40 hover:bg-amber-50/70"
                              : preview
                              ? "bg-emerald-50/30"
                              : "hover:bg-slate-50"
                          }
                        >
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
                            <button
                              type="button"
                              onClick={() => setHistoryModalMember(m)}
                              title={`View last 1 month break history for ${m.employee.username}`}
                              className="inline-flex items-center gap-1.5 font-mono font-bold text-slate-900 hover:text-indigo-700 hover:underline"
                            >
                              <span>{m.employee.username}</span>
                              <History className="h-3 w-3 text-slate-400" />
                            </button>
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
                          <td className="px-3 py-2.5 font-mono text-xs font-semibold text-sky-800">
                            {m.new_station ?? "—"}
                          </td>
                          <td className="px-3 py-2.5 uppercase text-xs font-semibold text-slate-600">
                            <div>{m.shift_type}</div>
                            {m.expected_end_at && (
                              <span className="mt-0.5 inline-flex rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold normal-case text-amber-900">
                                Ends {formatLondonTime(m.expected_end_at)} (no break)
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <div className="flex flex-nowrap gap-1">
                              {POSITIONS.map((p, i) => (
                                <button
                                  key={p}
                                  type="button"
                                  disabled={saving}
                                  title={
                                    pos1 === p
                                      ? "Click again to clear this break"
                                      : `Assign ${firstLabels[i]}`
                                  }
                                  onClick={() => handleAssignPairedSlot(m, p)}
                                  className={`shrink-0 whitespace-nowrap min-h-[34px] rounded px-2 font-mono text-xs font-semibold transition ${
                                    pos1 === p
                                      ? "bg-slate-900 text-white shadow-xs hover:bg-slate-700"
                                      : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                                  }`}
                                >
                                  {firstLabels[i]}
                                </button>
                              ))}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <select
                              value={pos2 ?? ""}
                              onChange={(e) => {
                                if (!e.target.value) {
                                  if (pos2 !== null) handleClearBreak(m, [2]);
                                  return;
                                }
                                handleAssignSlot(m, 2, Number(e.target.value) as SlotPosition);
                              }}
                              className="min-h-[34px] rounded border border-slate-300 bg-white px-2 font-mono text-xs font-semibold"
                            >
                              <option value="">—</option>
                              {POSITIONS.map((p, i) => (
                                <option key={p} value={p}>{secondLabels[i]}</option>
                              ))}
                            </select>
                          </td>
                          <td className="px-4 py-2.5 text-xs text-slate-600 max-w-[220px]">
                            {(() => {
                              const wanted = getEffectivePref(m.employee_id);
                              const mismatch =
                                wanted !== null && pos1 !== null && !doesPreferenceMatch(wanted, pos1);
                              return (
                                <div className="flex flex-col gap-1">
                                  <select
                                    aria-label={`Preferred break for ${m.employee.username}`}
                                    value={wanted ?? ""}
                                    onChange={(e) => {
                                      const v = e.target.value;
                                      const nextVal: QuickPrefValue =
                                        v === "early" || v === "late"
                                          ? v
                                          : v
                                          ? (Number(v) as SlotPosition)
                                          : null;
                                      handleQuickPreference(m.employee_id, nextVal);
                                    }}
                                    className={`min-h-[30px] rounded border px-2 font-mono text-[11px] ${
                                      mismatch
                                        ? "border-amber-300 bg-amber-50 font-semibold text-amber-900"
                                        : wanted !== null
                                        ? "border-emerald-300 bg-emerald-50 font-semibold text-emerald-900"
                                        : "border-slate-200 bg-white text-slate-600"
                                    }`}
                                  >
                                    <option value="">No pref</option>
                                    <option value="early">Wants Early ({firstLabels[0]}–{firstLabels[1]})</option>
                                    <option value="late">Wants Late ({firstLabels[2]}–{firstLabels[4]})</option>
                                    {POSITIONS.map((p, i) => (
                                      <option key={p} value={p}>
                                        Wants {firstLabels[i]}
                                      </option>
                                    ))}
                                  </select>
                                  {reason !== "—" && (
                                    <span className="text-[11px] text-slate-500">{reason}</span>
                                  )}
                                </div>
                              );
                            })()}
                          </td>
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
              <SearchableStaffSelect
                employees={allEmployees}
                selectedId={prefEmpId}
                onSelect={setPrefEmpId}
                searchQuery={prefStaffSearch}
                onSearchChange={setPrefStaffSearch}
                ariaLabel="Search staff for preferred slot"
                employeeNameMap={employeeNameMap}
              />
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
              <button
                type="submit"
                disabled={!prefEmpId}
                className="w-full min-h-[40px] rounded-lg bg-slate-900 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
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
                              setPrefStaffSearch("");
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
              <SearchableStaffSelect
                employees={allEmployees}
                selectedId={reqEmpId}
                onSelect={setReqEmpId}
                searchQuery={reqStaffSearch}
                onSearchChange={setReqStaffSearch}
                ariaLabel="Search staff for fixed requirement"
                employeeNameMap={employeeNameMap}
              />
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
                <button
                  type="submit"
                  disabled={!reqEmpId}
                  className="flex-1 min-h-[40px] rounded-lg bg-purple-700 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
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
                      setReqStaffSearch("");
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
                            setReqStaffSearch("");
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
              <input
                type="search"
                aria-label="Search staff for friend group"
                value={groupStaffSearch}
                onChange={(e) => setGroupStaffSearch(e.target.value)}
                placeholder="Search staff by username…"
                className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-slate-50 px-3 text-xs focus:border-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />
              {groupEmpIds.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {groupEmpIds.map((id) => (
                    <span
                      key={id}
                      className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-800"
                    >
                      {employeeNameMap.get(id) ?? "Unknown"}
                      <button
                        type="button"
                        aria-label={`Remove ${employeeNameMap.get(id) ?? "staff member"}`}
                        onClick={() =>
                          setGroupEmpIds((prev) => prev.filter((item) => item !== id))
                        }
                        className="text-slate-500 hover:text-slate-900"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 p-2 space-y-1">
                {(() => {
                  const q = groupStaffSearch.trim().toLowerCase();
                  const filteredEmployees = q
                    ? allEmployees.filter((e) => e.username.toLowerCase().includes(q))
                    : allEmployees;
                  if (filteredEmployees.length === 0) {
                    return (
                      <p className="py-2 text-center text-xs text-slate-400">
                        No staff match &ldquo;{groupStaffSearch.trim()}&rdquo;
                      </p>
                    );
                  }
                  return filteredEmployees.map((e) => (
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
                  ));
                })()}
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
                      setGroupStaffSearch("");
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

      {/* Compact Print-Only 5-Slot Break Plan (Username + New Station + Counts) */}
      <section className="hidden print:block text-black space-y-3">
        <div className="flex items-baseline justify-between border-b border-black pb-1">
          <div className="text-sm font-bold">
            {selectedChamber?.name ?? ""} Break Plan · DD {shiftDate}
          </div>
          <div className="text-[11px] font-semibold">
            Main: {mainMembers.length} · 10PM: {tenPmMembers.length}
          </div>
        </div>

        {([
          { title: "1st Break", breakNo: 1 as const, labels: firstLabels },
          { title: "2nd Break", breakNo: 2 as const, labels: secondLabels },
        ]).map((half) => {
          const slotGroups = POSITIONS.map((pos, idx) => {
            const list = members
              .filter((m) => {
                const existing = assignmentByMember.get(m.id);
                const asgn = half.breakNo === 1 ? existing?.first : existing?.second;
                const assignedPos = asgn ? slotById.get(asgn.slot_id)?.position : null;
                return assignedPos === pos;
              })
              .sort((a, b) =>
                (a.new_station ?? a.station ?? "").localeCompare(
                  b.new_station ?? b.station ?? "",
                  undefined,
                  { numeric: true, sensitivity: "base" }
                )
              );
            return { pos, label: half.labels[idx], list };
          });

          const totalInHalf = slotGroups.reduce((acc, g) => acc + g.list.length, 0);
          if (half.breakNo === 2 && totalInHalf === 0) return null;

          return (
            <div key={half.breakNo} className="space-y-1">
              <div className="text-[11px] font-bold uppercase tracking-wide">
                {half.title} ({totalInHalf})
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                {slotGroups.map((group) => (
                  <div
                    key={group.pos}
                    className="min-w-0 overflow-hidden border border-slate-400 rounded p-1 break-inside-avoid"
                  >
                    <div className="mb-1 flex items-center justify-between border-b border-slate-300 pb-0.5 text-[9.5px] font-bold">
                      <span className="font-mono">{group.label}</span>
                      <span>{group.list.length}</span>
                    </div>
                    {group.list.length === 0 ? (
                      <div className="text-[8px] text-slate-400">—</div>
                    ) : (
                      <ul className="space-y-0.5">
                        {group.list.map((m) => (
                          <li
                            key={m.id}
                            className="flex min-w-0 items-center justify-between gap-1 border-b border-slate-100 pb-0.5 text-[8px] leading-tight"
                          >
                            <span className="min-w-0 truncate font-mono font-bold">
                              {m.employee.username}
                            </span>
                            <span className="shrink-0 font-mono text-slate-700">
                              {m.new_station ?? m.station ?? "—"}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </div>
          );
        })}

        {(() => {
          const unassigned = mainMembers.filter((m) => {
            const existing = assignmentByMember.get(m.id);
            return !existing?.first;
          });
          if (unassigned.length === 0) return null;
          return (
            <div className="border-t border-slate-300 pt-1 text-[9px]">
              <strong>Unassigned ({unassigned.length}): </strong>
              {unassigned
                .map((m) => `${m.employee.username} (${m.new_station ?? m.station ?? "—"})`)
                .join(", ")}
            </div>
          );
        })()}
      </section>

      {showSwapsModal && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Preferences &amp; Mutual Swaps</h2>
                <p className="text-xs text-slate-600">
                  Review requested slots and apply mutual swaps without cluttering the main table.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowSwapsModal(false)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Close
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
              {/* Section 1: Mutual Swaps */}
              <div className="space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                  Mutual Swaps Ready ({mutualSwapPairs.length})
                </h3>
                {mutualSwapPairs.length === 0 ? (
                  <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                    No mutual swap pairs found right now.
                  </p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {mutualSwapPairs.map(({ a, b }) => (
                      <div
                        key={`${a.member.id}-${b.member.id}`}
                        className="flex items-center justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50/70 px-3 py-2 text-xs"
                      >
                        <div>
                          <div>
                            <strong className="font-mono">{a.member.employee.username}</strong>{" "}
                            <span className="font-mono text-slate-600">({firstLabels[a.pos - 1]})</span>
                            {" ↔ "}
                            <strong className="font-mono">{b.member.employee.username}</strong>{" "}
                            <span className="font-mono text-slate-600">({firstLabels[b.pos - 1]})</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleSwapSelected([a.member.id, b.member.id])}
                          className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                        >
                          <ArrowLeftRight className="h-3 w-3" />
                          <span>Swap</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Section 2: Preferences Breakdown */}
              <div className="space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                  Preferences Summary ({preferenceSummary.totalRequested} asked ·{" "}
                  {preferenceSummary.totalMismatched} mismatched)
                </h3>
                <div className="flex flex-wrap gap-2 text-xs">
                  {([
                    { key: "early" as const, label: "Early", stat: preferenceSummary.earlyStat },
                    { key: "late" as const, label: "Late", stat: preferenceSummary.lateStat },
                  ]).map(({ key, label, stat }) => {
                    if (stat.total === 0) return null;
                    const filterKey = `pref:${key}`;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => {
                          setSlotFilter(filterKey);
                          setShowSwapsModal(false);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-slate-50 px-3 py-1 font-semibold text-slate-800 hover:bg-slate-100"
                      >
                        <span>{label}: {stat.total}</span>
                        {stat.mismatched > 0 && (
                          <span className="text-amber-700">({stat.mismatched} mismatched)</span>
                        )}
                      </button>
                    );
                  })}
                  {POSITIONS.map((pos, idx) => {
                    const stat = preferenceSummary.byPos.get(pos);
                    if (!stat || stat.total === 0) return null;
                    const filterKey = `pref:${pos}`;
                    return (
                      <button
                        key={pos}
                        type="button"
                        onClick={() => {
                          setSlotFilter(filterKey);
                          setShowSwapsModal(false);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-slate-50 px-3 py-1 font-semibold text-slate-800 hover:bg-slate-100"
                      >
                        <span className="font-mono">{firstLabels[idx]}: {stat.total}</span>
                        {stat.mismatched > 0 && (
                          <span className="text-amber-700">({stat.mismatched} mismatched)</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 10-second Floating Undo Toast */}
      {plannerHistory.latest && (
        <UndoToast
          label={plannerHistory.latest.label}
          secondsLeft={plannerHistory.toastSecondsLeft}
          disabled={saving}
          onUndo={plannerHistory.undo}
          onDismiss={plannerHistory.dismissToast}
          moreCount={Math.max(0, plannerHistory.past.length - 1)}
        />
      )}

      {showQrModal && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl text-center space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Check My Break — Staff QR</h2>
              <button
                type="button"
                onClick={() => setShowQrModal(false)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-900"
              >
                Close
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Staff scan this QR code and enter their username to see their latest break times.
            </p>
            <div className="flex justify-center">
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(
                  typeof window !== "undefined" ? `${window.location.origin}/my-break` : "/my-break"
                )}`}
                alt="QR code for Check My Break"
                width={240}
                height={240}
                className="rounded-xl border border-slate-200 p-2"
              />
            </div>
            <div className="rounded-lg bg-slate-50 px-3 py-2 font-mono text-[11px] text-slate-700 break-all">
              {typeof window !== "undefined" ? `${window.location.origin}/my-break` : "/my-break"}
            </div>
            <div className="flex justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (typeof window !== "undefined") {
                    navigator.clipboard?.writeText(`${window.location.origin}/my-break`);
                    setStatusBanner("Copied /my-break link to clipboard.");
                  }
                }}
                className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Copy link
              </button>
            </div>
          </div>
        </div>
      )}

      {showStationModal && (
        <UpdateStationsModal
          descriptionSuffix=" on both Break Planner and Live Board."
          pasteText={stationPasteText}
          onPasteTextChange={setStationPasteText}
          diffPreview={stationDiffPreview}
          saving={saving}
          onApply={handleApplyStationPaste}
          onClose={() => setShowStationModal(false)}
        />
      )}

      {historyModalMember && (
        <StaffBreakHistoryModal
          employeeId={historyModalMember.employee_id}
          username={historyModalMember.employee.username}
          displayName={historyModalMember.employee.display_name}
          chambers={initialChambers}
          currentShiftDate={shiftDate}
          defaultChamberId={selectedChamberId}
          onClose={() => setHistoryModalMember(null)}
        />
      )}
    </div>
  );
}
