"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Barcode,
  BellOff,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Clock,
  Copy,
  History,
  LogOut,
  MoreVertical,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Volume2,
  VolumeX,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { formatLondonTime, getShiftStartDate } from "@/lib/london-time";
import { getChamberTheme } from "@/lib/chamber-theme";
import { playScanTone } from "@/lib/sound";
import {
  compareNumbers,
  compareStrings,
  compareTimestamps,
  toggleSort,
  type SortDirection,
  type SortState,
} from "@/lib/sort-utils";
import { SortableHeader } from "./SortableHeader";
import { useSyncChamberTheme } from "./ChamberThemeProvider";
import {
  ALL_LIVE_STATUSES,
  computeLiveStatus,
  tallyLiveStatuses,
  type LiveAssignmentInput,
  type LiveStatus,
} from "@/lib/live-status";
import {
  buildDecoratedStationMap,
  computeStationDiff,
  parseGoogleSheetStations,
} from "@/lib/station-paste-parser";
import { parseBulkScanUsernames } from "@/lib/bulk-scan-parser";
import type { Chamber, Employee, Shift, ShiftMember } from "@/lib/types";

interface ExtendedShiftMember extends ShiftMember {
  employee: Employee;
  new_station?: string | null;
  snoozed_until?: string | null;
  expected_end_at?: string | null;
  transfer_alert_at?: string | null;
  transfer_from_chamber_id?: string | null;
  moved_to_area?: string | null;
}

interface LiveAssignmentRow {
  id: string;
  shift_member_id: string;
  break_no: 1 | 2;
  slot_id: string;
  minutes: number;
  started_at: string | null;
  returned_at: string | null;
}

interface BreakSlotRow {
  id: string;
  break_no: 1 | 2;
  position: number;
  starts_at: string;
}

interface HourlyCountRow {
  id: string;
  shift_id: string;
  chamber_id: string;
  hour_at: string;
  staff_group: "main" | "infill";
  counts: { picking: number; on_break: number; toilet: number; total_present: number };
  confirmed_counts: { picking: number; on_break: number; toilet: number; total_present: number } | null;
  confirmed_at: string | null;
}

function makeRequestId(prefix: string): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return `${prefix}:${crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
}

interface ChamberMoveRow {
  id: string;
  shift_member_id: string;
  username: string;
  display_name: string | null;
  from_chamber_id: string | null;
  to_chamber_id: string | null;
  from_area: string | null;
  to_area: string | null;
  created_at: string;
  undone: boolean;
}

interface StationChangeRow {
  id: string;
  shift_member_id: string;
  username: string;
  display_name: string | null;
  from_station: string | null;
  to_station: string | null;
  created_at: string;
}

interface CrossChamberBreakSummary {
  id: string;
  break_no: 1 | 2;
  starts_at: string;
  minutes: number;
  started_at: string | null;
  returned_at: string | null;
}

interface CrossChamberMatch {
  found: true;
  shift_member_id: string;
  version: number;
  username: string;
  display_name: string | null;
  chamber_id: string;
  chamber_name: string;
  shift_type: string;
  station: string | null;
  new_station: string | null;
  arrived_at: string | null;
  gone_at: string | null;
  moved_to_area: string | null;
  first_break: CrossChamberBreakSummary | null;
  second_break: CrossChamberBreakSummary | null;
}

type LiveSortKey =
  | "status"
  | "username"
  | "station"
  | "new_station"
  | "b1"
  | "b2";

const LIVE_STATUS_PRIORITY: Record<LiveStatus, number> = {
  "Due back": 0,
  Late: 1,
  "Break due": 2,
  "On break": 3,
  Toilet: 4,
  Picking: 5,
  Expected: 6,
  "Gone home": 7,
};

const EXTERNAL_AREAS = ["Inbound / Decant", "Bagging", "Despatch"];

const STATUS_BADGE: Record<LiveStatus, string> = {
  Expected: "bg-sky-100 text-sky-800",
  Late: "bg-red-100 text-red-800",
  Picking: "bg-emerald-100 text-emerald-800",
  "Break due": "bg-amber-100 text-amber-900",
  "On break": "bg-indigo-100 text-indigo-800",
  "Due back": "bg-rose-100 text-rose-900",
  Toilet: "bg-cyan-100 text-cyan-800",
  "Gone home": "bg-slate-200 text-slate-600",
};

const STATUS_ACCENT: Record<LiveStatus, { bar: string; dot: string; activeRing: string }> = {
  Expected: { bar: "bg-sky-500", dot: "bg-sky-500", activeRing: "border-sky-600 ring-2 ring-sky-500/20" },
  Late: { bar: "bg-red-500", dot: "bg-red-500", activeRing: "border-red-600 ring-2 ring-red-500/20" },
  Picking: { bar: "bg-emerald-500", dot: "bg-emerald-500", activeRing: "border-emerald-600 ring-2 ring-emerald-500/20" },
  "Break due": { bar: "bg-amber-500", dot: "bg-amber-500", activeRing: "border-amber-600 ring-2 ring-amber-500/20" },
  "On break": { bar: "bg-indigo-500", dot: "bg-indigo-500", activeRing: "border-indigo-600 ring-2 ring-indigo-500/20" },
  "Due back": { bar: "bg-rose-500", dot: "bg-rose-500", activeRing: "border-rose-600 ring-2 ring-rose-500/20" },
  Toilet: { bar: "bg-cyan-500", dot: "bg-cyan-500", activeRing: "border-cyan-600 ring-2 ring-cyan-500/20" },
  "Gone home": { bar: "bg-slate-400", dot: "bg-slate-400", activeRing: "border-slate-700 ring-2 ring-slate-500/20" },
};

export function LiveBoardClient({
  initialChambers,
  initialShiftDate,
  initialBulkPasteScanEnabled = true,
}: {
  initialChambers: Chamber[];
  initialShiftDate: string;
  initialBulkPasteScanEnabled?: boolean;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [shiftDate, setShiftDate] = useState(initialShiftDate);
  const [selectedChamberId, setSelectedChamberId] = useState(initialChambers[0]?.id ?? "");
  const [tab, setTab] = useState<"live" | "hourly">("live");

  const activeChamberName =
    initialChambers.find((c) => c.id === selectedChamberId)?.name ?? null;
  useSyncChamberTheme(activeChamberName);

  const [shift, setShift] = useState<Shift | null>(null);
  const [members, setMembers] = useState<ExtendedShiftMember[]>([]);
  const [assignments, setAssignments] = useState<LiveAssignmentRow[]>([]);
  const [slots, setSlots] = useState<BreakSlotRow[]>([]);
  const [openToiletIds, setOpenToiletIds] = useState<Set<string>>(new Set());
  const [hourlyRows, setHourlyRows] = useState<HourlyCountRow[]>([]);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<LiveStatus | "all">("all");
  const [groupFilter, setGroupFilter] = useState<"all" | "main" | "infill">("all");
  const [slotFilter, setSlotFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [sort, setSort] = useState<SortState<LiveSortKey>>({
    key: "status",
    dir: "asc",
  });

  // Break barcode scanner state
  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const [scanValue, setScanValue] = useState("");
  const [scanMode, setScanMode] = useState<"auto" | "out" | "back">("auto");
  const [soundEnabled, setSoundEnabled] = useState(true);

  // Update Stations paste modal
  const [showStationModal, setShowStationModal] = useState(false);
  const [stationPasteText, setStationPasteText] = useState("");
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const toolsMenuRef = useRef<HTMLDivElement | null>(null);
  const [openRowMenu, setOpenRowMenu] = useState<{
    memberId: string;
    top: number;
    left: number;
    openUp: boolean;
  } | null>(null);
  const rowMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openRowMenu) return;
    function onPointerDown(e: MouseEvent) {
      if (rowMenuRef.current && !rowMenuRef.current.contains(e.target as Node)) {
        setOpenRowMenu(null);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpenRowMenu(null);
    }
    function onViewportChange() {
      setOpenRowMenu(null);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [openRowMenu]);

  useEffect(() => {
    if (!toolsMenuOpen) return;
    function onPointerDown(e: MouseEvent) {
      if (toolsMenuRef.current && !toolsMenuRef.current.contains(e.target as Node)) {
        setToolsMenuOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setToolsMenuOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [toolsMenuOpen]);

  // Legacy Google Sheet bulk paste scan modal (toggleable in Settings)
  const [bulkPasteScanEnabled, setBulkPasteScanEnabled] = useState(initialBulkPasteScanEnabled);
  const [showBulkScanModal, setShowBulkScanModal] = useState(false);
  const [bulkScanMode, setBulkScanMode] = useState<"out" | "back">("out");
  const [bulkScanSlotFilter, setBulkScanSlotFilter] = useState<string>("all");
  const [bulkScanText, setBulkScanText] = useState("");
  const [bulkScanResult, setBulkScanResult] = useState<{
    ok: number;
    skipped: number;
    conflicts: number;
    errors: string[];
  } | null>(null);

  // Legacy Google Sheet copy-out modal (shares bulk_paste_scan_enabled toggle)
  const [showCopySheetModal, setShowCopySheetModal] = useState(false);
  const [copySheetMode, setCopySheetMode] = useState<"currently_out" | "scanned_out" | "returned">(
    "currently_out"
  );
  const [copySheetSlotFilter, setCopySheetSlotFilter] = useState<string>("all");
  const [copySheetIncludeTime, setCopySheetIncludeTime] = useState(false);
  const [copySheetCopied, setCopySheetCopied] = useState(false);

  // Transfer modal & chamber moves log
  const [transferMember, setTransferMember] = useState<ExtendedShiftMember | null>(null);
  const [crossChamberMatch, setCrossChamberMatch] = useState<CrossChamberMatch | null>(null);
  const [customOutArea, setCustomOutArea] = useState("");
  const [chamberMoves, setChamberMoves] = useState<ChamberMoveRow[]>([]);
  const [showMovesModal, setShowMovesModal] = useState(false);
  const [movesViewMode, setMovesViewMode] = useState<"grouped" | "timeline">("grouped");
  const [showUndoneMoves, setShowUndoneMoves] = useState(false);
  const [expandedMoveMembers, setExpandedMoveMembers] = useState<Set<string>>(new Set());
  const [stationChanges, setStationChanges] = useState<StationChangeRow[]>([]);
  const [showStationHistoryModal, setShowStationHistoryModal] = useState(false);

  // Add staff coming from another area (e.g. Inbound / Decant -> Pick)
  const [showIncomingAreaModal, setShowIncomingAreaModal] = useState(false);
  const [incomingUsername, setIncomingUsername] = useState("");
  const [incomingFromArea, setIncomingFromArea] = useState("Inbound / Decant");
  const [incomingCustomArea, setIncomingCustomArea] = useState("");
  const [incomingStation, setIncomingStation] = useState("");
  const [incomingShiftType, setIncomingShiftType] = useState("6pm");

  // Undo stack for recent live actions + 5s floating toast countdown
  const [undoStack, setUndoStack] = useState<{ label: string; undo: () => Promise<void> }[]>([]);
  const [undoSecondsLeft, setUndoSecondsLeft] = useState(0);

  function pushUndo(label: string, undo: () => Promise<void>) {
    setUndoStack((prev) => [{ label, undo }, ...prev].slice(0, 20));
    setUndoSecondsLeft(10);
  }

  useEffect(() => {
    if (undoSecondsLeft <= 0) return;
    const t = setTimeout(() => setUndoSecondsLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(t);
  }, [undoSecondsLeft]);

  async function handleUndoLast() {
    const top = undoStack[0];
    if (!top) return;
    setErrorBanner(null);
    setStatusBanner(null);
    if (!navigator.onLine) {
      setErrorBanner("Offline — cannot undo right now.");
      return;
    }
    setSaving(true);
    try {
      await top.undo();
      setUndoStack((prev) => prev.slice(1));
      setUndoSecondsLeft(0);
      setStatusBanner(`Undid: ${top.label}`);
      await loadData();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to undo action.");
    } finally {
      setSaving(false);
    }
  }

  // Live clock tick every 30s so Break due / Due back / Late update live
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const shiftRef = useRef<Shift | null>(null);
  const shiftDateRef = useRef(shiftDate);
  const loadInFlightRef = useRef(false);
  const pendingSilentRef = useRef(false);
  const realtimeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    shiftDateRef.current = shiftDate;
  }, [shiftDate]);

  useEffect(() => {
    shiftRef.current = shift;
  }, [shift]);

  const loadData = useCallback(async (options?: { silent?: boolean; forceShiftRpc?: boolean }) => {
    if (!selectedChamberId) {
      setLoading(false);
      return;
    }

    const isInitialForDate =
      !shiftRef.current || shiftRef.current.shift_date !== shiftDate;
    const silent = options?.silent ?? !isInitialForDate;
    if (loadInFlightRef.current) {
      pendingSilentRef.current = true;
      return;
    }
    loadInFlightRef.current = true;

    if (!silent) {
      setLoading(true);
      setErrorBanner(null);
    }

    try {
      let loadedShift = shiftRef.current;
      const needsShiftRpc =
        options?.forceShiftRpc || !loadedShift || loadedShift.shift_date !== shiftDate;

      if (needsShiftRpc) {
        const { data: ensured, error: shiftErr } = await supabase.rpc("ensure_shift", {
          p_shift_date: shiftDate,
        });
        if (shiftErr || !ensured) {
          setErrorBanner(shiftErr?.message ?? "Could not load shift.");
          return;
        }
        loadedShift = ensured as Shift;
        shiftRef.current = loadedShift;
        setShift(loadedShift);
      }

      if (!loadedShift) return;

      const [
        { data: memberRows, error: mErr },
        { data: slotRows },
        { data: hRows },
        { data: bulkScanSetting },
      ] = await Promise.all([
        supabase
          .from("shift_members")
          .select("*, employee:employees(*)")
          .eq("shift_id", loadedShift.id)
          .eq("chamber_id", selectedChamberId)
          .order("created_at", { ascending: true }),
        supabase
          .from("break_slots")
          .select("id, break_no, position, starts_at")
          .eq("shift_id", loadedShift.id)
          .eq("chamber_id", selectedChamberId),
        supabase
          .from("hourly_counts")
          .select("*")
          .eq("shift_id", loadedShift.id)
          .eq("chamber_id", selectedChamberId)
          .order("hour_at", { ascending: true }),
        supabase
          .from("settings")
          .select("value")
          .is("chamber_id", null)
          .eq("key", "bulk_paste_scan_enabled")
          .maybeSingle(),
      ]);

      if (bulkScanSetting && bulkScanSetting.value !== undefined) {
        setBulkPasteScanEnabled(Boolean(bulkScanSetting.value));
      } else {
        setBulkPasteScanEnabled(true);
      }

      if (mErr) {
        setErrorBanner(mErr.message);
        return;
      }

      const loadedMembers = (memberRows ?? []) as ExtendedShiftMember[];
      setMembers(loadedMembers);
      setSlots((slotRows ?? []) as BreakSlotRow[]);
      setHourlyRows((hRows ?? []) as HourlyCountRow[]);

      if (loadedMembers.length > 0) {
        const ids = loadedMembers.map((m) => m.id);
        const [{ data: asgnRows }, { data: tvRows }] = await Promise.all([
          supabase.from("assignments").select("*").in("shift_member_id", ids),
          supabase
            .from("toilet_visits")
            .select("shift_member_id")
            .is("back_at", null)
            .in("shift_member_id", ids),
        ]);
        setAssignments((asgnRows ?? []) as LiveAssignmentRow[]);
        setOpenToiletIds(new Set((tvRows ?? []).map((r: { shift_member_id: string }) => r.shift_member_id)));
      } else {
        setAssignments([]);
        setOpenToiletIds(new Set());
      }

      // Unblock main board UI immediately before fetching secondary audit logs
      if (!silent) {
        setLoading(false);
      }

      // Load recent chamber moves and station changes in parallel with caps
      const shiftIdForLogs = loadedShift.id;
      const { data: allShiftMembers } = await supabase
        .from("shift_members")
        .select("id, employee:employees(username, display_name)")
        .eq("shift_id", shiftIdForLogs);

      if (shiftDateRef.current !== shiftDate || shiftRef.current?.id !== shiftIdForLogs) {
        return;
      }

      const allIds = (allShiftMembers ?? []).map((m: { id: string }) => m.id);
      if (allIds.length > 0) {
        const empByMemberId = new Map<string, { username: string; display_name: string | null }>();
        for (const m of allShiftMembers as unknown as {
          id: string;
          employee: { username: string; display_name: string | null } | null;
        }[]) {
          if (m.employee) empByMemberId.set(m.id, m.employee);
        }

        const [{ data: moveEvents }, { data: stationEvents }] = await Promise.all([
          supabase
            .from("events")
            .select("id, shift_member_id, type, old, new, created_at")
            .in("shift_member_id", allIds)
            .in("type", [
              "chamber_transfer",
              "undo_chamber_transfer",
              "area_transfer_out",
              "undo_area_transfer_out",
              "area_transfer_return",
              "area_transfer_in",
            ])
            .order("created_at", { ascending: false })
            .limit(250),
          supabase
            .from("events")
            .select("id, shift_member_id, type, old, new, created_at")
            .in("shift_member_id", allIds)
            .in("type", ["station_changed", "member_updated"])
            .order("created_at", { ascending: false })
            .limit(250),
        ]);

        const undoneByMember = new Map<string, number>();
        const parsedMoves: ChamberMoveRow[] = [];
        for (const ev of (moveEvents ?? []) as {
          id: string;
          shift_member_id: string | null;
          type: string;
          old: { chamber_id?: string; area?: string } | null;
          new: { chamber_id?: string; area?: string } | null;
          created_at: string;
        }[]) {
          if (!ev.shift_member_id) continue;
          if (ev.type === "undo_chamber_transfer" || ev.type === "undo_area_transfer_out") {
            undoneByMember.set(
              ev.shift_member_id,
              (undoneByMember.get(ev.shift_member_id) ?? 0) + 1
            );
            continue;
          }
          const pendingUndos = undoneByMember.get(ev.shift_member_id) ?? 0;
          const isUndone = pendingUndos > 0;
          if (isUndone) {
            undoneByMember.set(ev.shift_member_id, pendingUndos - 1);
          }
          const emp = empByMemberId.get(ev.shift_member_id);
          parsedMoves.push({
            id: ev.id,
            shift_member_id: ev.shift_member_id,
            username: emp?.username ?? "Unknown",
            display_name: emp?.display_name ?? null,
            from_chamber_id: ev.old?.chamber_id ?? null,
            to_chamber_id: ev.new?.chamber_id ?? null,
            from_area: ev.old?.area ?? null,
            to_area: ev.new?.area ?? null,
            created_at: ev.created_at,
            undone: isUndone,
          });
        }
        setChamberMoves(parsedMoves);

        const parsedStations: StationChangeRow[] = [];
        for (const ev of (stationEvents ?? []) as {
          id: string;
          shift_member_id: string | null;
          type: string;
          old: { station?: string | null; new_station?: string | null } | null;
          new: { station?: string | null; new_station?: string | null } | null;
          created_at: string;
        }[]) {
          if (!ev.shift_member_id) continue;
          const emp = empByMemberId.get(ev.shift_member_id);
          if (ev.type === "station_changed") {
            parsedStations.push({
              id: ev.id,
              shift_member_id: ev.shift_member_id,
              username: emp?.username ?? "Unknown",
              display_name: emp?.display_name ?? null,
              from_station: ev.old?.station ?? null,
              to_station: ev.new?.station ?? null,
              created_at: ev.created_at,
            });
          } else if (ev.type === "member_updated") {
            const oldSt = ev.old?.new_station ?? ev.old?.station ?? null;
            const newSt = ev.new?.new_station ?? ev.new?.station ?? null;
            if ((oldSt ?? "") !== (newSt ?? "")) {
              parsedStations.push({
                id: ev.id,
                shift_member_id: ev.shift_member_id,
                username: emp?.username ?? "Unknown",
                display_name: emp?.display_name ?? null,
                from_station: oldSt,
                to_station: newSt,
                created_at: ev.created_at,
              });
            }
          }
        }
        setStationChanges(parsedStations);
      } else {
        setChamberMoves([]);
        setStationChanges([]);
      }
    } catch {
      if (!silent) {
        setErrorBanner("Could not load live board. Check your connection.");
      }
    } finally {
      loadInFlightRef.current = false;
      if (!silent) {
        setLoading(false);
      }
      if (pendingSilentRef.current) {
        pendingSilentRef.current = false;
        void loadData({ silent: true });
      }
    }
  }, [supabase, shiftDate, selectedChamberId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!shift?.id) return;
    const scheduleRefresh = () => {
      if (realtimeTimerRef.current) {
        clearTimeout(realtimeTimerRef.current);
      }
      realtimeTimerRef.current = setTimeout(() => {
        realtimeTimerRef.current = null;
        void loadData({ silent: true });
      }, 300);
    };

    const ch = supabase
      .channel(`live-${shift.id}-${selectedChamberId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "shift_members",
          filter: `shift_id=eq.${shift.id}`,
        },
        scheduleRefresh
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "assignments" }, scheduleRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "toilet_visits" }, scheduleRefresh)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "hourly_counts",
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
      supabase.removeChannel(ch);
    };
  }, [supabase, shift?.id, selectedChamberId, loadData]);

  const slotMap = useMemo(() => {
    const map = new Map<string, BreakSlotRow>();
    for (const s of slots) map.set(s.id, s);
    return map;
  }, [slots]);

  const assignmentsByMember = useMemo(() => {
    const map = new Map<string, LiveAssignmentInput[]>();
    for (const a of assignments) {
      const slot = slotMap.get(a.slot_id);
      if (!slot) continue;
      const list = map.get(a.shift_member_id) ?? [];
      list.push({
        id: a.id,
        breakNo: a.break_no,
        startsAt: slot.starts_at,
        minutes: a.minutes,
        startedAt: a.started_at,
        returnedAt: a.returned_at,
      });
      map.set(a.shift_member_id, list);
    }
    return map;
  }, [assignments, slotMap]);

  const rows = useMemo(() => {
    const lateGrace = Number(shift?.settings?.late_grace_minutes ?? 15);
    return members.map((m) => {
      const list = assignmentsByMember.get(m.id) ?? [];
      const firstBreak = list.find((a) => a.breakNo === 1) ?? null;
      const secondBreak = list.find((a) => a.breakNo === 2) ?? null;
      const computed = computeLiveStatus({
        deliveryDate: shiftDate,
        nowMs,
        lateGraceMinutes: lateGrace,
        member: {
          shiftType: m.shift_type,
          arrivedAt: m.arrived_at,
          goneAt: m.gone_at ?? (m.moved_to_area ? m.created_at : null),
          snoozedUntil: m.snoozed_until ?? null,
          expectedEndAt: m.expected_end_at ?? null,
          hasOpenToiletVisit: openToiletIds.has(m.id),
          assignments: list,
        },
      });
      const isInfill = m.shift_type.toLowerCase() === "infill";
      return { member: m, isInfill, firstBreak, secondBreak, ...computed };
    });
  }, [members, assignmentsByMember, openToiletIds, shiftDate, nowMs, shift?.settings]);

  const slotOptions = useMemo(() => {
    const sorted = [...slots].sort((a, b) =>
      a.break_no !== b.break_no ? a.break_no - b.break_no : a.position - b.position
    );
    return sorted.map((s) => ({
      value: `${s.break_no}:${s.position}`,
      label:
        s.position === 0
          ? s.break_no === 1
            ? `Infill · ${formatLondonTime(s.starts_at)}`
            : `Infill OT · ${formatLondonTime(s.starts_at)}`
          : `B${s.break_no} · ${formatLondonTime(s.starts_at)}`,
      breakNo: s.break_no,
      startsAt: s.starts_at,
    }));
  }, [slots]);

  const mainRows = useMemo(() => rows.filter((r) => !r.isInfill), [rows]);
  const infillRows = useMemo(() => rows.filter((r) => r.isInfill), [rows]);
  const allTally = useMemo(() => tallyLiveStatuses(rows.map((r) => r.status)), [rows]);
  const transferAlerts = useMemo(() => rows.filter((r) => r.member.transfer_alert_at), [rows]);
  const pastEndAlerts = useMemo(
    () => rows.filter((r) => !r.member.gone_at && (r.pastEndTime || r.infillPastEnd)),
    [rows]
  );

  function handleSort(key: LiveSortKey, defaultDir: SortDirection = "asc") {
    setSort((prev) => toggleSort(prev, key, defaultDir));
  }

  const activeFilterCount =
    (statusFilter !== "all" ? 1 : 0) +
    (groupFilter !== "all" ? 1 : 0) +
    (slotFilter !== "all" ? 1 : 0) +
    (search.trim() !== "" ? 1 : 0);

  const activeSlotLabel =
    slotFilter !== "all"
      ? slotOptions.find((o) => o.value === slotFilter)?.label ?? slotFilter
      : null;

  function clearAllFilters() {
    setStatusFilter("all");
    setGroupFilter("all");
    setSlotFilter("all");
    setSearch("");
  }

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = rows.filter((r) => {
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      if (groupFilter === "main" && r.isInfill) return false;
      if (groupFilter === "infill" && !r.isInfill) return false;
      if (slotFilter !== "all") {
        const target = slotOptions.find((o) => o.value === slotFilter);
        if (target) {
          const matchesB1 = target.breakNo === 1 && r.firstBreak?.startsAt === target.startsAt;
          const matchesB2 = target.breakNo === 2 && r.secondBreak?.startsAt === target.startsAt;
          if (!matchesB1 && !matchesB2) return false;
        }
      }
      if (!q) return true;
      return (
        r.member.employee.username.toLowerCase().includes(q) ||
        (r.member.station ?? "").toLowerCase().includes(q) ||
        (r.member.new_station ?? "").toLowerCase().includes(q)
      );
    });

    const tieBreak = (a: (typeof rows)[number], b: (typeof rows)[number]) => {
      const stCmp = compareStrings(
        a.member.new_station ?? a.member.station,
        b.member.new_station ?? b.member.station
      );
      if (stCmp !== 0) return stCmp;
      return compareStrings(a.member.employee.username, b.member.employee.username);
    };

    return [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (sort.key) {
        case "status":
          cmp = compareNumbers(
            LIVE_STATUS_PRIORITY[a.status],
            LIVE_STATUS_PRIORITY[b.status],
            sort.dir
          );
          break;
        case "username":
          cmp = compareStrings(a.member.employee.username, b.member.employee.username, sort.dir);
          break;
        case "station":
          cmp = compareStrings(a.member.station, b.member.station, sort.dir);
          break;
        case "new_station":
          cmp = compareStrings(a.member.new_station, b.member.new_station, sort.dir);
          break;
        case "b1":
          cmp = compareTimestamps(a.firstBreak?.startsAt, b.firstBreak?.startsAt, sort.dir);
          break;
        case "b2":
          cmp = compareTimestamps(a.secondBreak?.startsAt, b.secondBreak?.startsAt, sort.dir);
          break;
      }
      return cmp !== 0 ? cmp : tieBreak(a, b);
    });
  }, [rows, statusFilter, groupFilter, slotFilter, slotOptions, search, sort]);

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
    });
    const currentMap = new Map<string, string | null>();
    for (const m of members) {
      currentMap.set(m.employee.username.toUpperCase(), m.new_station ?? m.station ?? null);
    }
    const diff = computeStationDiff(parsed.rows, currentMap);
    return { parsed, diff };
  }, [stationPasteText, members]);

  const bulkScanPreview = useMemo(() => {
    if (!bulkScanText.trim()) return null;
    const parsed = parseBulkScanUsernames(bulkScanText);
    const rowByUsername = new Map(
      rows.map((r) => [r.member.employee.username.toUpperCase(), r])
    );
    const targetSlot =
      bulkScanMode === "out" && bulkScanSlotFilter !== "all"
        ? slotOptions.find((o) => o.value === bulkScanSlotFilter) ?? null
        : null;

    type ItemKind = "ready" | "ready_auto_assign" | "skipped" | "unknown" | "invalid" | "duplicate";
    interface BulkPreviewItem {
      lineNumber: number;
      username: string;
      kind: ItemKind;
      label: string;
      member?: ExtendedShiftMember;
      breakNo?: 1 | 2;
      autoAssignBreakNo?: 1 | 2;
    }

    const items: BulkPreviewItem[] = [];
    let readyCount = 0;
    let skippedCount = 0;
    let unknownCount = 0;
    let invalidOrDupCount = 0;

    for (const token of parsed.tokens) {
      if (token.status === "invalid") {
        invalidOrDupCount += 1;
        items.push({
          lineNumber: token.lineNumber,
          username: token.raw,
          kind: "invalid",
          label: token.reason ?? "Invalid username",
        });
        continue;
      }
      if (token.status === "duplicate_in_paste") {
        invalidOrDupCount += 1;
        items.push({
          lineNumber: token.lineNumber,
          username: token.username,
          kind: "duplicate",
          label: "Repeated in paste (skipped)",
        });
        continue;
      }

      const row = rowByUsername.get(token.username);
      if (!row) {
        unknownCount += 1;
        items.push({
          lineNumber: token.lineNumber,
          username: token.username,
          kind: "unknown",
          label: "Not on this chamber's shift",
        });
        continue;
      }

      if (row.member.gone_at) {
        skippedCount += 1;
        items.push({
          lineNumber: token.lineNumber,
          username: token.username,
          kind: "skipped",
          label: "Already gone home",
        });
        continue;
      }

      if (row.member.moved_to_area) {
        skippedCount += 1;
        items.push({
          lineNumber: token.lineNumber,
          username: token.username,
          kind: "skipped",
          label: `Moved to ${row.member.moved_to_area}`,
        });
        continue;
      }

      const outBreak =
        row.firstBreak && row.firstBreak.startedAt && !row.firstBreak.returnedAt
          ? row.firstBreak
          : row.secondBreak && row.secondBreak.startedAt && !row.secondBreak.returnedAt
          ? row.secondBreak
          : null;

      const nextUnstarted =
        row.firstBreak && !row.firstBreak.startedAt
          ? row.firstBreak
          : row.secondBreak && !row.secondBreak.startedAt
          ? row.secondBreak
          : null;

      if (bulkScanMode === "back") {
        if (!outBreak) {
          skippedCount += 1;
          items.push({
            lineNumber: token.lineNumber,
            username: token.username,
            kind: "skipped",
            label: "Not currently out on a break",
          });
          continue;
        }
        readyCount += 1;
        items.push({
          lineNumber: token.lineNumber,
          username: token.username,
          kind: "ready",
          label: `Scan Back from B${outBreak.breakNo} (out ${formatLondonTime(outBreak.startedAt)})`,
          member: row.member,
          breakNo: outBreak.breakNo,
        });
      } else {
        if (outBreak) {
          skippedCount += 1;
          items.push({
            lineNumber: token.lineNumber,
            username: token.username,
            kind: "skipped",
            label: `Already out on B${outBreak.breakNo}`,
          });
          continue;
        }
        if (!nextUnstarted) {
          const st = row.member.shift_type.toLowerCase();
          const autoBreakNo: 1 | 2 | null = !row.firstBreak
            ? 1
            : !row.secondBreak && st !== "10pm" && st !== "infill"
            ? 2
            : null;
          if (!autoBreakNo) {
            skippedCount += 1;
            items.push({
              lineNumber: token.lineNumber,
              username: token.username,
              kind: "skipped",
              label: "All breaks already used",
            });
            continue;
          }
          readyCount += 1;
          items.push({
            lineNumber: token.lineNumber,
            username: token.username,
            kind: "ready_auto_assign",
            label: targetSlot
              ? `Auto-assign ${targetSlot.label} & Scan Out`
              : `Auto-assign nearest B${autoBreakNo} slot & Scan Out`,
            member: row.member,
            autoAssignBreakNo: autoBreakNo,
          });
          continue;
        }
        if (
          targetSlot &&
          (nextUnstarted.breakNo !== targetSlot.breakNo ||
            nextUnstarted.startsAt !== targetSlot.startsAt)
        ) {
          skippedCount += 1;
          items.push({
            lineNumber: token.lineNumber,
            username: token.username,
            kind: "skipped",
            label: `Booked for B${nextUnstarted.breakNo} · ${formatLondonTime(nextUnstarted.startsAt)} (not ${targetSlot.label})`,
          });
          continue;
        }
        readyCount += 1;
        items.push({
          lineNumber: token.lineNumber,
          username: token.username,
          kind: "ready",
          label: `Scan Out for B${nextUnstarted.breakNo} (${formatLondonTime(nextUnstarted.startsAt)})`,
          member: row.member,
          breakNo: nextUnstarted.breakNo,
        });
      }
    }

    return { items, readyCount, skippedCount, unknownCount, invalidOrDupCount };
  }, [bulkScanText, bulkScanMode, bulkScanSlotFilter, rows, slotOptions]);

  const copySheetData = useMemo(() => {
    const targetSlot =
      copySheetSlotFilter !== "all"
        ? slotOptions.find((o) => o.value === copySheetSlotFilter) ?? null
        : null;

    const entries: { username: string; timestamp: string | null; sortMs: number }[] = [];

    for (const r of rows) {
      const breaks = [r.firstBreak, r.secondBreak].filter(
        (b): b is LiveAssignmentInput => Boolean(b)
      );

      let matched: LiveAssignmentInput | null = null;
      for (const b of breaks) {
        if (targetSlot && (b.breakNo !== targetSlot.breakNo || b.startsAt !== targetSlot.startsAt)) {
          continue;
        }
        if (copySheetMode === "currently_out" && b.startedAt && !b.returnedAt) {
          matched = b;
          break;
        }
        if (copySheetMode === "scanned_out" && b.startedAt) {
          matched = b;
        }
        if (copySheetMode === "returned" && b.returnedAt) {
          matched = b;
        }
      }

      if (!matched) continue;
      const ts = copySheetMode === "returned" ? matched.returnedAt : matched.startedAt;
      entries.push({
        username: r.member.employee.username.toUpperCase(),
        timestamp: ts,
        sortMs: ts ? new Date(ts).getTime() : 0,
      });
    }

    entries.sort((a, b) => a.sortMs - b.sortMs || a.username.localeCompare(b.username));

    const lines = entries.map((e) =>
      copySheetIncludeTime && e.timestamp ? `${e.username}\t${formatLondonTime(e.timestamp)}` : e.username
    );

    return { count: entries.length, text: lines.join("\n") };
  }, [rows, slotOptions, copySheetMode, copySheetSlotFilter, copySheetIncludeTime]);

  async function handleCopyForSheet() {
    if (!copySheetData.text) return;
    try {
      await navigator.clipboard.writeText(copySheetData.text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = copySheetData.text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopySheetCopied(true);
    setStatusBanner(
      `Copied ${copySheetData.count} username${copySheetData.count === 1 ? "" : "s"} for Google Sheet.`
    );
    setTimeout(() => setCopySheetCopied(false), 2000);
  }

  async function handleApplyBulkScan() {
    if (!bulkScanPreview || bulkScanPreview.readyCount === 0 || !shift) return;
    setErrorBanner(null);
    setStatusBanner(null);
    setBulkScanResult(null);

    if (!navigator.onLine) {
      setErrorBanner("Offline — bulk scan NOT saved.");
      playScanTone("invalid", soundEnabled);
      return;
    }

    setSaving(true);
    const errors: string[] = [];
    let conflicts = 0;
    const bulkItems: { shift_member_id: string; expected_version: number; break_no: 1 | 2 }[] = [];

    try {
      let availableSlots = slots;
      const needsAutoAssign = bulkScanPreview.items.some((i) => i.kind === "ready_auto_assign");
      if (needsAutoAssign && availableSlots.length === 0) {
        const { data: ensuredSlots } = await supabase.rpc("ensure_break_slots", {
          p_shift_id: shift.id,
          p_chamber_id: selectedChamberId,
        });
        if (ensuredSlots) {
          availableSlots = ensuredSlots as BreakSlotRow[];
          setSlots(availableSlots);
        }
      }

      const targetSlot =
        bulkScanMode === "out" && bulkScanSlotFilter !== "all"
          ? slotOptions.find((o) => o.value === bulkScanSlotFilter) ?? null
          : null;

      for (const item of bulkScanPreview.items) {
        if (!item.member) continue;
        if (item.kind === "ready" && item.breakNo) {
          bulkItems.push({
            shift_member_id: item.member.id,
            expected_version: item.member.version,
            break_no: item.breakNo,
          });
        } else if (item.kind === "ready_auto_assign" && item.autoAssignBreakNo) {
          let chosenSlot: BreakSlotRow | undefined;
          if (targetSlot) {
            chosenSlot = availableSlots.find(
              (s) => s.break_no === targetSlot.breakNo && s.starts_at === targetSlot.startsAt
            );
          }
          if (!chosenSlot) {
            const currentMs = Date.now();
            chosenSlot = availableSlots
              .filter((s) => s.break_no === item.autoAssignBreakNo)
              .sort(
                (a, b) =>
                  Math.abs(new Date(a.starts_at).getTime() - currentMs) -
                  Math.abs(new Date(b.starts_at).getTime() - currentMs)
              )[0];
          }
          if (!chosenSlot) {
            errors.push(`${item.username}: no slot configured for Break ${item.autoAssignBreakNo}`);
            continue;
          }

          const { data: assignRes, error: assignErr } = await supabase.rpc("override_assignment", {
            p_shift_member_id: item.member.id,
            p_expected_version: item.member.version,
            p_break_no: chosenSlot.break_no,
            p_slot_id: chosenSlot.id,
            p_source: "manual",
            p_reason: "Auto-assigned on Live Board bulk paste scan",
            p_request_id: makeRequestId("bulk_paste_auto_assign"),
          });
          if (assignErr) {
            errors.push(`${item.username}: ${assignErr.message}`);
            continue;
          }
          const assignPayload = assignRes as { status: string; message?: string };
          if (assignPayload.status === "conflict") {
            conflicts += 1;
            continue;
          }
          bulkItems.push({
            shift_member_id: item.member.id,
            expected_version: item.member.version + 1,
            break_no: chosenSlot.break_no as 1 | 2,
          });
        }
      }

      let ok = 0;
      if (bulkItems.length > 0) {
        const rpcAction = bulkScanMode === "out" ? "started" : "back";
        const { data: bulkRes, error: bulkErr } = await supabase.rpc("bulk_live_action", {
          p_items: bulkItems,
          p_action: rpcAction,
          p_request_id: makeRequestId(`bulk_paste_${rpcAction}`),
        });
        if (bulkErr) {
          setErrorBanner(bulkErr.message);
          playScanTone("invalid", soundEnabled);
          return;
        }
        const payload = bulkRes as { ok?: number; conflicts?: number };
        ok = payload.ok ?? 0;
        conflicts += payload.conflicts ?? 0;
      }

      const skippedTotal =
        bulkScanPreview.skippedCount +
        bulkScanPreview.unknownCount +
        bulkScanPreview.invalidOrDupCount;

      setBulkScanResult({ ok, skipped: skippedTotal, conflicts, errors });
      playScanTone(ok > 0 ? "success" : "duplicate", soundEnabled);
      const verb = bulkScanMode === "out" ? "Scanned OUT" : "Scanned BACK";
      setStatusBanner(
        `${verb} ${ok} staff${skippedTotal > 0 ? ` (${skippedTotal} skipped)` : ""}${
          conflicts > 0 ? ` · ${conflicts} conflict(s)` : ""
        }.`
      );
      await loadData();

      if (errors.length === 0 && conflicts === 0) {
        setBulkScanText("");
        setShowBulkScanModal(false);
      }
    } finally {
      setSaving(false);
    }
  }

  async function runAction(
    member: ExtendedShiftMember,
    action: string,
    breakNo?: 1 | 2,
    newEndAt?: string | null
  ) {
    setErrorBanner(null);
    setStatusBanner(null);
    if (!navigator.onLine) {
      setErrorBanner("Offline — action NOT saved.");
      return;
    }
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc("live_action", {
        p_shift_member_id: member.id,
        p_expected_version: member.version,
        p_action: action,
        p_break_no: breakNo ?? null,
        p_snooze_minutes: Number(shift?.settings?.snooze_minutes ?? 15),
        p_new_end_at: newEndAt ?? null,
        p_request_id: makeRequestId(action),
      });
      if (error) {
        setErrorBanner(error.message);
        return;
      }
      const res = data as { status: string; message?: string };
      if (res.status === "conflict") {
        setErrorBanner(res.message ?? "Updated on another device. Refreshing…");
      } else {
        setStatusBanner(`${member.employee.username}: ${action.replace("_", " ")} saved.`);
        if (action === "started" && breakNo) {
          pushUndo(`${member.employee.username} Start B${breakNo}`, async () => {
            await supabase
              .from("assignments")
              .update({ started_at: null })
              .eq("shift_member_id", member.id)
              .eq("break_no", breakNo);
          });
        } else if (action === "back" && breakNo) {
          pushUndo(`${member.employee.username} Back B${breakNo}`, async () => {
            await supabase
              .from("assignments")
              .update({ returned_at: null })
              .eq("shift_member_id", member.id)
              .eq("break_no", breakNo);
          });
        } else if (action === "gone_home") {
          pushUndo(`${member.employee.username} Gone home`, async () => {
            await supabase
              .from("shift_members")
              .update({ gone_at: null })
              .eq("id", member.id);
          });
        } else if (action === "still_picking" || action === "still_out") {
          const prevSnooze = member.snoozed_until ?? null;
          pushUndo(`${member.employee.username} Snooze`, async () => {
            await supabase
              .from("shift_members")
              .update({ snoozed_until: prevSnooze })
              .eq("id", member.id);
          });
        } else if (action === "set_overtime") {
          const prevEnd = member.expected_end_at ?? null;
          pushUndo(`${member.employee.username} End time`, async () => {
            await supabase
              .from("shift_members")
              .update({ expected_end_at: prevEnd })
              .eq("id", member.id);
          });
        }
      }
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  async function handleUndoGoneHome(member: ExtendedShiftMember) {
    setErrorBanner(null);
    setStatusBanner(null);
    if (!navigator.onLine) {
      setErrorBanner("Offline — undo NOT saved.");
      return;
    }
    setSaving(true);
    try {
      const { data: updated, error } = await supabase
        .from("shift_members")
        .update({ gone_at: null, version: member.version + 1 })
        .eq("id", member.id)
        .eq("version", member.version)
        .select("id")
        .maybeSingle();

      if (error) {
        setErrorBanner(error.message);
        return;
      }
      if (!updated) {
        setErrorBanner("Updated on another device. Refreshing…");
      } else {
        setStatusBanner(`${member.employee.username} restored from Gone home.`);
      }
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  async function handleBreakScan(rawInput?: string) {
    const raw = (rawInput ?? scanInputRef.current?.value ?? scanValue).trim().toUpperCase();
    setScanValue("");
    if (!raw) return;

    setErrorBanner(null);
    setStatusBanner(null);

    if (!navigator.onLine) {
      setErrorBanner("Offline — break scan NOT saved.");
      playScanTone("invalid", soundEnabled);
      requestAnimationFrame(() => scanInputRef.current?.focus());
      return;
    }

    const row = rows.find((r) => r.member.employee.username.toUpperCase() === raw);
    if (!row) {
      if (shift) {
        try {
          const { data: otherData, error: otherErr } = await supabase.rpc(
            "find_shift_member_other_chamber",
            {
              p_shift_id: shift.id,
              p_chamber_id: selectedChamberId,
              p_username: raw,
            }
          );
          if (!otherErr && otherData && (otherData as { found?: boolean }).found) {
            setCrossChamberMatch(otherData as CrossChamberMatch);
            playScanTone("duplicate", soundEnabled);
            return;
          }
        } catch {
          // Fall back to standard not-on-shift message if lookup is unavailable
        }
      }
      setErrorBanner(`${raw} is not on this chamber's shift.`);
      playScanTone("unknown", soundEnabled);
      requestAnimationFrame(() => scanInputRef.current?.focus());
      return;
    }

    if (row.member.gone_at) {
      setErrorBanner(`${raw} has already gone home.`);
      playScanTone("duplicate", soundEnabled);
      requestAnimationFrame(() => scanInputRef.current?.focus());
      return;
    }

    if (row.member.moved_to_area) {
      setErrorBanner(`${raw} is currently moved to ${row.member.moved_to_area}. Return them to Pick first.`);
      playScanTone("duplicate", soundEnabled);
      requestAnimationFrame(() => scanInputRef.current?.focus());
      return;
    }

    const outBreak =
      row.firstBreak && row.firstBreak.startedAt && !row.firstBreak.returnedAt
        ? row.firstBreak
        : row.secondBreak && row.secondBreak.startedAt && !row.secondBreak.returnedAt
        ? row.secondBreak
        : null;

    const nextUnstarted =
      row.firstBreak && !row.firstBreak.startedAt
        ? row.firstBreak
        : row.secondBreak && !row.secondBreak.startedAt
        ? row.secondBreak
        : null;

    if (scanMode === "back" || (scanMode === "auto" && outBreak)) {
      if (!outBreak) {
        setErrorBanner(`${raw} is not currently out on a break.`);
        playScanTone("duplicate", soundEnabled);
      } else {
        await runAction(row.member, "back", outBreak.breakNo);
        playScanTone("success", soundEnabled);
        setStatusBanner(`${raw} returned from Break ${outBreak.breakNo}.`);
      }
    } else {
      if (outBreak) {
        setErrorBanner(`${raw} is already out on Break ${outBreak.breakNo}.`);
        playScanTone("duplicate", soundEnabled);
      } else if (!nextUnstarted) {
        // Auto-assign an unbooked member on-the-fly so forgotten break assignments never block scanning
        const targetBreakNo: 1 | 2 | null = !row.firstBreak
          ? 1
          : !row.secondBreak && row.member.shift_type.toLowerCase() !== "10pm" && row.member.shift_type.toLowerCase() !== "infill"
          ? 2
          : null;

        if (!targetBreakNo) {
          setErrorBanner(`${raw} has already used all breaks for their shift.`);
          playScanTone("duplicate", soundEnabled);
          requestAnimationFrame(() => scanInputRef.current?.focus());
          return;
        }

        let availableSlots = slots;
        if (availableSlots.length === 0 && shift) {
          const { data: ensuredSlots } = await supabase.rpc("ensure_break_slots", {
            p_shift_id: shift.id,
            p_chamber_id: selectedChamberId,
          });
          if (ensuredSlots) {
            availableSlots = ensuredSlots as BreakSlotRow[];
            setSlots(availableSlots);
          }
        }

        let chosenSlot: BreakSlotRow | undefined;
        if (slotFilter !== "all") {
          const targetSlot = slotOptions.find((o) => o.value === slotFilter);
          if (targetSlot) {
            chosenSlot = availableSlots.find(
              (s) => s.break_no === targetSlot.breakNo && s.starts_at === targetSlot.startsAt
            );
          }
        }
        if (!chosenSlot) {
          const nowMs = Date.now();
          chosenSlot = availableSlots
            .filter((s) => s.break_no === targetBreakNo)
            .sort(
              (a, b) =>
                Math.abs(new Date(a.starts_at).getTime() - nowMs) -
                Math.abs(new Date(b.starts_at).getTime() - nowMs)
            )[0];
        }

        if (!chosenSlot) {
          setErrorBanner(`${raw} has no break slot configured for Break ${targetBreakNo}.`);
          playScanTone("duplicate", soundEnabled);
          requestAnimationFrame(() => scanInputRef.current?.focus());
          return;
        }

        setSaving(true);
        try {
          const { data: assignRes, error: assignErr } = await supabase.rpc("override_assignment", {
            p_shift_member_id: row.member.id,
            p_expected_version: row.member.version,
            p_break_no: chosenSlot.break_no,
            p_slot_id: chosenSlot.id,
            p_source: "manual",
            p_reason: "Auto-assigned on Live Board scan",
            p_request_id: makeRequestId("live_auto_assign"),
          });
          if (assignErr) {
            setErrorBanner(assignErr.message);
            playScanTone("invalid", soundEnabled);
            return;
          }
          const assignPayload = assignRes as { status: string; message?: string };
          if (assignPayload.status === "conflict") {
            setErrorBanner(assignPayload.message ?? "Updated on another device. Refreshing…");
            await loadData();
            return;
          }

          const updatedMember = { ...row.member, version: row.member.version + 1 };
          await runAction(updatedMember, "started", chosenSlot.break_no as 1 | 2);
          playScanTone("success", soundEnabled);
          setStatusBanner(
            `${raw} was unbooked — auto-assigned to B${chosenSlot.break_no} (${formatLondonTime(chosenSlot.starts_at)}) and scanned OUT.`
          );
        } finally {
          setSaving(false);
        }
      } else {
        // If manager locked the scanner to a specific slot (e.g. 21:00), block wrong-slot scans
        if (slotFilter !== "all") {
          const targetSlot = slotOptions.find((o) => o.value === slotFilter);
          if (targetSlot) {
            const bookedTime = formatLondonTime(nextUnstarted.startsAt);
            const targetTime = formatLondonTime(targetSlot.startsAt);
            if (
              nextUnstarted.breakNo !== targetSlot.breakNo ||
              nextUnstarted.startsAt !== targetSlot.startsAt
            ) {
              setErrorBanner(
                `${raw} is booked for B${nextUnstarted.breakNo} · ${bookedTime}, NOT ${targetSlot.label}. Switch scanner to "Any slot" or override in Planner.`
              );
              playScanTone("duplicate", soundEnabled);
              requestAnimationFrame(() => scanInputRef.current?.focus());
              return;
            }
            await runAction(row.member, "started", nextUnstarted.breakNo);
            playScanTone("success", soundEnabled);
            setStatusBanner(`${raw} scanned OUT for ${targetSlot.label} (${targetTime}).`);
            requestAnimationFrame(() => scanInputRef.current?.focus());
            return;
          }
        }
        await runAction(row.member, "started", nextUnstarted.breakNo);
        playScanTone("success", soundEnabled);
        setStatusBanner(
          `${raw} scanned OUT for Break ${nextUnstarted.breakNo} (${formatLondonTime(nextUnstarted.startsAt)}).`
        );
      }
    }

    requestAnimationFrame(() => scanInputRef.current?.focus());
  }

  function renderBreakCell(b: LiveAssignmentInput | null) {
    if (!b) return <span className="text-xs text-slate-400">—</span>;
    const slotTime = formatLondonTime(b.startsAt);
    if (b.returnedAt) {
      return (
        <div className="space-y-0.5">
          <span className="inline-flex items-center rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
            Done · {slotTime}
          </span>
          <div className="font-mono text-[10px] text-slate-500">
            {formatLondonTime(b.startedAt)} → {formatLondonTime(b.returnedAt)}
          </div>
        </div>
      );
    }
    if (b.startedAt) {
      return (
        <div className="space-y-0.5">
          <span className="inline-flex items-center rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-800">
            Out · {slotTime}
          </span>
          <div className="font-mono text-[10px] text-indigo-700">
            Out {formatLondonTime(b.startedAt)}
          </div>
        </div>
      );
    }
    const isDue = nowMs >= new Date(b.startsAt).getTime();
    return (
      <span
        className={`inline-flex items-center rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ${
          isDue ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-700"
        }`}
      >
        {isDue ? `Due · ${slotTime}` : slotTime}
      </span>
    );
  }

  async function handleGrantInfillOvertime(member: ExtendedShiftMember) {
    setErrorBanner(null);
    setStatusBanner(null);
    if (!navigator.onLine) {
      setErrorBanner("Offline — overtime NOT saved.");
      return;
    }
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc("grant_infill_overtime", {
        p_shift_member_id: member.id,
        p_expected_version: member.version,
        p_end_hhmm: "06:00",
        p_ot_break_hhmm: "04:30",
        p_ot_break_minutes: 20,
        p_request_id: makeRequestId("infill_ot"),
      });
      if (error) {
        setErrorBanner(error.message);
        return;
      }
      const res = data as { status: string; message?: string };
      if (res.status === "conflict") {
        setErrorBanner(res.message ?? "Updated on another device. Refreshing…");
      } else {
        setStatusBanner(
          `${member.employee.username}: Overtime authorised until 06:00 (+20m break at 04:30).`
        );
      }
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  async function runBulkAction(action: "started" | "back") {
    const items = selectedIds
      .map((id) => rows.find((r) => r.member.id === id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r && r.activeBreak))
      .map((r) => ({
        shift_member_id: r.member.id,
        expected_version: r.member.version,
        break_no: r.activeBreak!.breakNo,
      }));

    if (items.length === 0) {
      setErrorBanner("Select staff who have an active break.");
      return;
    }
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc("bulk_live_action", {
        p_items: items,
        p_action: action,
        p_request_id: makeRequestId(`bulk_${action}`),
      });
      if (error) {
        setErrorBanner(error.message);
        return;
      }
      const res = data as { ok: number; conflicts: number };
      setStatusBanner(`Bulk ${action}: ${res.ok} updated (${res.conflicts} conflicts).`);
      if (res.ok > 0) {
        pushUndo(`Bulk ${action} (${items.length})`, async () => {
          const field = action === "started" ? { started_at: null } : { returned_at: null };
          await Promise.all(
            items.map((it) =>
              supabase
                .from("assignments")
                .update(field)
                .eq("shift_member_id", it.shift_member_id)
                .eq("break_no", it.break_no)
            )
          );
        });
      }
      setSelectedIds([]);
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  async function handleCrossChamberAction(
    match: CrossChamberMatch,
    scanAction: "none" | "started" | "back"
  ) {
    setErrorBanner(null);
    setStatusBanner(null);
    if (!navigator.onLine) {
      setErrorBanner("Offline — action NOT saved.");
      playScanTone("invalid", soundEnabled);
      return;
    }
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc("transfer_and_scan_break", {
        p_shift_member_id: match.shift_member_id,
        p_expected_version: match.version,
        p_target_chamber_id: selectedChamberId,
        p_scan_action: scanAction,
        p_request_id: makeRequestId(`xchamber_${scanAction}`),
      });
      if (error) {
        setErrorBanner(error.message);
        playScanTone("invalid", soundEnabled);
        return;
      }
      const res = data as {
        status: string;
        message?: string;
        from_chamber_name?: string;
        to_chamber_name?: string;
        break_no?: number;
        slot_starts_at?: string | null;
      };
      if (res.status === "conflict") {
        setErrorBanner(res.message ?? "Updated on another device. Refreshing…");
        playScanTone("duplicate", soundEnabled);
      } else if (res.status === "moved_only") {
        setStatusBanner(
          res.message ??
            `Moved ${match.username} from ${res.from_chamber_name ?? match.chamber_name} to ${res.to_chamber_name ?? "this chamber"}.`
        );
        playScanTone("duplicate", soundEnabled);
      } else {
        const fromName = res.from_chamber_name ?? match.chamber_name;
        const toName =
          res.to_chamber_name ??
          initialChambers.find((c) => c.id === selectedChamberId)?.name ??
          "this chamber";
        if (scanAction === "started" && res.break_no) {
          const slotLabel = res.slot_starts_at ? ` (${formatLondonTime(res.slot_starts_at)})` : "";
          setStatusBanner(
            `Moved ${match.username} from ${fromName} → ${toName} and scanned OUT for B${res.break_no}${slotLabel}.`
          );
        } else if (scanAction === "back" && res.break_no) {
          setStatusBanner(
            `Moved ${match.username} from ${fromName} → ${toName} and scanned BACK from B${res.break_no}.`
          );
        } else {
          setStatusBanner(`Moved ${match.username} from ${fromName} → ${toName}.`);
        }
        playScanTone("success", soundEnabled);
      }
      setCrossChamberMatch(null);
      await loadData();
      requestAnimationFrame(() => scanInputRef.current?.focus());
    } finally {
      setSaving(false);
    }
  }

  async function handleTransfer(member: ExtendedShiftMember, targetChamberId: string) {
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc("move_chamber", {
        p_shift_member_id: member.id,
        p_expected_version: member.version,
        p_target_chamber_id: targetChamberId,
        p_request_id: makeRequestId("move_chamber"),
      });
      if (error) {
        setErrorBanner(error.message);
        return;
      }
      const res = data as { status: string; message?: string };
      if (res.status === "moved") {
        const targetName =
          initialChambers.find((c) => c.id === targetChamberId)?.name ?? "other chamber";
        setStatusBanner(
          `Transferred ${member.employee.username} to ${targetName} (receiving chamber alerted, break kept).`
        );
        pushUndo(`Move ${member.employee.username} → ${targetName}`, async () => {
          const { data: undoRes, error: undoErr } = await supabase.rpc(
            "undo_last_member_action",
            {
              p_shift_member_id: member.id,
              p_request_id: makeRequestId("undo_move"),
            }
          );
          if (undoErr) throw new Error(undoErr.message);
          const payload = undoRes as { status: string; message?: string };
          if (payload.status !== "undone" && payload.status !== "idempotent_replay") {
            throw new Error(payload.message ?? "Could not undo transfer.");
          }
        });
      } else {
        setErrorBanner(res.message ?? "Could not transfer.");
      }
      setTransferMember(null);
      setCustomOutArea("");
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  async function handleMoveToExternalArea(member: ExtendedShiftMember, areaName: string) {
    const clean = areaName.trim();
    if (!clean) return;
    setErrorBanner(null);
    setStatusBanner(null);
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc("move_to_external_area", {
        p_shift_member_id: member.id,
        p_expected_version: member.version,
        p_area_name: clean,
        p_request_id: makeRequestId("area_out"),
      });
      if (error) {
        setErrorBanner(error.message);
        return;
      }
      const res = data as { status: string; message?: string };
      if (res.status === "moved") {
        setStatusBanner(`Moved ${member.employee.username} to ${clean}.`);
        pushUndo(`Move ${member.employee.username} → ${clean}`, async () => {
          const { error: undoErr } = await supabase.rpc("undo_last_member_action", {
            p_shift_member_id: member.id,
            p_request_id: makeRequestId("undo_area_out"),
          });
          if (undoErr) throw new Error(undoErr.message);
        });
      } else {
        setErrorBanner(res.message ?? "Could not move.");
      }
      setTransferMember(null);
      setCustomOutArea("");
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  async function handleReturnFromExternalArea(member: ExtendedShiftMember) {
    setErrorBanner(null);
    setStatusBanner(null);
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc("return_from_external_area", {
        p_shift_member_id: member.id,
        p_expected_version: member.version,
        p_request_id: makeRequestId("area_return"),
      });
      if (error) {
        setErrorBanner(error.message);
        return;
      }
      const res = data as { status: string; message?: string; from_area?: string };
      if (res.status === "returned") {
        setStatusBanner(
          `${member.employee.username} returned to Pick from ${res.from_area ?? "other area"}.`
        );
        pushUndo(`Return ${member.employee.username} to Pick`, async () => {
          const { error: undoErr } = await supabase.rpc("undo_last_member_action", {
            p_shift_member_id: member.id,
            p_request_id: makeRequestId("undo_area_return"),
          });
          if (undoErr) throw new Error(undoErr.message);
        });
      } else {
        setErrorBanner(res.message ?? "Could not return staff.");
      }
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  async function handleAddExternalArrival(e: React.FormEvent) {
    e.preventDefault();
    if (!shift) return;
    const cleanUser = incomingUsername.trim().toUpperCase();
    const fromArea =
      incomingFromArea === "__custom__" ? incomingCustomArea.trim() : incomingFromArea;
    if (!cleanUser || !fromArea) {
      setErrorBanner("Username and source area are required.");
      return;
    }

    setErrorBanner(null);
    setStatusBanner(null);
    setSaving(true);
    try {
      const { error } = await supabase.rpc("add_external_area_arrival", {
        p_shift_id: shift.id,
        p_chamber_id: selectedChamberId,
        p_username: cleanUser,
        p_from_area: fromArea,
        p_station: incomingStation.trim().toUpperCase() || null,
        p_shift_type: incomingShiftType,
        p_request_id: makeRequestId("area_in"),
      });
      if (error) {
        setErrorBanner(error.message);
        return;
      }
      setStatusBanner(`Added ${cleanUser} (came from ${fromArea}).`);
      setIncomingUsername("");
      setIncomingCustomArea("");
      setIncomingStation("");
      setShowIncomingAreaModal(false);
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  async function handleApplyStationPaste() {
    if (!shift || !stationDiffPreview) return;
    const toUpdate = stationDiffPreview.diff
      .filter((d) => d.kind === "moved" || d.kind === "initial")
      .map((d) => ({ username: d.username, new_station: d.newStation }));
    if (toUpdate.length === 0) return;

    setSaving(true);
    try {
      const { data, error } = await supabase.rpc("batch_update_new_stations", {
        p_shift_id: shift.id,
        p_chamber_id: selectedChamberId,
        p_items: toUpdate,
        p_request_id: makeRequestId("station_paste"),
      });
      if (error) {
        setErrorBanner(error.message);
        return;
      }
      const res = data as { updated: number };
      setStatusBanner(`Updated ${res.updated} station records.`);
      setStationPasteText("");
      setShowStationModal(false);
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  async function handleSnapshotNow() {
    if (!shift) return;
    setSaving(true);
    try {
      const { error } = await supabase.rpc("snapshot_hourly_counts", {
        p_shift_id: shift.id,
      });
      if (error) setErrorBanner(error.message);
      else setStatusBanner("Hourly snapshot saved.");
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmHourly(row: HourlyCountRow) {
    setSaving(true);
    try {
      const { error } = await supabase.rpc("confirm_hourly_count", {
        p_hourly_count_id: row.id,
        p_confirmed_counts: row.counts,
      });
      if (error) setErrorBanner(error.message);
      else setStatusBanner("Hour confirmed.");
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  const selectedChamber = initialChambers.find((c) => c.id === selectedChamberId) ?? null;
  const chamberTheme = getChamberTheme(selectedChamber?.name);

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Live Floor Status</h1>
          <p className="mt-0.5 text-sm text-slate-600">
            <span className="font-mono font-semibold text-slate-900">DD {shiftDate}</span>{" "}
            <span className="text-slate-400">·</span> starts 18:00 on{" "}
            <span className="font-mono">{getShiftStartDate(shiftDate)}</span>{" "}
            <span className="text-slate-400">·</span>{" "}
            <strong className="tabular-nums text-slate-900">{mainRows.length}</strong> main{" "}
            <span className="text-slate-400">·</span>{" "}
            <strong className="tabular-nums text-indigo-700">{infillRows.length}</strong> infill{" "}
            <span className="text-slate-400">·</span>{" "}
            <strong className="tabular-nums text-slate-900">{rows.length}</strong> total
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="Shift delivery date"
            value={shiftDate}
            onChange={(e) => setShiftDate(e.target.value)}
            className="min-h-[38px] rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 shadow-xs transition-colors hover:border-slate-300"
          />

          <div className="relative" ref={toolsMenuRef}>
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={toolsMenuOpen}
              onClick={() => setToolsMenuOpen((open) => !open)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 shadow-xs transition-colors hover:border-slate-300 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
            >
              <Wrench className="h-3.5 w-3.5 text-slate-500" />
              <span>Actions</span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                  toolsMenuOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {toolsMenuOpen && (
              <div
                role="menu"
                aria-label="Live board actions"
                className="absolute right-0 z-20 mt-1.5 w-60 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg ring-1 ring-slate-900/5"
              >
                <div className="px-2.5 pt-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Floor Updates
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setToolsMenuOpen(false);
                    setShowStationModal(true);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900"
                >
                  <ClipboardPaste className="h-3.5 w-3.5 text-slate-500" />
                  <span>Update Stations</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setToolsMenuOpen(false);
                    setShowIncomingAreaModal(true);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900"
                >
                  <Plus className="h-3.5 w-3.5 text-slate-500" />
                  <span>Add from other area</span>
                </button>

                <div className="my-1 border-t border-slate-100" />
                <div className="px-2.5 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Logs
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setToolsMenuOpen(false);
                    setShowMovesModal(true);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900"
                >
                  <span className="flex items-center gap-2.5">
                    <ArrowRightLeft className="h-3.5 w-3.5 text-slate-500" />
                    <span>Chamber moves</span>
                  </span>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold tabular-nums text-slate-600">
                    {chamberMoves.filter((m) => !m.undone).length}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setToolsMenuOpen(false);
                    setShowStationHistoryModal(true);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900"
                >
                  <span className="flex items-center gap-2.5">
                    <History className="h-3.5 w-3.5 text-slate-500" />
                    <span>Station log</span>
                  </span>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold tabular-nums text-slate-600">
                    {stationChanges.length}
                  </span>
                </button>

                {bulkPasteScanEnabled && (
                  <>
                    <div className="my-1 border-t border-slate-100" />
                    <div className="px-2.5 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Google Sheet
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setToolsMenuOpen(false);
                        setBulkScanResult(null);
                        setShowBulkScanModal(true);
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-50"
                    >
                      <Barcode className="h-3.5 w-3.5" />
                      <span>Paste Scan</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setToolsMenuOpen(false);
                        setCopySheetCopied(false);
                        setShowCopySheetModal(true);
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-50"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy for Sheet</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => loadData({ silent: false, forceShiftRpc: true })}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 shadow-xs transition-colors hover:border-slate-300 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Chamber switcher + segmented view toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {initialChambers.map((c) => {
            const cTheme = getChamberTheme(c.name);
            const active = c.id === selectedChamberId;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedChamberId(c.id)}
                className={`min-h-[40px] rounded-xl border px-4 text-sm font-bold transition ${
                  active ? cTheme.activeButton : cTheme.inactiveButton
                }`}
              >
                {c.name}
              </button>
            );
          })}
        </div>

        <div
          role="tablist"
          aria-label="Dashboard view"
          className="inline-flex rounded-xl border border-slate-200 bg-slate-100/90 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "live"}
            onClick={() => setTab("live")}
            className={`min-h-[34px] rounded-lg px-3.5 text-xs font-semibold transition ${
              tab === "live"
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Live Board
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "hourly"}
            onClick={() => setTab("hourly")}
            className={`min-h-[34px] rounded-lg px-3.5 text-xs font-semibold transition ${
              tab === "hourly"
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Hourly Headcount
          </button>
        </div>
      </div>

      {/* Incoming transfer alerts */}
      {transferAlerts.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 space-y-2">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-950">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <span>Incoming chamber transfers ({transferAlerts.length})</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {transferAlerts.map((r) => (
              <button
                key={r.member.id}
                type="button"
                onClick={() => runAction(r.member, "clear_transfer_alert")}
                className="inline-flex items-center gap-2 rounded-lg bg-white border border-amber-300 px-3 py-1.5 text-xs font-semibold text-amber-950"
              >
                <span className="font-mono font-bold">{r.member.employee.username}</span>
                <span>Acknowledge</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Past finish time confirmation banner (22:00 / 23:00 / 02:00 / Infill 04:30) */}
      {pastEndAlerts.length > 0 && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 p-3.5 space-y-2.5">
          <div className="flex items-center gap-2 text-sm font-bold text-rose-950">
            <Clock className="h-4 w-4 text-rose-600" />
            <span>
              Past finish time — confirm removal ({pastEndAlerts.length})
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {pastEndAlerts.map((r) => (
              <div
                key={r.member.id}
                className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs"
              >
                <span className="font-mono font-bold text-slate-900">
                  {r.member.employee.username}
                </span>
                <span className="font-mono text-rose-700 font-semibold">
                  {r.member.expected_end_at
                    ? `Ended ${formatLondonTime(r.member.expected_end_at)}`
                    : "Ended 04:30"}
                </span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => runAction(r.member, "gone_home")}
                  className="rounded-md bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700"
                >
                  Gone home
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => runAction(r.member, "set_overtime", undefined, null)}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Keep on shift
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {errorBanner && (
        <div role="alert" className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-900">
          <XCircle className="h-4 w-4 shrink-0" />
          <span>{errorBanner}</span>
        </div>
      )}
      {statusBanner && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{statusBanner}</span>
        </div>
      )}

      {tab === "live" ? (
        <>
          {/* Active status counts (always sum to total) */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            {(["Picking", "Break due", "On break", "Due back", "Toilet", "Gone home"] as LiveStatus[]).map((st) => {
              const accent = STATUS_ACCENT[st];
              const isActive = statusFilter === st;
              const isDimmed = statusFilter !== "all" && !isActive;
              return (
                <button
                  key={st}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setStatusFilter((prev) => (prev === st ? "all" : st))}
                  className={`relative overflow-hidden rounded-xl border p-3 text-left transition ${
                    isActive
                      ? `${accent.activeRing} bg-white shadow-xs`
                      : `border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50 ${
                          isDimmed ? "opacity-60 hover:opacity-100" : ""
                        }`
                  }`}
                >
                  <span aria-hidden="true" className={`absolute inset-x-0 top-0 h-1 ${accent.bar}`} />
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${accent.dot}`} />
                    <span>{st}</span>
                  </div>
                  <div
                    className={`mt-1.5 text-2xl font-bold leading-none tabular-nums ${
                      allTally[st] === 0 ? "text-slate-300" : "text-slate-900"
                    }`}
                  >
                    {allTally[st]}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Break barcode scanner (scan OUT / BACK) */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleBreakScan(scanInputRef.current?.value);
            }}
            className={`flex flex-wrap items-center gap-2 rounded-2xl border p-3 shadow-sm ${chamberTheme.accentPanel}`}
          >
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600 pr-1">
              <Barcode className="h-4 w-4 text-slate-800" />
              <span>Break scan</span>
            </div>
            <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
              {(
                [
                  { id: "auto", label: "Auto" },
                  { id: "out", label: "Scan Out" },
                  { id: "back", label: "Scan Back" },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setScanMode(m.id)}
                  className={`min-h-[32px] rounded-md px-3 text-xs font-semibold transition ${
                    scanMode === m.id
                      ? "bg-slate-900 text-white shadow-xs"
                      : "text-slate-700 hover:bg-white/60"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            {activeSlotLabel && (
              <button
                type="button"
                onClick={() => setSlotFilter("all")}
                title="Scanner is locked to this slot — click to unlock"
                className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100"
              >
                <span>Slot: {activeSlotLabel}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            <input
              ref={scanInputRef}
              type="text"
              autoComplete="off"
              disabled={saving}
              value={scanValue}
              onChange={(e) => setScanValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  handleBreakScan(e.currentTarget.value);
                }
              }}
              placeholder="Scan badge or type username to start / end break…"
              className={`flex-1 min-w-[220px] min-h-[42px] rounded-xl border-2 bg-white px-3.5 font-mono text-sm font-bold uppercase focus:outline-none focus:ring-4 ${chamberTheme.scannerBorder}`}
            />
            <button
              type="submit"
              disabled={saving}
              className="min-h-[42px] rounded-xl bg-slate-900 px-5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Scan
            </button>
            <button
              type="button"
              onClick={() => setSoundEnabled((v) => !v)}
              className="inline-flex min-h-[42px] items-center justify-center rounded-xl border border-slate-300 bg-white px-3 text-slate-700 hover:bg-slate-50"
              aria-label={soundEnabled ? "Mute sound" : "Enable sound"}
            >
              {soundEnabled ? <Volume2 className="h-4 w-4 text-emerald-600" /> : <VolumeX className="h-4 w-4 text-slate-400" />}
            </button>
          </form>

          {/* Filters & bulk actions */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-200 bg-white p-2.5 shadow-xs">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Find username or station…"
                  className="min-h-[36px] rounded-lg border border-slate-200 bg-slate-50/50 pl-9 pr-3 text-xs font-medium text-slate-900 transition-colors focus:border-slate-400 focus:bg-white focus:outline-none"
                />
              </div>
              <select
                aria-label="Filter by break slot and lock scanner"
                value={slotFilter}
                onChange={(e) => setSlotFilter(e.target.value)}
                className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:border-slate-300"
              >
                <option value="all">All break slots</option>
                {slotOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter by staff group"
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value as "all" | "main" | "infill")}
                className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:border-slate-300"
              >
                <option value="all">All groups ({rows.length})</option>
                <option value="main">Main only ({mainRows.length})</option>
                <option value="infill">Infill only ({infillRows.length})</option>
              </select>
              <select
                aria-label="Sort live board"
                value={`${sort.key}:${sort.dir}`}
                onChange={(e) => {
                  const [k, d] = e.target.value.split(":") as [LiveSortKey, SortDirection];
                  setSort({ key: k, dir: d });
                }}
                className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:border-slate-300"
              >
                <option value="status:asc">Sort: Action needed first</option>
                <option value="username:asc">Sort: Username (A–Z)</option>
                <option value="username:desc">Sort: Username (Z–A)</option>
                <option value="station:asc">Sort: Station (low→high)</option>
                <option value="new_station:asc">Sort: Current station (low→high)</option>
                <option value="b1:asc">Sort: 1st Break (earliest)</option>
                <option value="b2:asc">Sort: 2nd Break (earliest)</option>
              </select>
              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-100 px-3 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-200 hover:text-slate-900"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Clear filters ({activeFilterCount})</span>
                </button>
              )}
            </div>

            {selectedIds.length > 0 ? (
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => runBulkAction("started")}
                  className="min-h-[36px] rounded-lg bg-indigo-700 px-3 text-xs font-semibold text-white hover:bg-indigo-800"
                >
                  Bulk Started ({selectedIds.length})
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => runBulkAction("back")}
                  className="min-h-[36px] rounded-lg bg-emerald-700 px-3 text-xs font-semibold text-white hover:bg-emerald-800"
                >
                  Bulk Back ({selectedIds.length})
                </button>
              </div>
            ) : (
              <span className="hidden sm:inline text-[11px] font-medium tabular-nums text-slate-500 pr-1">
                Showing {filteredRows.length} of {rows.length}
              </span>
            )}
          </div>

          {/* Live table */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
                  <tr>
                    <th className="px-3 py-3 w-8" />
                    <SortableHeader label="Username" sortKey="username" sort={sort} onSort={handleSort} />
                    <SortableHeader label="Station" sortKey="new_station" sort={sort} onSort={handleSort} />
                    <SortableHeader label="Status" sortKey="status" sort={sort} onSort={handleSort} />
                    <SortableHeader label="1st Break" sortKey="b1" sort={sort} onSort={handleSort} />
                    <SortableHeader label="2nd Break" sortKey="b2" sort={sort} onSort={handleSort} />
                    <th className="px-3 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-500">
                        <div>No staff match this filter.</div>
                        {activeFilterCount > 0 && (
                          <button
                            type="button"
                            onClick={clearAllFilters}
                            className="mt-3 inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <X className="h-3.5 w-3.5" />
                            <span>Clear filters</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map((r) => {
                      const movedStation =
                        Boolean(r.member.new_station) &&
                        r.member.new_station !== r.member.station;
                      return (
                      <tr key={r.member.id} className="hover:bg-slate-50/80">
                        <td className="px-3 py-2.5">
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(r.member.id)}
                            onChange={(e) =>
                              setSelectedIds((prev) =>
                                e.target.checked
                                  ? [...prev, r.member.id]
                                  : prev.filter((id) => id !== r.member.id)
                              )
                            }
                          />
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-mono font-bold text-slate-900">
                            {r.member.employee.username}
                          </div>
                          <div className="text-[11px] uppercase font-semibold text-slate-500">
                            {r.member.shift_type}
                            {r.infillPastEnd && (
                              <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-amber-900">
                                Past end — confirm
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-xs">
                          {movedStation ? (
                            <div className="inline-flex flex-wrap items-center gap-1">
                              <span className="text-slate-400 line-through">
                                {r.member.station ?? "—"}
                              </span>
                              <span className="text-slate-400">→</span>
                              <span className="font-semibold text-indigo-700">
                                {r.member.new_station}
                              </span>
                            </div>
                          ) : (
                            <span className="text-slate-700">
                              {r.member.new_station ?? r.member.station ?? "—"}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          {r.member.moved_to_area ? (
                            <span className="inline-flex rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900">
                              Moved: {r.member.moved_to_area}
                            </span>
                          ) : (
                            <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_BADGE[r.status]}`}>
                              {r.status}
                            </span>
                          )}
                          {r.needsNewTime && (
                            <div className="mt-0.5 text-[10px] font-bold text-red-700">
                              Needs new time (40m+)
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5">{renderBreakCell(r.firstBreak)}</td>
                        <td className="px-3 py-2.5">{renderBreakCell(r.secondBreak)}</td>
                        <td className="px-3 py-2.5 text-right">
                          <div className="inline-flex flex-wrap justify-end gap-1.5">
                            {r.activeBreak && !r.activeBreak.startedAt && (
                              <button
                                type="button"
                                onClick={() => runAction(r.member, "started", r.activeBreak!.breakNo)}
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-indigo-700 px-2.5 text-xs font-semibold text-white"
                              >
                                <Play className="h-3 w-3" /> Started
                              </button>
                            )}
                            {r.activeBreak && r.activeBreak.startedAt && !r.activeBreak.returnedAt && (
                              <button
                                type="button"
                                onClick={() => runAction(r.member, "back", r.activeBreak!.breakNo)}
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-emerald-700 px-2.5 text-xs font-semibold text-white"
                              >
                                <RotateCcw className="h-3 w-3" /> Back
                              </button>
                            )}
                            {(r.status === "Break due" || r.status === "Due back") && (
                              <button
                                type="button"
                                onClick={() =>
                                  runAction(
                                    r.member,
                                    r.status === "Break due" ? "still_picking" : "still_out"
                                  )
                                }
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 text-xs font-semibold text-amber-900"
                              >
                                <BellOff className="h-3 w-3" />{" "}
                                {r.status === "Break due" ? "Still picking" : "Still out"}
                              </button>
                            )}
                            {r.member.moved_to_area ? (
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => handleReturnFromExternalArea(r.member)}
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
                              >
                                <RotateCcw className="h-3 w-3" /> Return to Pick
                              </button>
                            ) : r.member.gone_at ? (
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => handleUndoGoneHome(r.member)}
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                              >
                                Undo gone
                              </button>
                            ) : (
                              <button
                                type="button"
                                aria-haspopup="menu"
                                aria-expanded={openRowMenu?.memberId === r.member.id}
                                aria-label={`More actions for ${r.member.employee.username}`}
                                onClick={(e) => {
                                  if (openRowMenu?.memberId === r.member.id) {
                                    setOpenRowMenu(null);
                                    return;
                                  }
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  const menuWidth = 192;
                                  const estimatedHeight = r.isInfill && !r.secondBreak ? 148 : 104;
                                  const openUp =
                                    window.innerHeight - rect.bottom < estimatedHeight + 16 &&
                                    rect.top > estimatedHeight + 16;
                                  const left = Math.max(
                                    8,
                                    Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8)
                                  );
                                  const top = openUp ? rect.top - 6 : rect.bottom + 6;
                                  setOpenRowMenu({
                                    memberId: r.member.id,
                                    top,
                                    left,
                                    openUp,
                                  });
                                }}
                                className={`inline-flex h-[34px] w-[34px] items-center justify-center rounded-lg border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 ${
                                  openRowMenu?.memberId === r.member.id
                                    ? "border-slate-400 bg-slate-100 text-slate-900"
                                    : "border-slate-200 bg-white text-slate-500 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-800"
                                }`}
                              >
                                <MoreVertical className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {openRowMenu && (() => {
            const activeRow = rows.find((item) => item.member.id === openRowMenu.memberId);
            if (!activeRow || activeRow.member.gone_at || activeRow.member.moved_to_area) {
              return null;
            }
            return (
              <div
                ref={rowMenuRef}
                role="menu"
                aria-label={`Actions for ${activeRow.member.employee.username}`}
                style={{
                  top: openRowMenu.top,
                  left: openRowMenu.left,
                  transform: openRowMenu.openUp ? "translateY(-100%)" : undefined,
                }}
                className="fixed z-50 w-48 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg ring-1 ring-slate-900/5"
              >
                <div className="px-2.5 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 font-mono">
                  {activeRow.member.employee.username}
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenRowMenu(null);
                    setTransferMember(activeRow.member);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900"
                >
                  <ArrowRightLeft className="h-3.5 w-3.5 text-slate-500" />
                  <span>Move chamber / area</span>
                </button>
                {activeRow.isInfill && !activeRow.secondBreak && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={saving}
                    onClick={() => {
                      setOpenRowMenu(null);
                      handleGrantInfillOvertime(activeRow.member);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-50 disabled:opacity-50"
                  >
                    <Clock className="h-3.5 w-3.5" />
                    <span>OT 06:00 (+20m)</span>
                  </button>
                )}
                <div className="my-1 border-t border-slate-100" />
                <button
                  type="button"
                  role="menuitem"
                  disabled={saving}
                  onClick={() => {
                    setOpenRowMenu(null);
                    runAction(activeRow.member, "gone_home");
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-50 disabled:opacity-50"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Mark gone home</span>
                </button>
              </div>
            );
          })()}
        </>
      ) : (
        /* HOURLY HEADCOUNT TAB */
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">Hourly Headcount Snapshots</h2>
              <p className="text-xs text-slate-500">
                Split into main and infill. No per-person toilet data is stored. Kept 3 months.
              </p>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={handleSnapshotNow}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white"
            >
              <Clock className="h-3.5 w-3.5" />
              <span>Save snapshot now</span>
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-3">Hour (London)</th>
                  <th className="px-4 py-3">Group</th>
                  <th className="px-4 py-3">Picking</th>
                  <th className="px-4 py-3">On break</th>
                  <th className="px-4 py-3">Toilet</th>
                  <th className="px-4 py-3">Total present</th>
                  <th className="px-4 py-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {hourlyRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-500">
                      No hourly snapshots recorded yet. Click &ldquo;Save snapshot now&rdquo; or enable the
                      hourly pg_cron job in Supabase.
                    </td>
                  </tr>
                ) : (
                  hourlyRows.map((hr) => (
                    <tr key={hr.id}>
                      <td className="px-4 py-2.5 font-mono font-semibold">
                        {formatLondonTime(hr.hour_at)}
                      </td>
                      <td className="px-4 py-2.5 uppercase text-xs font-semibold">
                        <span className={hr.staff_group === "infill" ? "text-indigo-700" : "text-slate-700"}>
                          {hr.staff_group}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">{hr.counts.picking}</td>
                      <td className="px-4 py-2.5">{hr.counts.on_break}</td>
                      <td className="px-4 py-2.5">{hr.counts.toilet}</td>
                      <td className="px-4 py-2.5 font-bold">{hr.counts.total_present}</td>
                      <td className="px-4 py-2.5 text-right">
                        {hr.confirmed_at ? (
                          <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                            Confirmed
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleConfirmHourly(hr)}
                            className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-900"
                          >
                            Confirm
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Legacy Google Sheet Copy for Sheet Modal */}
      {showCopySheetModal && bulkPasteScanEnabled && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="flex max-h-[90vh] w-full max-w-xl flex-col rounded-2xl bg-white p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Copy for Google Sheet</h2>
                <p className="mt-0.5 text-xs text-slate-600">
                  Copy staff scanned in this app (one username per line) to paste directly into a
                  column in your legacy Google Sheet.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCopySheetModal(false)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Close
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex gap-1 rounded-xl bg-slate-100 p-1">
                {(
                  [
                    { id: "currently_out", label: "Currently Out" },
                    { id: "scanned_out", label: "Scanned Out (all)" },
                    { id: "returned", label: "Returned (Back)" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setCopySheetMode(m.id);
                      setCopySheetCopied(false);
                    }}
                    className={`min-h-[36px] rounded-lg px-3 text-xs font-bold transition ${
                      copySheetMode === m.id
                        ? m.id === "returned"
                          ? "bg-emerald-700 text-white shadow-sm"
                          : "bg-indigo-600 text-white shadow-sm"
                        : "text-slate-700 hover:bg-white/70"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              <select
                aria-label="Filter copied staff by break slot"
                value={copySheetSlotFilter}
                onChange={(e) => {
                  setCopySheetSlotFilter(e.target.value);
                  setCopySheetCopied(false);
                }}
                className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-900"
              >
                <option value="all">Any slot</option>
                {slotOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

            <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={copySheetIncludeTime}
                onChange={(e) => {
                  setCopySheetIncludeTime(e.target.checked);
                  setCopySheetCopied(false);
                }}
                className="h-4 w-4 rounded border-slate-300 text-slate-900"
              />
              <span>Include scan time (tab-separated)</span>
            </label>

            <textarea
              readOnly
              rows={8}
              value={copySheetData.text}
              onFocus={(e) => e.currentTarget.select()}
              placeholder="No matching staff scanned yet for this filter."
              className="w-full rounded-xl border border-slate-300 bg-slate-50 p-3 font-mono text-xs uppercase text-slate-900 focus:border-slate-500 focus:outline-none"
            />

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-slate-500">
                <strong>{copySheetData.count}</strong>{" "}
                {copySheetData.count === 1 ? "username" : "usernames"} ready · Disable anytime in{" "}
                <strong>Settings</strong>.
              </span>
              <button
                type="button"
                disabled={copySheetData.count === 0}
                onClick={handleCopyForSheet}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-slate-900 px-5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50"
              >
                {copySheetCopied ? (
                  <>
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>Copied {copySheetData.count}!</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" />
                    <span>Copy {copySheetData.count} usernames</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Legacy Google Sheet Bulk Paste Scan Modal */}
      {showBulkScanModal && bulkPasteScanEnabled && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl bg-white p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Bulk Paste Scan</h2>
                <p className="mt-0.5 text-xs text-slate-600">
                  Copy usernames from your legacy Google Sheet (single column or full rows) and
                  paste below to scan staff out or back in bulk.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowBulkScanModal(false)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Close
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex gap-1 rounded-xl bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setBulkScanMode("out");
                    setBulkScanResult(null);
                  }}
                  className={`min-h-[38px] rounded-lg px-4 text-xs font-bold transition ${
                    bulkScanMode === "out"
                      ? "bg-indigo-600 text-white shadow-sm"
                      : "text-slate-700 hover:bg-white/70"
                  }`}
                >
                  Scan Out (Start break)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBulkScanMode("back");
                    setBulkScanResult(null);
                  }}
                  className={`min-h-[38px] rounded-lg px-4 text-xs font-bold transition ${
                    bulkScanMode === "back"
                      ? "bg-emerald-700 text-white shadow-sm"
                      : "text-slate-700 hover:bg-white/70"
                  }`}
                >
                  Scan Back (Return)
                </button>
              </div>

              {bulkScanMode === "out" && (
                <select
                  aria-label="Lock bulk scan out to a specific slot"
                  value={bulkScanSlotFilter}
                  onChange={(e) => setBulkScanSlotFilter(e.target.value)}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-900"
                >
                  <option value="all">Any slot</option>
                  {slotOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <textarea
              rows={5}
              value={bulkScanText}
              onChange={(e) => {
                setBulkScanText(e.target.value);
                setBulkScanResult(null);
              }}
              placeholder={"Paste usernames from Google Sheet…\nKAURA20\nSMITHJ1\tAZ02B05\tOut"}
              className="w-full rounded-xl border border-slate-300 p-3 font-mono text-xs uppercase focus:border-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
            />

            {bulkScanResult && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 space-y-1">
                <div className="font-semibold">
                  Done: {bulkScanResult.ok} scanned · {bulkScanResult.skipped} skipped ·{" "}
                  {bulkScanResult.conflicts} conflict(s)
                </div>
                {bulkScanResult.errors.length > 0 && (
                  <ul className="list-disc pl-4 text-[11px]">
                    {bulkScanResult.errors.map((err, idx) => (
                      <li key={idx}>{err}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {bulkScanPreview && (
              <div className="flex min-h-0 flex-1 flex-col space-y-2">
                <div className="flex flex-wrap gap-2 text-xs font-semibold">
                  <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-emerald-800">
                    Ready: {bulkScanPreview.readyCount}
                  </span>
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-700">
                    Skipped: {bulkScanPreview.skippedCount}
                  </span>
                  <span className="rounded-full bg-amber-100 px-2.5 py-1 text-amber-800">
                    Not on shift: {bulkScanPreview.unknownCount}
                  </span>
                  <span className="rounded-full bg-red-100 px-2.5 py-1 text-red-800">
                    Invalid / Dup: {bulkScanPreview.invalidOrDupCount}
                  </span>
                </div>

                <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100">
                  {bulkScanPreview.items.map((item) => (
                    <div
                      key={`${item.lineNumber}-${item.username}`}
                      className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                    >
                      <span className="font-mono font-bold text-slate-900">{item.username}</span>
                      <span
                        className={`text-right font-medium ${
                          item.kind === "ready"
                            ? "text-emerald-700"
                            : item.kind === "ready_auto_assign"
                            ? "text-indigo-700"
                            : item.kind === "unknown"
                            ? "text-amber-700"
                            : item.kind === "invalid"
                            ? "text-red-700"
                            : "text-slate-500"
                        }`}
                      >
                        {item.label}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-slate-500">
                You can disable this tool anytime in <strong>Settings</strong>.
              </span>
              <div className="flex items-center gap-2">
                {bulkScanText && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setBulkScanText("");
                      setBulkScanResult(null);
                    }}
                    className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  disabled={saving || !bulkScanPreview || bulkScanPreview.readyCount === 0}
                  onClick={handleApplyBulkScan}
                  className={`min-h-[42px] rounded-lg px-5 text-sm font-semibold text-white transition disabled:opacity-50 ${
                    bulkScanMode === "out"
                      ? "bg-indigo-600 hover:bg-indigo-700"
                      : "bg-emerald-700 hover:bg-emerald-800"
                  }`}
                >
                  {bulkScanMode === "out" ? "Scan Out" : "Scan Back"}{" "}
                  {bulkScanPreview?.readyCount ?? 0} staff
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Update Stations Paste Modal */}
      {showStationModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-white p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Update Stations (Paste)</h2>
              <button
                type="button"
                onClick={() => setShowStationModal(false)}
                className="text-sm font-semibold text-slate-500"
              >
                Close
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Paste <strong>Name + Station</strong> (from dashboard scraper) or{" "}
              <strong>Username + Station</strong> (2 or 3 columns). Blank rows are skipped,{" "}
              <code>P</code> / <code>(Left)</code> suffixes are restored automatically when known,
              and updates save to <code>new_station</code>.
            </p>
            <textarea
              rows={6}
              value={stationPasteText}
              onChange={(e) => setStationPasteText(e.target.value)}
              placeholder={"Jane Picker\tST01\nTEST002\t\tST02 (Left)"}
              className="w-full rounded-xl border border-slate-300 p-3 font-mono text-xs"
            />
            {stationDiffPreview && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-700">
                  Moved:{" "}
                  {stationDiffPreview.diff.filter((d) => d.kind === "moved").length} · Initial:{" "}
                  {stationDiffPreview.diff.filter((d) => d.kind === "initial").length} · Unchanged:{" "}
                  {stationDiffPreview.diff.filter((d) => d.kind === "unchanged").length} · Blank
                  skipped: {stationDiffPreview.parsed.skippedBlankStations.length}
                </div>
                {stationDiffPreview.parsed.unmatchedNames.length > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900">
                    <strong>Unmatched names ({stationDiffPreview.parsed.unmatchedNames.length}):</strong>{" "}
                    {stationDiffPreview.parsed.unmatchedNames.join(", ")}
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleApplyStationPaste}
                    className="min-h-[42px] rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white"
                  >
                    Apply station updates
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Station Change History Tonight Modal */}
      {showStationHistoryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  Station Changes Tonight ({stationChanges.length})
                </h2>
                <p className="text-xs text-slate-600">
                  All recorded station updates for DD {shiftDate}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowStationHistoryModal(false)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Close
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200">
              {stationChanges.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  No station changes recorded for tonight yet.
                </div>
              ) : (
                <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 font-semibold uppercase text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Staff</th>
                      <th className="px-3 py-2">From</th>
                      <th className="px-3 py-2">To</th>
                      <th className="px-3 py-2 text-right">Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {stationChanges.map((sc) => (
                      <tr key={sc.id}>
                        <td className="px-3 py-2">
                          <span className="font-mono font-bold text-slate-900">
                            {sc.username}
                          </span>
                          {sc.display_name && (
                            <span className="ml-1.5 text-slate-600">{sc.display_name}</span>
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-600">
                          {sc.from_station ?? "—"}
                        </td>
                        <td className="px-3 py-2 font-mono font-semibold text-indigo-700">
                          {sc.to_station ?? "—"}
                        </td>
                        <td className="px-3 py-2 text-right font-mono">
                          {formatLondonTime(sc.created_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Chamber Moves Tonight Modal */}
      {showMovesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  Chamber Moves Tonight ({chamberMoves.filter((m) => !m.undone).length})
                </h2>
                <p className="text-xs text-slate-600">
                  All staff transfers across chambers for DD {shiftDate}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowMovesModal(false)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Close
              </button>
            </div>

            {(() => {
              const activeMoves = chamberMoves.filter((m) => !m.undone);
              const undoneCount = chamberMoves.length - activeMoves.length;
              const visibleMoves = showUndoneMoves ? chamberMoves : activeMoves;
              const uniquePeopleCount = new Set(activeMoves.map((m) => m.shift_member_id)).size;
              const sentOut = activeMoves.filter(
                (m) => m.from_chamber_id === selectedChamberId
              ).length;
              const receivedIn = activeMoves.filter(
                (m) => m.to_chamber_id === selectedChamberId
              ).length;
              const chamberName = (id: string | null) =>
                initialChambers.find((c) => c.id === id)?.name ?? "Unknown";
              const formatFrom = (mv: ChamberMoveRow) =>
                mv.from_area ?? chamberName(mv.from_chamber_id);
              const formatTo = (mv: ChamberMoveRow) =>
                mv.to_area ?? chamberName(mv.to_chamber_id);

              const toggleExpandedMember = (memberId: string) => {
                setExpandedMoveMembers((prev) => {
                  const next = new Set(prev);
                  if (next.has(memberId)) {
                    next.delete(memberId);
                  } else {
                    next.add(memberId);
                  }
                  return next;
                });
              };

              // Build grouped person journeys (ordered by most recent move first)
              const groupedMap = new Map<
                string,
                {
                  shift_member_id: string;
                  username: string;
                  display_name: string | null;
                  legsDesc: ChamberMoveRow[];
                }
              >();
              for (const mv of visibleMoves) {
                const existing = groupedMap.get(mv.shift_member_id);
                if (existing) {
                  existing.legsDesc.push(mv);
                } else {
                  groupedMap.set(mv.shift_member_id, {
                    shift_member_id: mv.shift_member_id,
                    username: mv.username,
                    display_name: mv.display_name,
                    legsDesc: [mv],
                  });
                }
              }

              const groupedRows = Array.from(groupedMap.values())
                .map((group) => {
                  const legsAsc = [...group.legsDesc].sort((a, b) =>
                    a.created_at.localeCompare(b.created_at)
                  );
                  const activeLegs = legsAsc.filter((m) => !m.undone);
                  const pathLegs = activeLegs.length > 0 ? activeLegs : legsAsc;
                  const journeyNodes: string[] = [];
                  for (let i = 0; i < pathLegs.length; i++) {
                    const leg = pathLegs[i];
                    const fromLabel = formatFrom(leg);
                    const toLabel = formatTo(leg);
                    if (journeyNodes.length === 0) {
                      journeyNodes.push(fromLabel);
                    } else if (journeyNodes[journeyNodes.length - 1] !== fromLabel) {
                      journeyNodes.push(fromLabel);
                    }
                    if (journeyNodes[journeyNodes.length - 1] !== toLabel) {
                      journeyNodes.push(toLabel);
                    }
                  }
                  const lastMove =
                    activeLegs.length > 0
                      ? activeLegs[activeLegs.length - 1]
                      : legsAsc[legsAsc.length - 1];
                  const firstActive = activeLegs[0] ?? null;

                  let statusBadge: { label: string; className: string } | null = null;
                  if (activeLegs.length === 0) {
                    statusBadge = {
                      label: "Undone",
                      className: "bg-slate-200 text-slate-600",
                    };
                  } else if (lastMove.to_area) {
                    statusBadge = {
                      label: "Away",
                      className: "bg-amber-100 text-amber-900",
                    };
                  } else if (
                    activeLegs.length > 1 &&
                    firstActive?.from_chamber_id &&
                    lastMove.to_chamber_id === firstActive.from_chamber_id
                  ) {
                    statusBadge = {
                      label: "Returned",
                      className: "bg-slate-100 text-slate-600",
                    };
                  } else if (lastMove.to_chamber_id === selectedChamberId) {
                    statusBadge = {
                      label: `In ${chamberName(selectedChamberId)}`,
                      className: "bg-emerald-100 text-emerald-900",
                    };
                  } else if (firstActive?.from_chamber_id === selectedChamberId) {
                    statusBadge = {
                      label: "Moved out",
                      className: "bg-amber-50 text-amber-800",
                    };
                  }

                  return {
                    ...group,
                    legsAsc,
                    activeCount: activeLegs.length,
                    journeyNodes,
                    lastMoveAt: lastMove.created_at,
                    statusBadge,
                    allUndone: activeLegs.length === 0,
                  };
                })
                .sort((a, b) => b.lastMoveAt.localeCompare(a.lastMoveAt));

              return (
                <>
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-2 text-xs font-semibold">
                      <span className="rounded-full bg-slate-100 px-3 py-1 text-slate-800">
                        People: {uniquePeopleCount}
                      </span>
                      <span className="rounded-full bg-slate-100 px-3 py-1 text-slate-800">
                        Total moves: {activeMoves.length}
                      </span>
                      <span className="rounded-full bg-amber-100 px-3 py-1 text-amber-900">
                        Sent from {chamberName(selectedChamberId)}: {sentOut}
                      </span>
                      <span className="rounded-full bg-emerald-100 px-3 py-1 text-emerald-900">
                        Moved into {chamberName(selectedChamberId)}: {receivedIn}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      {undoneCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowUndoneMoves((prev) => !prev)}
                          className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                            showUndoneMoves
                              ? "border-slate-400 bg-slate-100 text-slate-800"
                              : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                          }`}
                        >
                          {showUndoneMoves ? "Hide" : "Show"} undone ({undoneCount})
                        </button>
                      )}
                      <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold">
                        <button
                          type="button"
                          onClick={() => setMovesViewMode("grouped")}
                          className={`rounded-md px-2.5 py-1 transition ${
                            movesViewMode === "grouped"
                              ? "bg-white text-slate-900 shadow-sm"
                              : "text-slate-600 hover:text-slate-900"
                          }`}
                        >
                          By person
                        </button>
                        <button
                          type="button"
                          onClick={() => setMovesViewMode("timeline")}
                          className={`rounded-md px-2.5 py-1 transition ${
                            movesViewMode === "timeline"
                              ? "bg-white text-slate-900 shadow-sm"
                              : "text-slate-600 hover:text-slate-900"
                          }`}
                        >
                          Timeline
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200">
                    {visibleMoves.length === 0 ? (
                      <div className="p-8 text-center text-sm text-slate-500">
                        {chamberMoves.length === 0
                          ? "No chamber moves recorded for tonight yet."
                          : "No active moves. Click \"Show undone\" to view undone transfers."}
                      </div>
                    ) : movesViewMode === "grouped" ? (
                      <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                        <thead className="sticky top-0 bg-slate-50 font-semibold uppercase text-slate-600">
                          <tr>
                            <th className="px-3 py-2">Staff</th>
                            <th className="px-3 py-2">Journey</th>
                            <th className="px-3 py-2 text-right">Last moved</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {groupedRows.map((row) => {
                            const isExpanded = expandedMoveMembers.has(row.shift_member_id);
                            return (
                              <Fragment key={row.shift_member_id}>
                                <tr
                                  onClick={() => toggleExpandedMember(row.shift_member_id)}
                                  className={`cursor-pointer transition hover:bg-slate-50 ${
                                    row.allUndone ? "bg-slate-50 text-slate-400" : ""
                                  }`}
                                >
                                  <td className="px-3 py-2.5 align-top">
                                    <div className="flex items-start gap-1.5">
                                      <span className="mt-0.5 text-slate-400">
                                        {isExpanded ? (
                                          <ChevronDown className="h-3.5 w-3.5" />
                                        ) : (
                                          <ChevronRight className="h-3.5 w-3.5" />
                                        )}
                                      </span>
                                      <div>
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          <span
                                            className={`font-mono font-bold ${
                                              row.allUndone
                                                ? "text-slate-500 line-through"
                                                : "text-slate-900"
                                            }`}
                                          >
                                            {row.username}
                                          </span>
                                          {row.display_name && (
                                            <span
                                              className={
                                                row.allUndone
                                                  ? "text-slate-400 line-through"
                                                  : "text-slate-600"
                                              }
                                            >
                                              {row.display_name}
                                            </span>
                                          )}
                                        </div>
                                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                          {row.activeCount > 0 && (
                                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                                              {row.activeCount}{" "}
                                              {row.activeCount === 1 ? "move" : "moves"}
                                            </span>
                                          )}
                                          {row.statusBadge && (
                                            <span
                                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${row.statusBadge.className}`}
                                            >
                                              {row.statusBadge.label}
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                    </div>
                                  </td>
                                  <td className="px-3 py-2.5 align-top">
                                    <div
                                      className={`flex flex-wrap items-center gap-1 font-medium ${
                                        row.allUndone ? "line-through" : "text-slate-800"
                                      }`}
                                    >
                                      {row.journeyNodes.map((node, idx) => (
                                        <span key={`${row.shift_member_id}-${idx}`} className="inline-flex items-center gap-1">
                                          {idx > 0 && (
                                            <span className="text-slate-400">→</span>
                                          )}
                                          <span
                                            className={
                                              idx === row.journeyNodes.length - 1 && !row.allUndone
                                                ? "font-semibold text-slate-900"
                                                : ""
                                            }
                                          >
                                            {node}
                                          </span>
                                        </span>
                                      ))}
                                    </div>
                                  </td>
                                  <td className="px-3 py-2.5 text-right align-top font-mono text-slate-700">
                                    {formatLondonTime(row.lastMoveAt)}
                                  </td>
                                </tr>
                                {isExpanded && (
                                  <tr
                                    key={`${row.shift_member_id}-legs`}
                                    className="bg-slate-50/70"
                                  >
                                    <td colSpan={3} className="px-4 py-2 pl-9">
                                      <div className="space-y-1.5">
                                        {row.legsAsc.map((leg, idx) => (
                                          <div
                                            key={leg.id}
                                            className={`flex items-center justify-between gap-2 text-xs ${
                                              leg.undone ? "text-slate-400 line-through" : "text-slate-700"
                                            }`}
                                          >
                                            <div className="flex flex-wrap items-center gap-1.5">
                                              <span className="w-4 font-mono text-[10px] text-slate-400">
                                                {idx + 1}.
                                              </span>
                                              <span className="font-medium">{formatFrom(leg)}</span>
                                              <span className="text-slate-400">→</span>
                                              <span className="font-medium">{formatTo(leg)}</span>
                                              {leg.undone && (
                                                <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 no-underline">
                                                  Undone
                                                </span>
                                              )}
                                            </div>
                                            <span className="font-mono">
                                              {formatLondonTime(leg.created_at)}
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    </td>
                                  </tr>
                                )}
                              </Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    ) : (
                      <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                        <thead className="sticky top-0 bg-slate-50 font-semibold uppercase text-slate-600">
                          <tr>
                            <th className="px-3 py-2">Staff</th>
                            <th className="px-3 py-2">From</th>
                            <th className="px-3 py-2">To</th>
                            <th className="px-3 py-2 text-right">Time</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {visibleMoves.map((mv) => (
                            <tr
                              key={mv.id}
                              className={mv.undone ? "bg-slate-50 text-slate-400 line-through" : ""}
                            >
                              <td className="px-3 py-2">
                                <span className="font-mono font-bold text-slate-900">
                                  {mv.username}
                                </span>
                                {mv.display_name && (
                                  <span className="ml-1.5 text-slate-600">{mv.display_name}</span>
                                )}
                                {mv.undone && (
                                  <span className="ml-1.5 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 no-underline">
                                    Undone
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2 font-medium">{formatFrom(mv)}</td>
                              <td className="px-3 py-2 font-medium">{formatTo(mv)}</td>
                              <td className="px-3 py-2 text-right font-mono">
                                {formatLondonTime(mv.created_at)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* 10-second Floating Undo Toast */}
      {undoSecondsLeft > 0 && undoStack.length > 0 && (
        <div className="fixed bottom-5 right-5 z-50 flex items-center gap-4 rounded-2xl border border-slate-700 bg-slate-900 px-5 py-3.5 text-sm text-white shadow-2xl">
          <span className="font-semibold">{undoStack[0].label}</span>
          <button
            type="button"
            disabled={saving}
            onClick={handleUndoLast}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
          >
            <RotateCcw className="h-4 w-4" />
            <span>Undo ({undoSecondsLeft}s)</span>
          </button>
          <button
            type="button"
            onClick={() => setUndoSecondsLeft(0)}
            className="rounded-lg p-1.5 text-base text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label="Dismiss undo"
          >
            ✕
          </button>
        </div>
      )}

      {/* Cross-Chamber Scan Modal (person is in the other chamber on tonight's shift) */}
      {crossChamberMatch &&
        (() => {
          const targetChamberName =
            initialChambers.find((c) => c.id === selectedChamberId)?.name ?? "this chamber";
          const outBreak =
            crossChamberMatch.first_break &&
            crossChamberMatch.first_break.started_at &&
            !crossChamberMatch.first_break.returned_at
              ? crossChamberMatch.first_break
              : crossChamberMatch.second_break &&
                crossChamberMatch.second_break.started_at &&
                !crossChamberMatch.second_break.returned_at
              ? crossChamberMatch.second_break
              : null;
          const nextUnstarted =
            crossChamberMatch.first_break && !crossChamberMatch.first_break.started_at
              ? crossChamberMatch.first_break
              : crossChamberMatch.second_break && !crossChamberMatch.second_break.started_at
              ? crossChamberMatch.second_break
              : null;
          const canScanOut =
            !crossChamberMatch.gone_at &&
            !outBreak &&
            (Boolean(nextUnstarted) ||
              !crossChamberMatch.first_break ||
              (!crossChamberMatch.second_break &&
                crossChamberMatch.shift_type.toLowerCase() !== "10pm" &&
                crossChamberMatch.shift_type.toLowerCase() !== "infill"));
          const preferBack =
            Boolean(outBreak) && (scanMode === "back" || scanMode === "auto");

          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="cross-chamber-dialog-title"
                className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl space-y-4"
              >
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                    <AlertTriangle className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <h2
                      id="cross-chamber-dialog-title"
                      className="text-base font-bold text-slate-900"
                    >
                      Found in {crossChamberMatch.chamber_name}
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-600">
                      <span className="font-mono font-bold text-slate-900">
                        {crossChamberMatch.username}
                      </span>
                      {crossChamberMatch.display_name
                        ? ` (${crossChamberMatch.display_name})`
                        : ""}{" "}
                      is still listed in <strong>{crossChamberMatch.chamber_name}</strong>, not{" "}
                      <strong>{targetChamberName}</strong>.
                    </p>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Shift / Station</span>
                    <span className="font-mono font-semibold uppercase text-slate-900">
                      {crossChamberMatch.shift_type} ·{" "}
                      {crossChamberMatch.new_station ?? crossChamberMatch.station ?? "—"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">1st Break</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {crossChamberMatch.first_break
                        ? `${formatLondonTime(crossChamberMatch.first_break.starts_at)}${
                            crossChamberMatch.first_break.returned_at
                              ? " (Done)"
                              : crossChamberMatch.first_break.started_at
                              ? " (Out)"
                              : ""
                          }`
                        : "Unassigned"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">2nd Break</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {crossChamberMatch.second_break
                        ? `${formatLondonTime(crossChamberMatch.second_break.starts_at)}${
                            crossChamberMatch.second_break.returned_at
                              ? " (Done)"
                              : crossChamberMatch.second_break.started_at
                              ? " (Out)"
                              : ""
                          }`
                        : "—"}
                    </span>
                  </div>
                  {crossChamberMatch.moved_to_area && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 font-semibold text-amber-900">
                      Currently marked moved to {crossChamberMatch.moved_to_area}. Moving here will
                      return them to Pick.
                    </div>
                  )}
                  {crossChamberMatch.gone_at && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 font-semibold text-red-900">
                      Already marked gone home.
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  {preferBack && outBreak && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleCrossChamberAction(crossChamberMatch, "back")}
                      className="w-full min-h-[44px] rounded-xl bg-emerald-700 px-4 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      Move to {targetChamberName} &amp; Scan Back (B{outBreak.break_no})
                    </button>
                  )}

                  {!preferBack && canScanOut && scanMode !== "back" && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleCrossChamberAction(crossChamberMatch, "started")}
                      className="w-full min-h-[44px] rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      Move to {targetChamberName} &amp; Scan Out
                      {nextUnstarted
                        ? ` (B${nextUnstarted.break_no} · ${formatLondonTime(nextUnstarted.starts_at)})`
                        : " (auto-assign slot)"}
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleCrossChamberAction(crossChamberMatch, "none")}
                    className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Move to {targetChamberName} only
                  </button>

                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setCrossChamberMatch(null);
                      requestAnimationFrame(() => scanInputRef.current?.focus());
                    }}
                    className="w-full min-h-[40px] rounded-xl text-sm font-semibold text-slate-500 hover:bg-slate-100"
                  >
                    Cancel
                  </button>
                </div>

                <p className="text-[11px] text-slate-500">
                  Keeps their existing break slot timing and records the transfer in{" "}
                  <strong>Moves</strong> for both chambers.
                </p>
              </div>
            </div>
          );
        })()}

      {/* Chamber / Area Transfer Modal */}
      {transferMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl space-y-4">
            <h2 className="text-base font-bold text-slate-900">
              Move <span className="font-mono">{transferMember.employee.username}</span>
            </h2>

            <div className="space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                To another Pick chamber (keeps break)
              </div>
              {initialChambers
                .filter((c) => c.id !== selectedChamberId)
                .map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    disabled={saving}
                    onClick={() => handleTransfer(transferMember, c.id)}
                    className="w-full min-h-[42px] rounded-lg bg-slate-900 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    Transfer to {c.name}
                  </button>
                ))}
            </div>

            <div className="space-y-2 border-t border-slate-200 pt-3">
              <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                To another area (leaves Pick headcount)
              </div>
              <div className="grid grid-cols-1 gap-1.5">
                {EXTERNAL_AREAS.map((area) => (
                  <button
                    key={area}
                    type="button"
                    disabled={saving}
                    onClick={() => handleMoveToExternalArea(transferMember, area)}
                    className="min-h-[38px] rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
                  >
                    Move to {area}
                  </button>
                ))}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleMoveToExternalArea(transferMember, customOutArea);
                }}
                className="flex gap-1.5 pt-1"
              >
                <input
                  type="text"
                  value={customOutArea}
                  onChange={(e) => setCustomOutArea(e.target.value)}
                  placeholder="Other area (e.g. Marshalling)"
                  className="flex-1 min-h-[36px] rounded-lg border border-slate-300 px-2.5 text-xs"
                />
                <button
                  type="submit"
                  disabled={saving || !customOutArea.trim()}
                  className="min-h-[36px] rounded-lg bg-amber-700 px-3 text-xs font-semibold text-white disabled:opacity-50"
                >
                  Move
                </button>
              </form>
            </div>

            <button
              type="button"
              onClick={() => {
                setTransferMember(null);
                setCustomOutArea("");
              }}
              className="w-full min-h-[40px] rounded-lg border border-slate-300 text-sm font-semibold text-slate-700"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Add Staff Coming From Another Area Modal */}
      {showIncomingAreaModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <form
            onSubmit={handleAddExternalArrival}
            className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl space-y-4"
          >
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Add staff from another area
              </h2>
              <p className="text-xs text-slate-600">
                Adds them to {initialChambers.find((c) => c.id === selectedChamberId)?.name ?? "Pick"} and logs the move.
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Username
                </label>
                <input
                  type="text"
                  required
                  value={incomingUsername}
                  onChange={(e) => setIncomingUsername(e.target.value.toUpperCase())}
                  placeholder="TEST001"
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 font-mono text-sm uppercase"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Came from area
                </label>
                <select
                  value={incomingFromArea}
                  onChange={(e) => setIncomingFromArea(e.target.value)}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  {EXTERNAL_AREAS.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                  <option value="__custom__">Other area…</option>
                </select>
                {incomingFromArea === "__custom__" && (
                  <input
                    type="text"
                    required
                    value={incomingCustomArea}
                    onChange={(e) => setIncomingCustomArea(e.target.value)}
                    placeholder="Enter area name"
                    className="mt-2 w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-sm"
                  />
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Station (optional)
                  </label>
                  <input
                    type="text"
                    value={incomingStation}
                    onChange={(e) => setIncomingStation(e.target.value.toUpperCase())}
                    placeholder="ST01"
                    className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 font-mono text-xs uppercase"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Shift type
                  </label>
                  <select
                    value={incomingShiftType}
                    onChange={(e) => setIncomingShiftType(e.target.value)}
                    className="w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold uppercase"
                  >
                    <option value="6pm">6pm</option>
                    <option value="8pm">8pm</option>
                    <option value="10pm">10pm</option>
                    <option value="infill">Infill</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowIncomingAreaModal(false)}
                className="min-h-[40px] rounded-lg border border-slate-300 px-4 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[40px] rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white disabled:opacity-50"
              >
                {saving ? "Adding…" : "Add to Pick"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
