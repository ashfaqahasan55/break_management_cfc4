"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  ClipboardPaste,
  Printer,
  RefreshCw,
  Search,
  Trash2,
  UserPlus,
  Volume2,
  VolumeX,
  XCircle,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  detectClockChangeNight,
  formatLondonTime,
  getShiftStartDate,
  londonLocalToDate,
} from "@/lib/london-time";
import { getChamberTheme } from "@/lib/chamber-theme";
import { parsePasteInput, normalizeUsername } from "@/lib/paste-parser";
import {
  findDuplicateStations,
  findPasteStationConflicts,
  findStationOwners,
} from "@/lib/station-conflicts";
import {
  allowsImmediateArrivalToggle,
  computeHeadcountSplit,
  formatShiftTypeLabel,
  getShiftTypes,
  isCustomShiftType,
  makeCustomShiftTypeKey,
} from "@/lib/shift-types";
import { playScanTone } from "@/lib/sound";
import {
  compareStrings,
  compareTimestamps,
  toggleSort,
  type SortDirection,
  type SortState,
} from "@/lib/sort-utils";
import { SortableHeader } from "./SortableHeader";
import { useSyncChamberTheme } from "./ChamberThemeProvider";
import type {
  Chamber,
  Employee,
  ScanOutcome,
  Shift,
  ShiftMemberWithEmployee,
} from "@/lib/types";

type EntryMode = "scan" | "paste" | "manual";
type RosterSortKey = "username" | "name" | "station" | "group" | "shift_type" | "finishes" | "added";

interface RecentScanEntry {
  id: string;
  username: string;
  outcome: ScanOutcome;
  message: string;
  timestamp: string;
}

function makeRequestId(prefix: string): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return `${prefix}:${crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
}

function buildStationCode(
  rawInput: string,
  isChill: boolean,
  aisle: "01" | "02"
): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  if (upper.startsWith("AZ") || upper.startsWith("CZ")) {
    return upper;
  }
  const prefix = isChill ? "CZ" : "AZ";
  const effectiveAisle = isChill ? "01" : aisle;
  const padded = /^\d+$/.test(trimmed) ? trimmed.padStart(2, "0") : upper;
  return `${prefix}${effectiveAisle}B${padded}`;
}

export function ShiftSetupClient({
  initialChambers,
  initialShiftDate,
  initialEmployees,
  currentUserId,
  initialError,
}: {
  initialChambers: Chamber[];
  initialShiftDate: string;
  initialEmployees: Employee[];
  currentUserId?: string | null;
  initialError?: string | null;
}) {
  const supabase = useMemo(() => createClient(), []);

  const [shiftDate, setShiftDate] = useState(initialShiftDate);
  const [selectedChamberId, setSelectedChamberId] = useState(initialChambers[0]?.id ?? "");
  const [shift, setShift] = useState<Shift | null>(null);
  const [members, setMembers] = useState<ShiftMemberWithEmployee[]>([]);
  const [employees, setEmployees] = useState<Employee[]>(initialEmployees);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(initialError ?? null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [copiedSql, setCopiedSql] = useState(false);

  // Entry mode & shared options (1st: Paste, 2nd: Manual, 3rd: Barcode scan)
  const [entryMode, setEntryMode] = useState<EntryMode>("paste");
  const [defaultShiftType, setDefaultShiftType] = useState("6pm");
  const [customStartTime, setCustomStartTime] = useState("19:00");
  const [markArrived, setMarkArrived] = useState(false);
  const [autoCreateEmployees, setAutoCreateEmployees] = useState(true);
  const [soundEnabled, setSoundEnabled] = useState(true);

  // Barcode scan state
  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const [scanValue, setScanValue] = useState("");
  const [scanAisle, setScanAisle] = useState<"01" | "02">("02");
  const [scanStationNum, setScanStationNum] = useState("");
  const [recentScans, setRecentScans] = useState<RecentScanEntry[]>([]);
  const [lastScanOutcome, setLastScanOutcome] = useState<RecentScanEntry | null>(null);

  // Paste state
  const [pasteText, setPasteText] = useState("");

  // Manual entry state
  const [manualUsername, setManualUsername] = useState("");
  const [manualDisplayName, setManualDisplayName] = useState("");
  const [manualStationNum, setManualStationNum] = useState("");

  // Roster filters
  const [rosterSearch, setRosterSearch] = useState("");
  const [rosterTypeFilter, setRosterTypeFilter] = useState("all");
  const [rosterDuplicatesOnly, setRosterDuplicatesOnly] = useState(false);
  const [rosterSort, setRosterSort] = useState<SortState<RosterSortKey>>({
    key: "username",
    dir: "asc",
  });
  const rosterSectionRef = useRef<HTMLElement | null>(null);
  const [showClearConfirm, setShowClearConfirm] = useState(false);

  const shiftTypes = useMemo(() => getShiftTypes(shift?.settings), [shift?.settings]);
  const clockChange = useMemo(() => detectClockChangeNight(shiftDate), [shiftDate]);
  const shiftStartDate = useMemo(() => getShiftStartDate(shiftDate), [shiftDate]);
  const selectedChamber = useMemo(
    () => initialChambers.find((c) => c.id === selectedChamberId) ?? null,
    [initialChambers, selectedChamberId]
  );
  useSyncChamberTheme(selectedChamber?.name);

  // Lock 8PM and 10PM default entry to Expected per docs/SPEC.md
  useEffect(() => {
    if (!allowsImmediateArrivalToggle(defaultShiftType)) {
      setMarkArrived(false);
    }
  }, [defaultShiftType]);

  const shiftRef = useRef<Shift | null>(null);
  const loadInFlightRef = useRef(false);
  const pendingReloadRef = useRef<{ dateISO: string; chamberId: string } | null>(null);
  const realtimeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    shiftRef.current = shift;
  }, [shift]);

  const loadShiftAndMembers = useCallback(
    async (
      dateISO: string,
      chamberId: string,
      options?: { silent?: boolean; forceShiftRpc?: boolean }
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
        if (options?.forceShiftRpc || !loadedShift || loadedShift.shift_date !== dateISO) {
          const { data: ensuredShift, error: shiftErr } = await supabase.rpc("ensure_shift", {
            p_shift_date: dateISO,
            p_request_id: makeRequestId("ensure_shift"),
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

        const [{ data: memberRows, error: membersErr }, { data: empRows, error: empErr }] =
          await Promise.all([
            supabase
              .from("shift_members")
              .select("*, employee:employees(*)")
              .eq("shift_id", loadedShift.id)
              .eq("chamber_id", chamberId)
              .order("created_at", { ascending: false }),
            supabase.from("employees").select("*").order("username"),
          ]);

        if (membersErr) {
          setErrorBanner(membersErr.message);
          return;
        }
        if (empErr) {
          setErrorBanner(empErr.message);
          return;
        }

        setMembers((memberRows ?? []) as ShiftMemberWithEmployee[]);
        setEmployees((empRows ?? []) as Employee[]);
      } catch {
        if (!silent) {
          setErrorBanner("Could not load shift data. Check your network connection.");
        }
      } finally {
        loadInFlightRef.current = false;
        if (!silent) {
          setLoading(false);
        }
        const pending = pendingReloadRef.current;
        if (pending) {
          pendingReloadRef.current = null;
          void loadShiftAndMembers(pending.dateISO, pending.chamberId, { silent: true });
        }
      }
    },
    [supabase]
  );

  useEffect(() => {
    loadShiftAndMembers(shiftDate, selectedChamberId, { silent: false });
  }, [shiftDate, selectedChamberId, loadShiftAndMembers]);

  // Keep scan input focused when in Scan mode
  useEffect(() => {
    if (entryMode === "scan") {
      scanInputRef.current?.focus();
    }
  }, [entryMode, selectedChamberId, shiftDate]);

  // Debounced realtime updates across devices
  useEffect(() => {
    if (!shift?.id || !selectedChamberId) return;

    const channel = supabase
      .channel(`shift-members-${shift.id}-${selectedChamberId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "shift_members",
          filter: `shift_id=eq.${shift.id}`,
        },
        () => {
          if (realtimeTimerRef.current) {
            clearTimeout(realtimeTimerRef.current);
          }
          realtimeTimerRef.current = setTimeout(() => {
            realtimeTimerRef.current = null;
            void loadShiftAndMembers(shiftDate, selectedChamberId, { silent: true });
          }, 300);
        }
      )
      .subscribe();

    return () => {
      if (realtimeTimerRef.current) {
        clearTimeout(realtimeTimerRef.current);
        realtimeTimerRef.current = null;
      }
      supabase.removeChannel(channel);
    };
  }, [supabase, shift?.id, selectedChamberId, shiftDate, loadShiftAndMembers]);

  const headcount = useMemo(() => computeHeadcountSplit(members), [members]);

  const existingUsernames = useMemo(
    () => new Set(employees.map((e) => normalizeUsername(e.username))),
    [employees]
  );
  const onShiftUsernames = useMemo(
    () => new Set(members.map((m) => normalizeUsername(m.employee.username))),
    [members]
  );

  const effectiveDefaultShiftType =
    defaultShiftType === "custom"
      ? makeCustomShiftTypeKey(customStartTime)
      : defaultShiftType;

  const stationConflicts = useMemo(
    () =>
      findDuplicateStations(
        members.map((m) => ({
          id: m.id,
          username: m.employee.username,
          station: m.station,
        }))
      ),
    [members]
  );

  // Clear the "Duplicates only" filter automatically once all conflicts are resolved
  useEffect(() => {
    if (rosterDuplicatesOnly && stationConflicts.conflicts.length === 0) {
      setRosterDuplicatesOnly(false);
    }
  }, [rosterDuplicatesOnly, stationConflicts.conflicts.length]);

  const pastePreview = useMemo(() => {
    if (!pasteText.trim()) return null;
    return parsePasteInput({
      text: pasteText,
      defaultShiftType: effectiveDefaultShiftType,
      existingUsernames,
      onShiftUsernames,
      autoCreateEmployees,
      settings: shift?.settings,
    });
  }, [pasteText, effectiveDefaultShiftType, existingUsernames, onShiftUsernames, autoCreateEmployees, shift?.settings]);

  const pasteStationConflicts = useMemo(() => {
    if (!pastePreview) return new Map<number, string[]>();
    return findPasteStationConflicts(
      pastePreview.rows,
      stationConflicts.membersByBaseStation
    );
  }, [pastePreview, stationConflicts.membersByBaseStation]);

  function handleRosterSort(key: RosterSortKey, defaultDir: SortDirection = "asc") {
    setRosterSort((prev) => toggleSort(prev, key, defaultDir));
  }

  const filteredMembers = useMemo(() => {
    const q = rosterSearch.trim().toLowerCase();
    const list = members.filter((m) => {
      if (rosterDuplicatesOnly && !stationConflicts.byMemberId.has(m.id)) {
        return false;
      }
      if (rosterTypeFilter !== "all" && m.shift_type.toLowerCase() !== rosterTypeFilter) {
        return false;
      }
      if (!q) return true;
      return (
        m.employee.username.toLowerCase().includes(q) ||
        (m.employee.display_name ?? "").toLowerCase().includes(q) ||
        (m.station ?? "").toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      let cmp = 0;
      switch (rosterSort.key) {
        case "username":
          cmp = compareStrings(a.employee.username, b.employee.username, rosterSort.dir);
          break;
        case "name":
          cmp = compareStrings(a.employee.display_name, b.employee.display_name, rosterSort.dir);
          break;
        case "station":
          cmp = compareStrings(a.station, b.station, rosterSort.dir);
          break;
        case "group": {
          const groupLabel = (m: ShiftMemberWithEmployee) =>
            m.shift_type.toLowerCase() === "infill" ? "Infill" : "Main";
          cmp = compareStrings(groupLabel(a), groupLabel(b), rosterSort.dir);
          break;
        }
        case "shift_type":
          cmp = compareStrings(a.shift_type, b.shift_type, rosterSort.dir);
          break;
        case "finishes":
          cmp = compareTimestamps(a.expected_end_at, b.expected_end_at, rosterSort.dir);
          break;
        case "added":
          cmp = compareTimestamps(a.created_at, b.created_at, rosterSort.dir);
          break;
      }
      return cmp !== 0 ? cmp : compareStrings(a.employee.username, b.employee.username, "asc");
    });
  }, [members, rosterSearch, rosterTypeFilter, rosterDuplicatesOnly, stationConflicts.byMemberId, rosterSort]);

  function recordScanFeedback(username: string, outcome: ScanOutcome, message: string) {
    const entry: RecentScanEntry = {
      id: makeRequestId("scan_ui"),
      username: username || "(empty)",
      outcome,
      message,
      timestamp: formatLondonTime(new Date().toISOString()),
    };
    setLastScanOutcome(entry);
    setRecentScans((prev) => [entry, ...prev].slice(0, 12));
    playScanTone(outcome, soundEnabled);
  }

  async function submitSingleMember(options: {
    username: string;
    displayName?: string | null;
    station?: string | null;
    source: "scan" | "manual";
    createEmployeeOverride?: boolean;
  }) {
    const cleaned = normalizeUsername(options.username);
    const cleanedStation = options.station?.trim() || null;
    setErrorBanner(null);
    setStatusBanner(null);

    if (!selectedChamberId) {
      const msg =
        "No chamber is available for your account yet. Follow the setup box above to link your manager permissions in Supabase.";
      setErrorBanner(msg);
      if (options.source === "scan") recordScanFeedback(cleaned, "invalid", msg);
      return;
    }

    if (!shift) {
      const msg = "Shift is not ready yet. Check any error above and click Refresh.";
      setErrorBanner(msg);
      if (options.source === "scan") recordScanFeedback(cleaned, "invalid", msg);
      return;
    }

    if (!navigator.onLine) {
      const msg = "Offline — change NOT saved. Reconnect and try again.";
      setErrorBanner(msg);
      if (options.source === "scan") recordScanFeedback(cleaned, "invalid", msg);
      return;
    }

    if (!cleaned) {
      if (options.source === "scan") {
        recordScanFeedback("", "invalid", "Empty scan ignored.");
      }
      return;
    }

    // Route AZ -> Ambient and CZ -> Chill automatically
    const targetChamber = resolveTargetChamber(cleanedStation);
    const targetChamberId = targetChamber?.id ?? selectedChamberId;

    setSaving(true);
    try {
      const { data, error: rpcError } = await supabase.rpc("add_shift_member", {
        p_shift_id: shift.id,
        p_username: cleaned,
        p_chamber_id: targetChamberId,
        p_shift_type: effectiveDefaultShiftType,
        p_arrived: true,
        p_display_name: options.displayName?.trim() || null,
        p_station: cleanedStation,
        p_create_employee: options.createEmployeeOverride ?? autoCreateEmployees,
        p_request_id: makeRequestId(options.source),
        p_reason: options.source === "scan" ? "Barcode scan" : "Manual entry",
      });

      if (rpcError) {
        setErrorBanner(rpcError.message);
        if (options.source === "scan") recordScanFeedback(cleaned, "invalid", rpcError.message);
        return;
      }

      const res = data as {
        status: string;
        message?: string;
        created_employee?: boolean;
        employee?: Employee;
        member?: ShiftMemberWithEmployee;
      };

      if (res.status === "added" && res.member && res.employee) {
        if (targetChamberId === selectedChamberId) {
          const joined: ShiftMemberWithEmployee = { ...res.member, employee: res.employee };
          setMembers((prev) => [joined, ...prev]);
        }
        if (res.created_employee) {
          setEmployees((prev) =>
            [...prev, res.employee!].sort((a, b) => a.username.localeCompare(b.username))
          );
        }
        const existingOwners =
          targetChamberId === selectedChamberId
            ? findStationOwners(stationConflicts.membersByBaseStation, cleanedStation).filter(
                (o) => o.username.toUpperCase() !== cleaned.toUpperCase()
              )
            : [];
        const duplicateStationNote =
          existingOwners.length > 0
            ? ` ⚠ Same station as ${existingOwners.map((o) => o.username).join(", ")} — edit below to resolve.`
            : "";
        const chamberNote =
          targetChamber && targetChamberId !== selectedChamberId
            ? ` in ${targetChamber.name}`
            : "";
        const msg =
          (res.created_employee
            ? `Added ${cleaned}${chamberNote} (new profile created).`
            : `Added ${cleaned}${chamberNote}.`) + duplicateStationNote;
        if (options.source === "scan") {
          recordScanFeedback(cleaned, "success", msg);
        } else {
          setStatusBanner(msg);
          setManualUsername("");
          setManualDisplayName("");
          setManualStationNum("");
        }
      } else if (res.status === "duplicate") {
        const msg = res.message ?? `${cleaned} is already on this shift.`;
        if (options.source === "scan") {
          recordScanFeedback(cleaned, "duplicate", msg);
        } else {
          setErrorBanner(msg);
        }
      } else if (res.status === "unknown") {
        const msg = res.message ?? `${cleaned} not found in staff directory.`;
        if (options.source === "scan") {
          recordScanFeedback(cleaned, "unknown", msg);
        } else {
          setErrorBanner(msg);
        }
      } else if (res.status === "invalid") {
        const msg = res.message ?? "Invalid input.";
        if (options.source === "scan") {
          recordScanFeedback(cleaned, "invalid", msg);
        } else {
          setErrorBanner(msg);
        }
      }
    } catch {
      const msg = "Save failed — server did not confirm. Please retry.";
      setErrorBanner(msg);
      if (options.source === "scan") recordScanFeedback(cleaned, "invalid", msg);
    } finally {
      setSaving(false);
      if (options.source === "scan") {
        setScanValue("");
        requestAnimationFrame(() => scanInputRef.current?.focus());
      }
    }
  }

  const isChillSelected = selectedChamber?.name.toLowerCase() === "chill";

  // Keep aisle aligned with chamber: Chill is always 01; Ambient defaults to 02 (occasionally 01)
  useEffect(() => {
    if (isChillSelected) {
      setScanAisle("01");
    } else {
      setScanAisle("02");
    }
  }, [isChillSelected]);

  const computedScanStation = useMemo(
    () => buildStationCode(scanStationNum, isChillSelected, scanAisle),
    [scanStationNum, isChillSelected, scanAisle]
  );

  const computedManualStation = useMemo(
    () => buildStationCode(manualStationNum, isChillSelected, scanAisle),
    [manualStationNum, isChillSelected, scanAisle]
  );

  const scanStationOwners = useMemo(
    () => findStationOwners(stationConflicts.membersByBaseStation, computedScanStation),
    [stationConflicts.membersByBaseStation, computedScanStation]
  );

  const manualStationOwners = useMemo(
    () => findStationOwners(stationConflicts.membersByBaseStation, computedManualStation),
    [stationConflicts.membersByBaseStation, computedManualStation]
  );

  async function handleScanSubmit(rawInput?: string) {
    // Read directly from the DOM input as well as React state so fast USB
    // barcode scanner bursts that end with Enter/Tab never submit an empty string.
    const raw = rawInput ?? scanInputRef.current?.value ?? scanValue;
    if (!raw.trim()) return;
    await submitSingleMember({
      username: raw,
      station: computedScanStation,
      source: "scan",
    });
  }

  async function handleScanKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      await handleScanSubmit(e.currentTarget.value);
    }
  }

  async function handleScanFormSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    await handleScanSubmit();
  }

  function resolveTargetChamber(station: string | null | undefined): Chamber | null {
    const upper = station?.trim().toUpperCase() ?? "";
    if (upper.startsWith("AZ")) {
      return initialChambers.find((c) => c.name.toLowerCase() === "ambient") ?? null;
    }
    if (upper.startsWith("CZ")) {
      return initialChambers.find((c) => c.name.toLowerCase() === "chill") ?? null;
    }
    return null;
  }

  async function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    await submitSingleMember({
      username: manualUsername,
      displayName: manualDisplayName,
      station: computedManualStation,
      source: "manual",
    });
  }

  async function handleBulkPasteCommit() {
    if (!shift || !selectedChamberId || !pastePreview) return;
    const readyRows = pastePreview.rows.filter(
      (r) => r.status === "ready_existing" || r.status === "ready_new"
    );
    if (readyRows.length === 0) return;

    setErrorBanner(null);
    setStatusBanner(null);

    if (!navigator.onLine) {
      setErrorBanner("Offline — paste import NOT saved. Reconnect and try again.");
      return;
    }

    // Track non-standard finish times so we can save expected_end_at after bulk insert.
    // Standard full-shift finish (06:00, or 04:30 for Infill) stays blank ("Full shift").
    const finishByUsername = new Map<string, string>();
    for (const row of readyRows) {
      if (row.finishTime) {
        const isStandardFull =
          row.finishTime === "06:00" ||
          (row.shiftType.toLowerCase() === "infill" && row.finishTime === "04:30");
        if (!isStandardFull) {
          finishByUsername.set(row.username, row.finishTime);
        }
      }
    }

    // Group rows by target chamber: AZ -> Ambient, CZ -> Chill, else selected chamber
    const batches = new Map<string, { chamberName: string; items: { username: string; display_name: string | null; station: string | null; shift_type: string; arrived: boolean }[] }>();
    for (const row of readyRows) {
      const routed = resolveTargetChamber(row.station);
      const targetId = routed?.id ?? selectedChamberId;
      const targetName = routed?.name ?? selectedChamber?.name ?? "selected chamber";
      const group = batches.get(targetId) ?? { chamberName: targetName, items: [] };
      group.items.push({
        username: row.username,
        display_name: row.displayName,
        station: row.station,
        shift_type: row.shiftType,
        arrived: true,
      });
      batches.set(targetId, group);
    }

    setSaving(true);
    try {
      let totalAdded = 0;
      let totalDuplicates = 0;
      let totalUnknown = 0;
      let totalInvalid = 0;
      let totalFinishSet = 0;
      const summaryParts: string[] = [];

      for (const [chamberId, batch] of batches.entries()) {
        const { data, error: rpcError } = await supabase.rpc("bulk_add_shift_members", {
          p_shift_id: shift.id,
          p_chamber_id: chamberId,
          p_items: batch.items,
          p_create_employees: autoCreateEmployees,
          p_request_id: makeRequestId(`bulk_paste_${chamberId}`),
        });

        if (rpcError) {
          setErrorBanner(rpcError.message);
          return;
        }

        const summary = data as {
          added: number;
          duplicates: number;
          unknown: number;
          invalid: number;
          results?: {
            status: string;
            employee?: { username?: string };
            member?: { id: string; version: number };
          }[];
        };
        totalAdded += summary.added;
        totalDuplicates += summary.duplicates;
        totalUnknown += summary.unknown;
        totalInvalid += summary.invalid;
        summaryParts.push(`${summary.added} to ${batch.chamberName}`);

        // Apply any early/non-standard finish times parsed from the Google Sheet
        if (finishByUsername.size > 0 && Array.isArray(summary.results)) {
          for (const res of summary.results) {
            if (res.status !== "added" || !res.member) continue;
            const uname = res.employee?.username ? normalizeUsername(res.employee.username) : null;
            if (!uname) continue;
            const hhmm = finishByUsername.get(uname);
            if (!hhmm) continue;
            const hour = Number(hhmm.split(":")[0]);
            const targetDate = hour >= 12 ? shiftStartDate : shiftDate;
            const endIso = londonLocalToDate(targetDate, hhmm).toISOString();
            const { error: finishErr } = await supabase.rpc("live_action", {
              p_shift_member_id: res.member.id,
              p_expected_version: res.member.version,
              p_action: "set_overtime",
              p_new_end_at: endIso,
              p_reason: `Imported finish time ${hhmm} from Google Sheet`,
              p_request_id: makeRequestId(`bulk_finish_${uname}`),
            });
            if (!finishErr) {
              totalFinishSet += 1;
            }
          }
        }
      }

      const finishNote = totalFinishSet > 0 ? `, ${totalFinishSet} finish time(s) set` : "";
      setStatusBanner(
        `Imported ${totalAdded} staff (${summaryParts.join(", ")}${finishNote}; ${totalDuplicates} duplicates skipped, ${totalUnknown} unknown, ${totalInvalid} invalid).`
      );
      setPasteText("");
      await loadShiftAndMembers(shiftDate, selectedChamberId);
    } catch {
      setErrorBanner("Bulk import failed — server did not confirm. Please retry.");
    } finally {
      setSaving(false);
    }
  }

  async function handleChangeShiftType(member: ShiftMemberWithEmployee, nextShiftType: string) {
    if (nextShiftType === member.shift_type) return;
    setErrorBanner(null);
    setStatusBanner(null);

    if (!navigator.onLine) {
      setErrorBanner("Offline — shift type change NOT saved.");
      return;
    }

    const { data, error: rpcError } = await supabase.rpc("update_shift_member", {
      p_shift_member_id: member.id,
      p_expected_version: member.version,
      p_shift_type: nextShiftType,
      p_reason: "Manager changed shift type in Shift Setup",
      p_request_id: makeRequestId("shift_type"),
    });

    if (rpcError) {
      setErrorBanner(rpcError.message);
      return;
    }

    const res = data as { status: string; message?: string; member?: ShiftMemberWithEmployee };
    if (res.status === "conflict") {
      setErrorBanner(res.message ?? "Updated on another device. Refreshing…");
      await loadShiftAndMembers(shiftDate, selectedChamberId);
      return;
    }

    if (res.status === "updated" && res.member) {
      setMembers((prev) =>
        prev.map((m) => (m.id === member.id ? { ...res.member!, employee: m.employee } : m))
      );
      setStatusBanner(`Updated ${member.employee.username} to ${nextShiftType.toUpperCase()}.`);
    }
  }

  async function handleToggleArrived(member: ShiftMemberWithEmployee) {
    setErrorBanner(null);
    setStatusBanner(null);

    if (!navigator.onLine) {
      setErrorBanner("Offline — arrival status NOT saved.");
      return;
    }

    const markingArrived = !member.arrived_at;
    const { data, error: rpcError } = await supabase.rpc("update_shift_member", {
      p_shift_member_id: member.id,
      p_expected_version: member.version,
      p_arrived_at: markingArrived ? new Date().toISOString() : null,
      p_clear_arrived: !markingArrived,
      p_reason: markingArrived ? "Marked arrived in Shift Setup" : "Reset to Expected",
      p_request_id: makeRequestId("toggle_arrived"),
    });

    if (rpcError) {
      setErrorBanner(rpcError.message);
      return;
    }

    const res = data as { status: string; message?: string; member?: ShiftMemberWithEmployee };
    if (res.status === "conflict") {
      setErrorBanner(res.message ?? "Updated on another device. Refreshing…");
      await loadShiftAndMembers(shiftDate, selectedChamberId);
      return;
    }

    if (res.status === "updated" && res.member) {
      setMembers((prev) =>
        prev.map((m) => (m.id === member.id ? { ...res.member!, employee: m.employee } : m))
      );
    }
  }

  async function handleChangeFinishTime(member: ShiftMemberWithEmployee, hhmm: string) {
    setErrorBanner(null);
    setStatusBanner(null);

    if (!navigator.onLine) {
      setErrorBanner("Offline — finish time NOT saved.");
      return;
    }

    // Evening times (e.g. 22:00, 23:00) belong to DD - 1; overnight times (e.g. 02:00) belong to DD
    let newEndIso: string | null = null;
    if (hhmm) {
      const hour = Number(hhmm.split(":")[0]);
      const targetDate = hour >= 12 ? shiftStartDate : shiftDate;
      newEndIso = londonLocalToDate(targetDate, hhmm).toISOString();
    }

    const { data, error: rpcError } = await supabase.rpc("live_action", {
      p_shift_member_id: member.id,
      p_expected_version: member.version,
      p_action: "set_overtime",
      p_new_end_at: newEndIso,
      p_reason: hhmm ? `Early finish set to ${hhmm} (usually no break)` : "Cleared early finish",
      p_request_id: makeRequestId("finish_time"),
    });

    if (rpcError) {
      setErrorBanner(rpcError.message);
      return;
    }

    const res = data as { status: string; message?: string };
    if (res.status === "conflict") {
      setErrorBanner(res.message ?? "Updated on another device. Refreshing…");
    } else {
      setStatusBanner(
        hhmm
          ? `${member.employee.username} set to finish at ${hhmm} (Live will prompt to remove).`
          : `${member.employee.username} set back to full shift.`
      );
    }
    await loadShiftAndMembers(shiftDate, selectedChamberId);
  }

  async function handleUpdateStation(member: ShiftMemberWithEmployee, stationValue: string) {
    const cleaned = stationValue.trim();
    if ((member.station ?? "") === cleaned) return;
    setErrorBanner(null);

    if (!navigator.onLine) {
      setErrorBanner("Offline — station change NOT saved.");
      return;
    }

    const { data, error: rpcError } = await supabase.rpc("update_shift_member", {
      p_shift_member_id: member.id,
      p_expected_version: member.version,
      p_station: cleaned || null,
      p_clear_station: cleaned === "",
      p_reason: "Updated station in Shift Setup",
      p_request_id: makeRequestId("setup_station"),
    });

    if (rpcError) {
      setErrorBanner(rpcError.message);
      return;
    }

    const res = data as { status: string; message?: string; member?: ShiftMemberWithEmployee };
    if (res.status === "conflict") {
      setErrorBanner(res.message ?? "Updated on another device. Refreshing…");
      await loadShiftAndMembers(shiftDate, selectedChamberId);
      return;
    }

    if (res.status === "updated" && res.member) {
      setMembers((prev) =>
        prev.map((m) => (m.id === member.id ? { ...res.member!, employee: m.employee } : m))
      );
    }
  }

  async function handleMoveMemberChamber(member: ShiftMemberWithEmployee, targetChamberId: string) {
    setErrorBanner(null);
    setStatusBanner(null);

    if (!navigator.onLine) {
      setErrorBanner("Offline — chamber move NOT saved.");
      return;
    }

    const targetName = initialChambers.find((c) => c.id === targetChamberId)?.name ?? "other chamber";
    setSaving(true);
    try {
      const { data, error: rpcError } = await supabase.rpc("move_chamber", {
        p_shift_member_id: member.id,
        p_expected_version: member.version,
        p_target_chamber_id: targetChamberId,
        p_reason: "Moved chamber in Shift Setup",
        p_request_id: makeRequestId("setup_move_chamber"),
      });

      if (rpcError) {
        setErrorBanner(rpcError.message);
        return;
      }

      const res = data as { status: string; message?: string };
      if (res.status === "moved") {
        setMembers((prev) => prev.filter((m) => m.id !== member.id));
        setStatusBanner(`Moved ${member.employee.username} to ${targetName} (break kept, chamber alerted).`);
      } else {
        setErrorBanner(res.message ?? "Could not move chamber.");
        await loadShiftAndMembers(shiftDate, selectedChamberId);
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleClearChamber() {
    if (!shift || !selectedChamberId) return;
    setErrorBanner(null);
    setStatusBanner(null);

    if (!navigator.onLine) {
      setErrorBanner("Offline — roster NOT cleared.");
      return;
    }

    setSaving(true);
    try {
      const { data, error: rpcError } = await supabase.rpc("clear_chamber_roster", {
        p_shift_id: shift.id,
        p_chamber_id: selectedChamberId,
        p_request_id: makeRequestId("clear_chamber"),
      });

      if (rpcError) {
        setErrorBanner(rpcError.message);
        return;
      }

      const res = data as { status: string; message?: string; removed?: number };
      if (res.status === "blocked") {
        setErrorBanner(res.message ?? "Cannot clear chamber once breaks have started.");
      } else {
        setMembers([]);
        setStatusBanner(`Cleared ${res.removed ?? 0} staff from ${selectedChamber?.name ?? "chamber"}.`);
      }
      setShowClearConfirm(false);
    } finally {
      setSaving(false);
    }
  }

  async function handleRemoveMember(member: ShiftMemberWithEmployee) {
    setErrorBanner(null);
    setStatusBanner(null);

    if (!navigator.onLine) {
      setErrorBanner("Offline — removal NOT saved.");
      return;
    }

    const { data, error: rpcError } = await supabase.rpc("remove_shift_member", {
      p_shift_member_id: member.id,
      p_expected_version: member.version,
      p_reason: "Removed from Shift Setup",
      p_request_id: makeRequestId("remove_member"),
    });

    if (rpcError) {
      setErrorBanner(rpcError.message);
      return;
    }

    const res = data as { status: string; message?: string };
    if (res.status === "conflict") {
      setErrorBanner(res.message ?? "Updated on another device. Refreshing…");
      await loadShiftAndMembers(shiftDate, selectedChamberId);
      return;
    }

    if (res.status === "removed") {
      setMembers((prev) => prev.filter((m) => m.id !== member.id));
      setStatusBanner(`Removed ${member.employee.username} from shift.`);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header & controls */}
      <div className="print:hidden flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold text-slate-900">Shift Setup</h1>
            {shift && (
              <span
                className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  shift.state === "live"
                    ? "bg-emerald-100 text-emerald-800"
                    : shift.state === "closed"
                    ? "bg-slate-200 text-slate-700"
                    : "bg-sky-100 text-sky-800"
                }`}
              >
                {shift.state === "live"
                  ? "Active"
                  : shift.state === "closed"
                  ? "Finished"
                  : "Upcoming"}
              </span>
            )}
          </div>
          <p className="text-sm text-slate-600">
            {selectedChamber ? `${selectedChamber.name} chamber` : "Select a chamber"} ·{" "}
            <span className="font-mono font-semibold text-slate-900">DD {shiftDate}</span>{" "}
            (18:00 <span className="font-mono">{shiftStartDate}</span> → 08:00{" "}
            <span className="font-mono">{shiftDate}</span>, Europe/London)
          </p>
        </div>

        <div className="no-print flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
            <span>DD (Delivery Date)</span>
            <input
              type="date"
              value={shiftDate}
              onChange={(e) => setShiftDate(e.target.value)}
              className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900"
            />
          </label>

          <button
            type="button"
            onClick={() => loadShiftAndMembers(shiftDate, selectedChamberId)}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Printer className="h-4 w-4" />
            <span>Print roster</span>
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
            <div className="font-bold">Clock-change night detected</div>
            <p className="mt-0.5 text-amber-900">{clockChange.message}</p>
          </div>
        </div>
      )}

      {/* Chamber selector + headcount cards (Main, Infill, Total kept separate) */}
      <div className="print:hidden grid gap-4 lg:grid-cols-12">
        <div className="no-print flex gap-2 lg:col-span-4">
          {initialChambers.map((chamber) => {
            const cTheme = getChamberTheme(chamber.name);
            const active = chamber.id === selectedChamberId;
            return (
              <button
                key={chamber.id}
                type="button"
                onClick={() => setSelectedChamberId(chamber.id)}
                className={`flex-1 min-h-[68px] rounded-xl border px-4 py-3 text-left transition ${
                  active ? cTheme.activeButton : cTheme.inactiveButton
                }`}
              >
                <div className="text-[11px] font-semibold uppercase tracking-wide opacity-80">
                  {cTheme.isChill ? "CZ · Cold" : cTheme.isAmbient ? "AZ · Ambient" : "Chamber"}
                </div>
                <div className="text-lg font-bold">{chamber.name}</div>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-3 gap-3 lg:col-span-8">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Main staff
            </div>
            <div className="mt-1 text-2xl font-bold text-slate-900">{headcount.main}</div>
            <div className="mt-0.5 text-xs text-slate-600">On station</div>
          </div>

          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 shadow-sm">
            <div className="text-xs font-semibold uppercase tracking-wide text-indigo-700">
              Infill staff
            </div>
            <div className="mt-1 text-2xl font-bold text-indigo-950">{headcount.infill}</div>
            <div className="mt-0.5 text-xs text-indigo-800">On station</div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Total on shift
            </div>
            <div className="mt-1 text-2xl font-bold text-slate-900">{headcount.total}</div>
            <div className="mt-0.5 text-xs text-slate-600">
              6PM: {headcount.byShiftType["6pm"] ?? 0} · 8PM: {headcount.byShiftType["8pm"] ?? 0} ·
              10PM: {headcount.byShiftType["10pm"] ?? 0}
            </div>
          </div>
        </div>
      </div>

      {/* Missing chambers / manager permissions helper */}
      {initialChambers.length === 0 && (
        <div
          role="alert"
          className="no-print space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div>
              <div className="font-bold">Manager permissions not linked yet</div>
              <p className="mt-1 text-amber-900">
                Your account is signed in, but no chambers (<code>Chill</code> /{" "}
                <code>Ambient</code>) are visible to it yet. Run the SQL migrations and{" "}
                <code>supabase/seed.sql</code> in Supabase, then run this snippet in the Supabase
                SQL Editor and refresh:
              </p>
            </div>
          </div>
          <pre className="overflow-x-auto rounded-lg bg-slate-900 p-3 font-mono text-xs text-slate-100">
{`with m as (
  insert into public.managers (auth_user_id, display_name, active)
  values ('${currentUserId ?? "YOUR_AUTH_USER_UUID"}', 'Area Manager', true)
  on conflict (auth_user_id) do update set active = true
  returning id
)
insert into public.manager_permissions (manager_id, permission, chamber_id)
select m.id, p.permission, c.id
from m
cross join public.chambers c
cross join unnest(array['view_shift','manage_shift','manage_requirements','manage_settings','view_reports']) as p(permission)
on conflict do nothing;`}
          </pre>
          <button
            type="button"
            onClick={() => {
              const sql = `with m as (\n  insert into public.managers (auth_user_id, display_name, active)\n  values ('${currentUserId ?? "YOUR_AUTH_USER_UUID"}', 'Area Manager', true)\n  on conflict (auth_user_id) do update set active = true\n  returning id\n)\ninsert into public.manager_permissions (manager_id, permission, chamber_id)\nselect m.id, p.permission, c.id\nfrom m\ncross join public.chambers c\ncross join unnest(array['view_shift','manage_shift','manage_requirements','manage_settings','view_reports']) as p(permission)\non conflict do nothing;`;
              navigator.clipboard?.writeText(sql).then(() => {
                setCopiedSql(true);
                setTimeout(() => setCopiedSql(false), 2000);
              });
            }}
            className="min-h-[38px] rounded-lg bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800"
          >
            {copiedSql ? "Copied SQL!" : "Copy SQL snippet"}
          </button>
        </div>
      )}

      {/* Feedback banners */}
      {errorBanner && (
        <div
          role="alert"
          className="no-print flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-900"
        >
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

      {/* Persistent duplicate station warning (stays until manager assigns different stations) */}
      {stationConflicts.conflicts.length > 0 && (
        <div
          role="alert"
          className="no-print rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950 shadow-sm"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
              <div>
                <div className="font-bold">
                  Duplicate station{stationConflicts.conflicts.length > 1 ? "s" : ""} assigned (
                  {stationConflicts.conflicts.length})
                </div>
                <p className="text-xs text-amber-900">
                  More than one person is on the same station. You can leave it for now, and this
                  flag will stay until both are given different stations.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setRosterSearch("");
                setRosterTypeFilter("all");
                setRosterDuplicatesOnly((v) => !v);
                rosterSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
              className="min-h-[34px] shrink-0 rounded-lg border border-amber-500 bg-white px-3 text-xs font-semibold text-amber-950 hover:bg-amber-100"
            >
              {rosterDuplicatesOnly ? "Show all roster" : "Filter duplicates"}
            </button>
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {stationConflicts.conflicts.map((conflict) => (
              <button
                key={conflict.baseStation}
                type="button"
                onClick={() => {
                  setRosterDuplicatesOnly(false);
                  setRosterTypeFilter("all");
                  setRosterSearch(conflict.baseStation);
                  rosterSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-semibold text-amber-950 hover:bg-amber-100"
                title={`Click to filter roster to ${conflict.baseStation}`}
              >
                <span className="font-mono font-bold text-amber-900">{conflict.baseStation}</span>
                <span className="text-amber-700">
                  ({conflict.members.map((m) => m.username).join(", ")})
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Entry Panel (Scan / Paste / Manual) */}
      <section className="no-print rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="flex flex-wrap gap-2">
            {(
              [
                { id: "paste", label: "Paste list", icon: ClipboardPaste },
                { id: "manual", label: "Manual entry", icon: UserPlus },
                { id: "scan", label: "Barcode scan", icon: Barcode },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = entryMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setEntryMode(tab.id)}
                  className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 text-sm font-semibold transition ${
                    active
                      ? "bg-slate-900 text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
              <span>Shift type</span>
              <select
                value={defaultShiftType}
                onChange={(e) => setDefaultShiftType(e.target.value)}
                className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900"
              >
                {shiftTypes.map((st) => (
                  <option key={st.key} value={st.key}>
                    {st.label} ({st.start_time})
                  </option>
                ))}
                <option value="custom">Custom time…</option>
              </select>
            </label>

            {defaultShiftType === "custom" && (
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                <span>Start</span>
                <input
                  type="time"
                  value={customStartTime}
                  onChange={(e) => setCustomStartTime(e.target.value)}
                  className="min-h-[40px] rounded-lg border border-slate-900 bg-white px-2.5 font-mono text-sm font-bold text-slate-900"
                />
              </label>
            )}

            <label className="flex min-h-[40px] cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800">
              <input
                type="checkbox"
                checked={autoCreateEmployees}
                onChange={(e) => setAutoCreateEmployees(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              <span>Auto-create new staff</span>
            </label>
          </div>
        </div>

        {/* SCAN MODE */}
        {entryMode === "scan" && (
          <div className="mt-5 grid gap-5 lg:grid-cols-12">
            <div className="space-y-3 lg:col-span-7">
              <div className="flex items-center justify-between">
                <label htmlFor="barcode-scan" className="text-sm font-semibold text-slate-800">
                  Ready to scan (accepts Enter or Tab)
                </label>
                <button
                  type="button"
                  onClick={() => setSoundEnabled((v) => !v)}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  {soundEnabled ? (
                    <>
                      <Volume2 className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Sound on</span>
                    </>
                  ) : (
                    <>
                      <VolumeX className="h-3.5 w-3.5 text-slate-400" />
                      <span>Sound muted</span>
                    </>
                  )}
                </button>
              </div>

              <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div>
                  <span className="mb-1 block text-[11px] font-semibold text-slate-600">
                    Aisle ({isChillSelected ? "Chill" : "Ambient"})
                  </span>
                  {isChillSelected ? (
                    <div className="flex min-h-[42px] items-center rounded-lg border border-slate-200 bg-slate-100 px-3 font-mono text-sm font-bold text-slate-700">
                      01 (CZ)
                    </div>
                  ) : (
                    <select
                      value={scanAisle}
                      onChange={(e) => setScanAisle(e.target.value as "01" | "02")}
                      className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm font-bold text-slate-900"
                    >
                      <option value="02">02 (AZ — usually)</option>
                      <option value="01">01 (AZ)</option>
                    </select>
                  )}
                </div>

                <label className="w-36">
                  <span className="mb-1 block text-[11px] font-semibold text-slate-600">
                    Station #
                  </span>
                  <input
                    type="text"
                    value={scanStationNum}
                    onChange={(e) => setScanStationNum(e.target.value)}
                    placeholder="e.g. 04"
                    className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm font-bold uppercase focus:border-slate-900 focus:outline-none"
                  />
                </label>

                <div className="flex min-h-[42px] flex-wrap items-center gap-2">
                  <span
                    className={`rounded-lg px-2.5 py-1.5 font-mono text-xs font-bold ${
                      scanStationOwners.length > 0
                        ? "bg-amber-100 text-amber-950 ring-1 ring-amber-400"
                        : "bg-indigo-100 text-indigo-900"
                    }`}
                  >
                    {computedScanStation ?? "No station set"}
                  </span>
                  {scanStationOwners.length > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-950">
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                      Already assigned to {scanStationOwners.map((o) => o.username).join(", ")}
                    </span>
                  )}
                </div>
              </div>

              <form onSubmit={handleScanFormSubmit} className="flex gap-2">
                <input
                  ref={scanInputRef}
                  id="barcode-scan"
                  type="text"
                  autoComplete="off"
                  autoFocus
                  disabled={saving}
                  value={scanValue}
                  onChange={(e) => setScanValue(e.target.value)}
                  onKeyDown={handleScanKeyDown}
                  placeholder="Scan badge barcode or type username and press Enter…"
                  className="flex-1 min-h-[58px] rounded-xl border-2 border-slate-900 bg-slate-50 px-4 font-mono text-lg font-bold uppercase tracking-wide text-slate-900 placeholder:font-sans placeholder:text-sm placeholder:font-normal placeholder:normal-case placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-4 focus:ring-slate-900/10"
                />
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[58px] shrink-0 rounded-xl bg-slate-900 px-5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {saving ? "Adding…" : "Add"}
                </button>
              </form>
              <p className="text-xs text-slate-500">
                No pre-loaded employee list required — when{" "}
                <span className="font-semibold text-slate-700">Auto-create new staff</span> is on,
                any new username typed or scanned is added automatically.
              </p>

              {lastScanOutcome && (
                <div
                  className={`flex items-center justify-between rounded-xl border px-4 py-3 text-sm font-semibold ${
                    lastScanOutcome.outcome === "success"
                      ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                      : lastScanOutcome.outcome === "duplicate"
                      ? "border-amber-300 bg-amber-50 text-amber-900"
                      : "border-red-300 bg-red-50 text-red-900"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-mono">{lastScanOutcome.username}</span>
                    <span>— {lastScanOutcome.message}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {lastScanOutcome.outcome === "unknown" && !autoCreateEmployees && (
                      <button
                        type="button"
                        onClick={() =>
                          submitSingleMember({
                            username: lastScanOutcome.username,
                            source: "scan",
                            createEmployeeOverride: true,
                          })
                        }
                        className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                      >
                        Create &amp; add
                      </button>
                    )}
                    <span className="text-xs opacity-75">{lastScanOutcome.timestamp}</span>
                  </div>
                </div>
              )}
            </div>

            <div className="lg:col-span-5">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                Recent scans
              </div>
              <div className="max-h-[160px] space-y-1.5 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                {recentScans.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-400">
                    Scans will appear here with sound feedback: chime (added), double-beep
                    (duplicate), low tone (unknown/error).
                  </p>
                ) : (
                  recentScans.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-1.5 text-xs shadow-xs"
                    >
                      <span className="font-mono font-bold text-slate-900">{entry.username}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 font-semibold ${
                          entry.outcome === "success"
                            ? "bg-emerald-100 text-emerald-800"
                            : entry.outcome === "duplicate"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-red-100 text-red-800"
                        }`}
                      >
                        {entry.outcome}
                      </span>
                      <span className="text-slate-400">{entry.timestamp}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* PASTE MODE */}
        {entryMode === "paste" && (
          <div className="mt-5 space-y-4">
            <div>
              <label htmlFor="paste-input" className="mb-1.5 block text-sm font-semibold text-slate-800">
                Paste from Google Sheet (full rows with start &amp; finish times, or usernames one per line)
              </label>
              <textarea
                id="paste-input"
                rows={5}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={"d.iyeoluwa\t\tAZ02B05 (Left)\tOK\t5 - 23:40 & 03:40\t18:00\t6:00\nKAURSUK\t\tAZ02B13 (Left)\tOK\t3 - 22:20 & 02:20\t19:00\t6:00\ni.ayoola\t\tAZ02B21 (Left)\tOK\t1 - 21:00 & 01:00\tNot Rostered\tNot Rostered"}
                className="w-full rounded-xl border border-slate-300 bg-slate-50 p-3 font-mono text-sm text-slate-900 focus:border-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-900/15"
              />
              <p className="mt-1 text-xs text-slate-500">
                Tip: rows marked <span className="font-semibold text-slate-700">Not Rostered</span> (or blank start) use the selected Shift type above ({formatShiftTypeLabel(effectiveDefaultShiftType, shift?.settings)}).
              </p>
            </div>

            {pastePreview && (
              <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap gap-2 text-xs font-semibold">
                    <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-emerald-800">
                      OK: {pastePreview.counts.ready} ({pastePreview.counts.readyNew} new)
                    </span>
                    <span className="rounded-full bg-amber-100 px-2.5 py-1 text-amber-800">
                      Duplicates: {pastePreview.counts.duplicateOnShift + pastePreview.counts.duplicateInPaste}
                    </span>
                    {pastePreview.counts.unknownBlocked > 0 && (
                      <span className="rounded-full bg-orange-100 px-2.5 py-1 text-orange-800">
                        Unknown: {pastePreview.counts.unknownBlocked}
                      </span>
                    )}
                    {pasteStationConflicts.size > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-amber-900 ring-1 ring-amber-400">
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                        Shared station: {pasteStationConflicts.size}
                      </span>
                    )}
                    {pastePreview.counts.invalid > 0 && (
                      <span className="rounded-full bg-red-100 px-2.5 py-1 text-red-800">
                        Invalid: {pastePreview.counts.invalid}
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={saving || pastePreview.counts.ready === 0}
                    onClick={handleBulkPasteCommit}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <ClipboardPaste className="h-4 w-4" />
                    <span>
                      {saving
                        ? "Importing…"
                        : `Add ${pastePreview.counts.ready} staff to shift`}
                    </span>
                  </button>
                </div>

                <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white">
                  <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                    <thead className="bg-slate-50 font-semibold text-slate-600">
                      <tr>
                        <th className="px-3 py-2">Username</th>
                        <th className="px-3 py-2">Station</th>
                        <th className="px-3 py-2">Start / Shift</th>
                        <th className="px-3 py-2">Finish</th>
                        <th className="px-3 py-2">Display name</th>
                        <th className="px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {pastePreview.rows.map((row) => {
                        const upperStation = row.station?.trim().toUpperCase() ?? "";
                        const stationChamber = upperStation.startsWith("AZ")
                          ? "Ambient"
                          : upperStation.startsWith("CZ")
                          ? "Chill"
                          : null;
                        const chamberMismatch =
                          Boolean(
                            stationChamber &&
                              selectedChamber &&
                              stationChamber.toLowerCase() !== selectedChamber.name.toLowerCase()
                          );
                        const isStandardFullFinish =
                          row.finishTime === "06:00" ||
                          (row.shiftType.toLowerCase() === "infill" && row.finishTime === "04:30");
                        const stationConflictUsers = pasteStationConflicts.get(row.lineNumber);
                        return (
                        <tr
                          key={`${row.lineNumber}-${row.username}`}
                          className={stationConflictUsers ? "bg-amber-50/80" : undefined}
                        >
                          <td className="px-3 py-1.5 font-mono font-semibold">{row.username}</td>
                          <td className="px-3 py-1.5">
                            <span
                              className={`font-mono font-semibold ${
                                stationConflictUsers ? "text-amber-900" : "text-indigo-700"
                              }`}
                            >
                              {row.station ?? "—"}
                            </span>
                            {chamberMismatch && (
                              <span className="ml-1.5 inline-flex rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                                → {stationChamber}
                              </span>
                            )}
                            {stationConflictUsers && (
                              <div className="mt-0.5 flex items-center gap-1 text-[10px] font-semibold text-amber-900">
                                <AlertTriangle className="h-3 w-3 shrink-0 text-amber-600" />
                                <span>Same as {stationConflictUsers.join(", ")}</span>
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-1.5">
                            <span className="font-mono uppercase font-semibold text-slate-900">
                              {formatShiftTypeLabel(row.shiftType, shift?.settings)}
                            </span>
                            {row.isNotRostered && (
                              <span className="ml-1.5 inline-flex rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800">
                                default
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-1.5 font-mono">
                            {row.finishTime ? (
                              <span
                                className={
                                  isStandardFullFinish
                                    ? "text-slate-600"
                                    : "rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-900"
                                }
                              >
                                {row.finishTime}
                              </span>
                            ) : row.isNotRostered ? (
                              <span className="font-sans text-slate-400">Not Rostered</span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-3 py-1.5 text-slate-600">{row.displayName ?? "—"}</td>
                          <td className="px-3 py-1.5">
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 font-semibold ${
                                row.status === "ready_existing" || row.status === "ready_new"
                                  ? "bg-emerald-100 text-emerald-800"
                                  : row.status === "duplicate_on_shift" ||
                                    row.status === "duplicate_in_paste"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-red-100 text-red-800"
                              }`}
                            >
                              {row.status === "ready_new"
                                ? "OK (new)"
                                : row.status === "ready_existing"
                                ? "OK"
                                : row.status === "duplicate_on_shift"
                                ? "Already on shift"
                                : row.status === "duplicate_in_paste"
                                ? "Duplicate line"
                                : row.status === "unknown_blocked"
                                ? "Not in directory"
                                : "Invalid"}
                            </span>
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* MANUAL MODE */}
        {entryMode === "manual" && (
          <form onSubmit={handleManualSubmit} className="mt-5 space-y-3">
            <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div>
                <span className="mb-1 block text-[11px] font-semibold text-slate-600">
                  Aisle ({isChillSelected ? "Chill" : "Ambient"})
                </span>
                {isChillSelected ? (
                  <div className="flex min-h-[42px] items-center rounded-lg border border-slate-200 bg-slate-100 px-3 font-mono text-sm font-bold text-slate-700">
                    01 (CZ)
                  </div>
                ) : (
                  <select
                    value={scanAisle}
                    onChange={(e) => setScanAisle(e.target.value as "01" | "02")}
                    className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm font-bold text-slate-900"
                  >
                    <option value="02">02 (AZ — usually)</option>
                    <option value="01">01 (AZ)</option>
                  </select>
                )}
              </div>

              <label className="w-36">
                <span className="mb-1 block text-[11px] font-semibold text-slate-600">
                  Station #
                </span>
                <input
                  type="text"
                  value={manualStationNum}
                  onChange={(e) => setManualStationNum(e.target.value)}
                  placeholder="e.g. 04"
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm font-bold uppercase focus:border-slate-900 focus:outline-none"
                />
              </label>

              <div className="flex min-h-[42px] flex-wrap items-center gap-2">
                <span
                  className={`rounded-lg px-2.5 py-1.5 font-mono text-xs font-bold ${
                    manualStationOwners.length > 0
                      ? "bg-amber-100 text-amber-950 ring-1 ring-amber-400"
                      : "bg-indigo-100 text-indigo-900"
                  }`}
                >
                  {computedManualStation ?? "No station set"}
                </span>
                {manualStationOwners.length > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-lg bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-950">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                    Already assigned to {manualStationOwners.map((o) => o.username).join(", ")}
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[180px] flex-1">
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Username
                </label>
                <input
                  type="text"
                  required
                  value={manualUsername}
                  onChange={(e) => setManualUsername(e.target.value.toUpperCase())}
                  placeholder="TEST001"
                  className="w-full min-h-[46px] rounded-lg border border-slate-300 px-3 font-mono text-sm uppercase focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                />
              </div>

              <div className="min-w-[180px] flex-1">
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Display name (optional)
                </label>
                <input
                  type="text"
                  value={manualDisplayName}
                  onChange={(e) => setManualDisplayName(e.target.value)}
                  placeholder="Fictional Picker"
                  className="w-full min-h-[46px] rounded-lg border border-slate-300 px-3 text-sm focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                />
              </div>

              <button
                type="submit"
                disabled={saving}
                className="inline-flex min-h-[46px] items-center gap-2 rounded-lg bg-slate-900 px-5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <UserPlus className="h-4 w-4" />
                <span>{saving ? "Adding…" : "Add to shift"}</span>
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Roster table */}
      <section
        ref={rosterSectionRef}
        className="print:hidden rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-bold text-slate-900">
            {selectedChamber?.name ?? ""} Roster ({filteredMembers.length})
          </h2>

          <div className="no-print flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={rosterSearch}
                onChange={(e) => setRosterSearch(e.target.value)}
                placeholder="Filter roster…"
                className="min-h-[38px] rounded-lg border border-slate-300 pl-9 pr-3 text-sm focus:border-slate-900 focus:outline-none"
              />
            </div>

            <select
              value={rosterTypeFilter}
              onChange={(e) => setRosterTypeFilter(e.target.value)}
              className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-sm"
            >
              <option value="all">All shift types</option>
              {shiftTypes.map((st) => (
                <option key={st.key} value={st.key}>
                  {st.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Sort roster"
              value={`${rosterSort.key}:${rosterSort.dir}`}
              onChange={(e) => {
                const [k, d] = e.target.value.split(":") as [RosterSortKey, SortDirection];
                setRosterSort({ key: k, dir: d });
              }}
              className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-sm"
            >
              <option value="username:asc">Sort: Username (A–Z)</option>
              <option value="username:desc">Sort: Username (Z–A)</option>
              <option value="added:desc">Sort: Recently added</option>
              <option value="station:asc">Sort: Station (low→high)</option>
              <option value="shift_type:asc">Sort: Shift type</option>
              <option value="finishes:asc">Sort: Finish time</option>
            </select>

            {stationConflicts.conflicts.length > 0 && (
              <button
                type="button"
                onClick={() => setRosterDuplicatesOnly((v) => !v)}
                className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition ${
                  rosterDuplicatesOnly
                    ? "border-amber-500 bg-amber-500 text-white"
                    : "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                }`}
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>Duplicates ({stationConflicts.byMemberId.size})</span>
              </button>
            )}

            {members.length > 0 && (
              <button
                type="button"
                onClick={() => setShowClearConfirm(true)}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 text-xs font-semibold text-red-700 hover:bg-red-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear {selectedChamber?.name ?? "chamber"}</span>
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
              <tr>
                <SortableHeader label="Username" sortKey="username" sort={rosterSort} onSort={handleRosterSort} className="px-4" />
                <SortableHeader label="Name" sortKey="name" sort={rosterSort} onSort={handleRosterSort} className="px-4" />
                <SortableHeader label="Station" sortKey="station" sort={rosterSort} onSort={handleRosterSort} className="px-4" />
                <SortableHeader label="Group" sortKey="group" sort={rosterSort} onSort={handleRosterSort} className="px-4" />
                <SortableHeader label="Shift type" sortKey="shift_type" sort={rosterSort} onSort={handleRosterSort} className="px-4" />
                <SortableHeader label="Finishes" sortKey="finishes" sort={rosterSort} onSort={handleRosterSort} className="px-4" />
                <th className="no-print px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-500">
                    Loading shift roster…
                  </td>
                </tr>
              ) : filteredMembers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-500">
                    No staff added to this shift yet. Use Scan, Paste, or Manual entry above.
                  </td>
                </tr>
              ) : (
                filteredMembers.map((member) => {
                  const isInfill = member.shift_type.toLowerCase() === "infill";
                  const stationConflict = stationConflicts.byMemberId.get(member.id);
                  return (
                    <tr
                      key={member.id}
                      className={
                        stationConflict
                          ? "bg-amber-50/70 hover:bg-amber-50"
                          : "hover:bg-slate-50"
                      }
                    >
                      <td className="px-4 py-2.5 font-mono font-bold text-slate-900">
                        {member.employee.username}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {member.employee.display_name ?? "—"}
                      </td>
                      <td className="px-4 py-2.5">
                        <input
                          key={`${member.id}:${member.station ?? ""}`}
                          type="text"
                          defaultValue={member.station ?? ""}
                          onBlur={(e) => handleUpdateStation(member, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") e.currentTarget.blur();
                          }}
                          placeholder="e.g. ST01"
                          className={`w-28 min-h-[34px] rounded-lg border px-2 font-mono text-xs font-semibold uppercase ${
                            stationConflict
                              ? "border-amber-500 bg-amber-50 text-amber-950 focus:border-amber-700 focus:outline-none focus:ring-2 focus:ring-amber-400/40"
                              : "border-slate-300 bg-white"
                          }`}
                        />
                        {stationConflict && (
                          <div className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-amber-900">
                            <AlertTriangle className="h-3 w-3 shrink-0 text-amber-600" />
                            <span>Same as {stationConflict.otherUsernames.join(", ")}</span>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                            isInfill
                              ? "bg-indigo-100 text-indigo-800"
                              : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {isInfill ? "Infill" : "Main"}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        <select
                          aria-label={`Shift type for ${member.employee.username}`}
                          value={member.shift_type}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === "__custom__") {
                              const entered = window.prompt(
                                `Enter custom start time for ${member.employee.username} (24h HH:MM, e.g. 19:00 or 21:30):`,
                                "19:00"
                              );
                              if (!entered) return;
                              const trimmed = entered.trim();
                              if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(trimmed)) {
                                setErrorBanner("Enter a valid 24-hour time like 19:00 or 21:30.");
                                return;
                              }
                              handleChangeShiftType(member, makeCustomShiftTypeKey(trimmed));
                              return;
                            }
                            handleChangeShiftType(member, val);
                          }}
                          className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold uppercase text-slate-900"
                        >
                          {shiftTypes.map((st) => (
                            <option key={st.key} value={st.key}>
                              {st.label}
                            </option>
                          ))}
                          {isCustomShiftType(member.shift_type) && (
                            <option value={member.shift_type}>
                              {formatShiftTypeLabel(member.shift_type, shift?.settings)} (Custom)
                            </option>
                          )}
                          <option value="__custom__">Custom time…</option>
                        </select>
                      </td>
                      <td className="px-4 py-2.5">
                        <select
                          aria-label={`Finish time for ${member.employee.username}`}
                          value={member.expected_end_at ? formatLondonTime(member.expected_end_at) : ""}
                          onChange={(e) => handleChangeFinishTime(member, e.target.value)}
                          className={`min-h-[36px] rounded-lg border px-2 font-mono text-xs font-semibold ${
                            member.expected_end_at
                              ? "border-amber-300 bg-amber-50 text-amber-900"
                              : "border-slate-300 bg-white text-slate-700"
                          }`}
                        >
                          <option value="">Full shift</option>
                          <option value="22:00">22:00 (no break)</option>
                          <option value="23:00">23:00 (no break)</option>
                          <option value="02:00">02:00</option>
                          <option value="04:30">04:30</option>
                          {member.expected_end_at &&
                            !["22:00", "23:00", "02:00", "04:30"].includes(
                              formatLondonTime(member.expected_end_at)
                            ) && (
                              <option value={formatLondonTime(member.expected_end_at)}>
                                {formatLondonTime(member.expected_end_at)}
                              </option>
                            )}
                        </select>
                      </td>
                      <td className="no-print px-4 py-2.5 text-right">
                        <div className="inline-flex items-center gap-2">
                          {initialChambers
                            .filter((c) => c.id !== selectedChamberId)
                            .map((other) => (
                              <button
                                key={other.id}
                                type="button"
                                disabled={saving}
                                onClick={() => handleMoveMemberChamber(member, other.id)}
                                className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                → {other.name}
                              </button>
                            ))}
                          <button
                            type="button"
                            onClick={() => handleRemoveMember(member)}
                            aria-label={`Remove ${member.employee.username}`}
                            className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg border border-red-200 bg-white text-red-600 hover:bg-red-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Compact Print-Only Roster (Username, Name, Start Time + Counts) */}
      <section className="hidden print:block text-black">
        <div className="mb-2 flex items-baseline justify-between border-b border-black pb-1">
          <div className="text-sm font-bold">
            {selectedChamber?.name ?? ""} Roster · DD {shiftDate}
          </div>
          <div className="text-[11px] font-semibold">
            Total: {members.length}
            {" ("}
            {Object.entries(headcount.byShiftType)
              .filter(([, count]) => count > 0)
              .map(([key, count]) => `${formatShiftTypeLabel(key, shift?.settings)}: ${count}`)
              .join(" · ")}
            {")"}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 items-start">
          {[
            members.slice(0, Math.ceil(members.length / 2)),
            members.slice(Math.ceil(members.length / 2)),
          ].map((halfMembers, colIdx) => (
            <table key={colIdx} className="w-full table-fixed border-collapse text-[9.5px] leading-tight">
              <thead>
                <tr className="border-b border-slate-500 text-left font-bold uppercase">
                  <th className="w-[34%] py-0.5 pr-1">Username</th>
                  <th className="w-[48%] py-0.5 pr-1">Name</th>
                  <th className="w-[18%] py-0.5 text-right">Start</th>
                </tr>
              </thead>
              <tbody>
                {halfMembers.map((member) => (
                  <tr key={member.id} className="border-b border-slate-200">
                    <td className="truncate py-0.5 pr-1 font-mono font-bold">
                      {member.employee.username}
                    </td>
                    <td className="truncate py-0.5 pr-1">
                      {member.employee.display_name ?? "—"}
                    </td>
                    <td className="py-0.5 text-right font-mono uppercase">
                      {formatShiftTypeLabel(member.shift_type, shift?.settings)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>
      </section>

      {/* Confirm Clear Chamber Modal */}
      {showClearConfirm && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl space-y-4">
            <h2 className="text-lg font-bold text-slate-900">
              Clear {selectedChamber?.name ?? "chamber"} roster?
            </h2>
            <p className="text-sm text-slate-600">
              This removes <strong>{members.length}</strong> staff from{" "}
              <strong>{selectedChamber?.name}</strong> for <span className="font-mono">DD {shiftDate}</span>{" "}
              so you can re-paste from the Google Sheet. Blocked automatically if any break has
              already started.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowClearConfirm(false)}
                className="min-h-[40px] rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleClearChamber}
                className="min-h-[40px] rounded-lg bg-red-600 px-4 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {saving ? "Clearing…" : `Remove ${members.length} staff`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
