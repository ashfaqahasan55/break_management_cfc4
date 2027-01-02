"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownUp,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  Gauge,
  GripVertical,
  LayoutPanelTop,
  Maximize2,
  Minimize2,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  Upload,
  UserPlus,
  Wrench,
  X,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { getChamberTheme } from "@/lib/chamber-theme";
import { useSyncChamberTheme } from "./ChamberThemeProvider";
import { normalizeStationCode } from "@/lib/station-paste-parser";
import {
  buildAisleFloorLayout,
  classifyStationStatus,
  DEFAULT_FLOOR_CONFIG,
  extractStationNumber,
  isMk2Station,
  type ParsedStationStatusRow,
} from "@/lib/station-status";
import { SyncStationStatusModal } from "./SyncStationStatusModal";
import type {
  Chamber,
  ChamberFloorConfig,
  Employee,
  Shift,
  ShiftMember,
  Station,
} from "@/lib/types";

interface ShiftMemberRow extends ShiftMember {
  employee: Employee;
}

type FilterMode = "all" | "empty" | "occupied" | "out_of_order" | "mk2" | "conflict";

function makeRequestId(prefix: string): string {
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
}

const QUICK_STATUS_OPTIONS = [
  "OK",
  "Gui Issue",
  "Grid/Dash/Bot",
  "Scanner Issue",
  "Robotic",
  "Audit",
  "Disabled",
];

function shortStationLabel(station: Station): string {
  const m = /(B\d+P?)/i.exec(station.station_code);
  return m ? m[1].toUpperCase() : station.base_code;
}

export function StationsFloorClient({
  initialChambers,
  initialShiftDate,
  canEditLayout = false,
}: {
  initialChambers: Chamber[];
  initialShiftDate: string;
  canEditLayout?: boolean;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [chambers] = useState<Chamber[]>(initialChambers);
  const [selectedChamberId, setSelectedChamberId] = useState<string>(
    initialChambers.find((c) => c.name.toLowerCase().includes("ambient"))?.id ??
      initialChambers[0]?.id ??
      ""
  );
  const [shiftDate, setShiftDate] = useState(initialShiftDate);
  const [shift, setShift] = useState<Shift | null>(null);
  const [stations, setStations] = useState<Station[]>([]);
  const [members, setMembers] = useState<ShiftMemberRow[]>([]);
  const [floorConfig, setFloorConfig] = useState<ChamberFloorConfig>(DEFAULT_FLOOR_CONFIG);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [showDisabled, setShowDisabled] = useState(false);
  const [fitScreen, setFitScreen] = useState(false);
  const [editLayoutMode, setEditLayoutMode] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const layoutFileInputRef = useRef<HTMLInputElement | null>(null);
  const [draggingSlot, setDraggingSlot] = useState<{
    stationId: string;
    aisle: string;
    side: "left" | "right";
    rowIndex: number;
  } | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  const [syncOpen, setSyncOpen] = useState(false);
  const [syncSaving, setSyncSaving] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const [activeStation, setActiveStation] = useState<Station | null>(null);
  const [editStatus, setEditStatus] = useState("OK");
  const [editNote, setEditNote] = useState("");
  const [savingStation, setSavingStation] = useState(false);

  // Admin per-station layout fields inside detail modal
  const [editAisle, setEditAisle] = useState("01");
  const [editStationNumber, setEditStationNumber] = useState("0");
  const [editLayoutCol, setEditLayoutCol] = useState<"" | "left" | "right">("");
  const [editLayoutOrder, setEditLayoutOrder] = useState("");
  const [editSide, setEditSide] = useState<"" | "left" | "right">("");
  const [editPlatform, setEditPlatform] = useState(false);
  const [savingLayout, setSavingLayout] = useState(false);

  const [assignMemberId, setAssignMemberId] = useState("");
  const [assigning, setAssigning] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const selectedChamber = chambers.find((c) => c.id === selectedChamberId) ?? null;
  const chamberTheme = getChamberTheme(selectedChamber?.name);
  useSyncChamberTheme(selectedChamber?.name);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(id);
  }, [toast]);

  const loadData = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!selectedChamberId) return;
      if (opts?.silent) setRefreshing(true);
      else setLoading(true);
      setError(null);

      try {
        const [
          { data: stationRows, error: stErr },
          { data: shiftRow, error: shErr },
          { data: cfgRow },
        ] = await Promise.all([
          supabase
            .from("stations")
            .select("*")
            .eq("chamber_id", selectedChamberId)
            .order("aisle")
            .order("station_number"),
          supabase.from("shifts").select("*").eq("shift_date", shiftDate).maybeSingle(),
          supabase
            .from("settings")
            .select("value")
            .eq("chamber_id", selectedChamberId)
            .eq("key", "station_floor_layout")
            .maybeSingle(),
        ]);

        if (stErr) throw stErr;
        if (shErr) throw shErr;

        setStations((stationRows ?? []) as Station[]);
        setShift((shiftRow as Shift | null) ?? null);

        if (cfgRow?.value && typeof cfgRow.value === "object") {
          const val = cfgRow.value as Partial<ChamberFloorConfig>;
          setFloorConfig({
            order_direction: val.order_direction === "asc" ? "asc" : "desc",
            swap_columns: Boolean(val.swap_columns),
            aisle_order: Array.isArray(val.aisle_order) ? val.aisle_order : undefined,
            aisle_swap_columns:
              val.aisle_swap_columns && typeof val.aisle_swap_columns === "object"
                ? val.aisle_swap_columns
                : undefined,
          });
        } else {
          setFloorConfig(DEFAULT_FLOOR_CONFIG);
        }

        if (shiftRow?.id) {
          const { data: memberRows, error: memErr } = await supabase
            .from("shift_members")
            .select("*, employee:employees(*)")
            .eq("shift_id", shiftRow.id)
            .eq("chamber_id", selectedChamberId);

          if (memErr) throw memErr;
          setMembers((memberRows ?? []) as ShiftMemberRow[]);
        } else {
          setMembers([]);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to load stations.";
        setError(message);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [selectedChamberId, shiftDate, supabase]
  );

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Realtime sync for both stations and shift_members
  useEffect(() => {
    if (!selectedChamberId) return;
    const channel = supabase
      .channel(`stations-floor-${selectedChamberId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "stations",
          filter: `chamber_id=eq.${selectedChamberId}`,
        },
        () => void loadData({ silent: true })
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "shift_members",
          filter: `chamber_id=eq.${selectedChamberId}`,
        },
        () => void loadData({ silent: true })
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [selectedChamberId, supabase, loadData]);

  // Occupancy map using active station (`new_station` overrides `station` when set)
  const occupantsByBase = useMemo(() => {
    const map = new Map<string, ShiftMemberRow[]>();
    for (const m of members) {
      if (m.gone_at) continue;
      const effectiveStation = (m.new_station?.trim() || m.station?.trim() || "").trim();
      if (!effectiveStation) continue;
      const base = normalizeStationCode(effectiveStation);
      if (!base) continue;
      const list = map.get(base) ?? [];
      list.push(m);
      map.set(base, list);
    }
    return map;
  }, [members]);

  // Counts across chamber
  const counts = useMemo(() => {
    let ok = 0;
    let emptyOk = 0;
    let occupied = 0;
    let outOfOrder = 0;
    let disabled = 0;
    let mk2 = 0;
    let conflict = 0;

    for (const st of stations) {
      const cat = classifyStationStatus(st.status);
      const occ = occupantsByBase.get(st.base_code) ?? [];
      if (cat === "disabled") {
        disabled++;
        continue;
      }
      if (isMk2Station(st)) mk2++;
      if (occ.length >= 2) conflict++;
      if (occ.length > 0) occupied++;

      if (cat === "ok") {
        ok++;
        if (occ.length === 0) emptyOk++;
      } else {
        outOfOrder++;
      }
    }
    return {
      totalActive: ok + outOfOrder,
      ok,
      emptyOk,
      occupied,
      outOfOrder,
      disabled,
      mk2,
      conflict,
    };
  }, [stations, occupantsByBase]);

  const unassignedMembers = useMemo(() => {
    return members
      .filter((m) => !m.gone_at)
      .sort((a, b) => {
        const aHas = Boolean((a.new_station || a.station || "").trim());
        const bHas = Boolean((b.new_station || b.station || "").trim());
        if (aHas !== bHas) return aHas ? 1 : -1;
        return a.employee.username.localeCompare(b.employee.username);
      });
  }, [members]);

  const aisleGroups = useMemo(
    () =>
      buildAisleFloorLayout(stations, selectedChamber?.name, {
        includeDisabled: showDisabled,
        config: floorConfig,
      }),
    [stations, selectedChamber?.name, showDisabled, floorConfig]
  );

  const normalizedSearch = searchQuery.trim().toLowerCase();

  function stationMatchesFilter(st: Station): boolean {
    const cat = classifyStationStatus(st.status);
    const occ = occupantsByBase.get(st.base_code) ?? [];

    if (filterMode === "empty" && !(cat === "ok" && occ.length === 0)) return false;
    if (filterMode === "occupied" && occ.length === 0) return false;
    if (filterMode === "out_of_order" && cat !== "out_of_order") return false;
    if (filterMode === "mk2" && !isMk2Station(st)) return false;
    if (filterMode === "conflict" && occ.length < 2) return false;

    if (!normalizedSearch) return true;
    const occText = occ
      .map((m) => `${m.employee.username} ${m.employee.display_name ?? ""}`)
      .join(" ");
    const haystack = [
      st.station_code,
      st.base_code,
      st.status,
      st.note ?? "",
      st.scanner_type ?? "",
      occText,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalizedSearch);
  }

  function openStationDetail(st: Station) {
    setActiveStation(st);
    setEditStatus(st.status);
    setEditNote(st.note ?? "");
    setEditAisle(st.aisle);
    setEditStationNumber(String(st.station_number));
    setEditLayoutCol(st.layout_column ?? "");
    setEditLayoutOrder(
      typeof st.layout_order === "number" ? String(st.layout_order) : ""
    );
    setEditSide(st.side ?? "");
    setEditPlatform(st.is_platform);
    setAssignMemberId("");
  }

  async function handleCopyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      setToast(`Copied ${code}`);
      setTimeout(() => setCopiedCode((prev) => (prev === code ? null : prev)), 1500);
    } catch {
      setToast("Could not copy station code");
    }
  }

  async function handleSaveStationStatus() {
    if (!activeStation) return;
    setSavingStation(true);
    setError(null);
    try {
      const { error: rpcErr } = await supabase.rpc("update_station_status", {
        p_station_id: activeStation.id,
        p_status: editStatus.trim() || "OK",
        p_note: editNote.trim() || null,
        p_request_id: makeRequestId("station_status"),
      });
      if (rpcErr) throw rpcErr;
      setToast(`Updated ${activeStation.base_code} → ${editStatus.trim() || "OK"}`);
      setActiveStation(null);
      await loadData({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update station status.");
    } finally {
      setSavingStation(false);
    }
  }

  function originalAisleAndNumber(st: Station): { aisle: string; station_number: number } {
    const isChill = (selectedChamber?.name ?? "").toLowerCase().includes("chill");
    const m = /^(AZ|CZ)(\d{2})/i.exec(st.base_code);
    const aisle = isChill ? "01" : m ? m[2] : st.aisle;
    const num = extractStationNumber(st.base_code);
    return {
      aisle,
      station_number: num > 0 ? num : st.station_number,
    };
  }

  async function handleSaveStationLayout(opts?: { reset?: boolean }) {
    if (!activeStation) return;
    setSavingLayout(true);
    setError(null);
    try {
      const reset = Boolean(opts?.reset);
      const orig = originalAisleAndNumber(activeStation);
      const parsedNum = Number.parseInt(editStationNumber, 10);
      const parsedOrder = Number.parseInt(editLayoutOrder, 10);

      const { error: rpcErr } = await supabase.rpc("update_station_layout", {
        p_station_id: activeStation.id,
        p_aisle: reset ? orig.aisle : editAisle.trim() || orig.aisle,
        p_station_number: reset
          ? orig.station_number
          : Number.isFinite(parsedNum)
            ? parsedNum
            : activeStation.station_number,
        p_side: reset || !editSide ? null : editSide,
        p_clear_side: !reset && editSide === "",
        p_is_platform: reset ? null : editPlatform,
        p_layout_column: reset || !editLayoutCol ? null : editLayoutCol,
        p_clear_layout_column: reset || editLayoutCol === "",
        p_layout_order: reset || !Number.isFinite(parsedOrder) ? null : parsedOrder,
        p_clear_layout_order: reset || editLayoutOrder.trim() === "",
        p_request_id: makeRequestId("station_layout"),
      });
      if (rpcErr) throw rpcErr;
      setToast(
        reset
          ? `Reset ${activeStation.base_code} → Aisle ${Number.parseInt(orig.aisle, 10) || orig.aisle} #${orig.station_number}`
          : `Saved layout for ${activeStation.base_code}`
      );
      setActiveStation(null);
      await loadData({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update station layout.");
    } finally {
      setSavingLayout(false);
    }
  }

  async function persistFloorConfig(nextConfig: ChamberFloorConfig, label: string) {
    setFloorConfig(nextConfig);
    if (!selectedChamberId) return;
    setSavingConfig(true);
    setError(null);
    try {
      const { error: rpcErr } = await supabase.rpc("save_chamber_floor_config", {
        p_chamber_id: selectedChamberId,
        p_config: nextConfig,
        p_request_id: makeRequestId("floor_cfg"),
      });
      if (rpcErr) throw rpcErr;
      setToast(label);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save floor layout config.");
    } finally {
      setSavingConfig(false);
    }
  }

  function slotOrderFor(rowIndex: number, side: "left" | "right"): number {
    // Matches buildAisleFloorLayout bucket formula: Math.floor((order - 1) / 2) === rowIndex
    return side === "left" ? rowIndex * 2 + 2 : rowIndex * 2 + 1;
  }

  function handleExportLayout() {
    const slug = (selectedChamber?.name ?? "chamber")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-");
    const payload = {
      version: 1,
      chamber_name: selectedChamber?.name ?? "",
      exported_at: new Date().toISOString(),
      floor_config: floorConfig,
      stations: stations.map((s) => ({
        base_code: s.base_code,
        aisle: s.aisle,
        station_number: s.station_number,
        side: s.side,
        is_platform: s.is_platform,
        layout_column: s.layout_column ?? null,
        layout_order: typeof s.layout_order === "number" ? s.layout_order : null,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug}-floor-layout.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setToast(`Exported ${slug}-floor-layout.json`);
  }

  async function handleImportLayout(file: File) {
    if (!selectedChamberId) return;
    setSavingConfig(true);
    setError(null);
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as {
        floor_config?: Partial<ChamberFloorConfig>;
        stations?: {
          base_code?: string;
          aisle?: string;
          station_number?: number;
          side?: "left" | "right" | null;
          is_platform?: boolean;
          layout_column?: "left" | "right" | null;
          layout_order?: number | null;
        }[];
      };

      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.stations)) {
        throw new Error("Invalid layout file format. Expected a JSON file exported from Stations.");
      }

      if (parsed.floor_config && typeof parsed.floor_config === "object") {
        const nextCfg: ChamberFloorConfig = {
          order_direction: parsed.floor_config.order_direction === "asc" ? "asc" : "desc",
          swap_columns: Boolean(parsed.floor_config.swap_columns),
          aisle_order: Array.isArray(parsed.floor_config.aisle_order)
            ? parsed.floor_config.aisle_order
            : undefined,
          aisle_swap_columns:
            parsed.floor_config.aisle_swap_columns &&
            typeof parsed.floor_config.aisle_swap_columns === "object"
              ? parsed.floor_config.aisle_swap_columns
              : undefined,
        };
        const { error: cfgErr } = await supabase.rpc("save_chamber_floor_config", {
          p_chamber_id: selectedChamberId,
          p_config: nextCfg,
          p_request_id: makeRequestId("floor_cfg_import"),
        });
        if (cfgErr) throw cfgErr;
        setFloorConfig(nextCfg);
      }

      const byBase = new Map(stations.map((s) => [s.base_code.toUpperCase(), s]));
      let updatedCount = 0;

      for (const item of parsed.stations) {
        const base = item.base_code?.trim().toUpperCase();
        if (!base) continue;
        const target = byBase.get(base);
        if (!target) continue;

        const nextAisle = item.aisle?.trim() || target.aisle;
        const nextNum =
          typeof item.station_number === "number" && Number.isFinite(item.station_number)
            ? item.station_number
            : target.station_number;
        const nextSide =
          item.side === "left" || item.side === "right" ? item.side : null;
        const nextPlat =
          typeof item.is_platform === "boolean" ? item.is_platform : target.is_platform;
        const nextCol =
          item.layout_column === "left" || item.layout_column === "right"
            ? item.layout_column
            : null;
        const nextOrder =
          typeof item.layout_order === "number" && Number.isFinite(item.layout_order)
            ? item.layout_order
            : null;

        // Only write if something actually differs from current DB row
        const curOrder = typeof target.layout_order === "number" ? target.layout_order : null;
        const curCol = target.layout_column ?? null;
        if (
          nextAisle === target.aisle &&
          nextNum === target.station_number &&
          nextSide === target.side &&
          nextPlat === target.is_platform &&
          nextCol === curCol &&
          nextOrder === curOrder
        ) {
          continue;
        }

        const { error: stErr } = await supabase.rpc("update_station_layout", {
          p_station_id: target.id,
          p_aisle: nextAisle,
          p_station_number: nextNum,
          p_side: nextSide,
          p_clear_side: nextSide === null,
          p_is_platform: nextPlat,
          p_layout_column: nextCol,
          p_clear_layout_column: nextCol === null,
          p_layout_order: nextOrder,
          p_clear_layout_order: nextOrder === null,
          p_request_id: makeRequestId("station_layout_import"),
        });
        if (stErr) throw stErr;
        updatedCount++;
      }

      setToast(`Loaded layout file (${updatedCount} station(s) updated)`);
      await loadData({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load layout file.");
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleResetChamberLayout() {
    if (!selectedChamberId) return;
    const overridden = stations.filter((s) => {
      const orig = originalAisleAndNumber(s);
      return (
        Boolean(s.layout_column) ||
        typeof s.layout_order === "number" ||
        s.aisle !== orig.aisle ||
        s.station_number !== orig.station_number
      );
    });
    const confirmed = window.confirm(
      `Reset ${selectedChamber?.name ?? "this chamber"} layout back to default (Aisle 2 | Aisle 1, Evens Left | Odds Right, High → Low)?` +
        (overridden.length > 0
          ? `\n\nThis will also restore ${overridden.length} moved station(s) back to their original aisle & number.`
          : "")
    );
    if (!confirmed) return;

    setSavingConfig(true);
    setError(null);
    try {
      const { error: cfgErr } = await supabase.rpc("save_chamber_floor_config", {
        p_chamber_id: selectedChamberId,
        p_config: DEFAULT_FLOOR_CONFIG,
        p_request_id: makeRequestId("floor_cfg_reset"),
      });
      if (cfgErr) throw cfgErr;

      for (const st of overridden) {
        const orig = originalAisleAndNumber(st);
        const { error: stErr } = await supabase.rpc("update_station_layout", {
          p_station_id: st.id,
          p_aisle: orig.aisle,
          p_station_number: orig.station_number,
          p_clear_layout_column: true,
          p_clear_layout_order: true,
          p_request_id: makeRequestId("station_layout_reset"),
        });
        if (stErr) throw stErr;
      }

      setFloorConfig(DEFAULT_FLOOR_CONFIG);
      setToast(`Reset ${selectedChamber?.name ?? ""} layout to default`);
      await loadData({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset floor layout.");
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleDropOnSlot(
    targetAisle: string,
    targetSide: "left" | "right",
    targetRowIndex: number,
    targetStation: Station | null
  ) {
    setDragOverKey(null);
    if (!draggingSlot || !canEditLayout || !editLayoutMode) {
      setDraggingSlot(null);
      return;
    }

    const src = draggingSlot;
    setDraggingSlot(null);

    if (
      src.aisle === targetAisle &&
      src.side === targetSide &&
      src.rowIndex === targetRowIndex
    ) {
      return;
    }
    if (targetStation && targetStation.id === src.stationId) {
      return;
    }

    const srcStation = stations.find((s) => s.id === src.stationId);
    if (!srcStation) return;

    const srcNewOrder = slotOrderFor(targetRowIndex, targetSide);
    const tgtNewOrder = slotOrderFor(src.rowIndex, src.side);

    // Optimistic update so moving feels instant
    setStations((prev) =>
      prev.map((s) => {
        if (s.id === srcStation.id) {
          return {
            ...s,
            aisle: targetAisle,
            layout_column: targetSide,
            layout_order: srcNewOrder,
          };
        }
        if (targetStation && s.id === targetStation.id) {
          return {
            ...s,
            aisle: src.aisle,
            layout_column: src.side,
            layout_order: tgtNewOrder,
          };
        }
        return s;
      })
    );

    setError(null);
    try {
      const { error: err1 } = await supabase.rpc("update_station_layout", {
        p_station_id: srcStation.id,
        p_aisle: targetAisle,
        p_layout_column: targetSide,
        p_clear_layout_column: false,
        p_layout_order: srcNewOrder,
        p_clear_layout_order: false,
        p_request_id: makeRequestId("drag_move_a"),
      });
      if (err1) throw err1;

      if (targetStation) {
        const { error: err2 } = await supabase.rpc("update_station_layout", {
          p_station_id: targetStation.id,
          p_aisle: src.aisle,
          p_layout_column: src.side,
          p_clear_layout_column: false,
          p_layout_order: tgtNewOrder,
          p_clear_layout_order: false,
          p_request_id: makeRequestId("drag_move_b"),
        });
        if (err2) throw err2;
        setToast(`Swapped ${srcStation.base_code} ↔ ${targetStation.base_code}`);
      } else {
        setToast(`Moved ${srcStation.base_code} to Aisle ${Number.parseInt(targetAisle, 10) || targetAisle} (${targetSide})`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save station move.");
      await loadData({ silent: true });
    }
  }

  async function handleAssignMember() {
    if (!activeStation || !assignMemberId) return;
    const target = members.find((m) => m.id === assignMemberId);
    if (!target) return;

    setAssigning(true);
    setError(null);
    try {
      const { error: rpcErr } = await supabase.rpc("update_shift_member", {
        p_shift_member_id: target.id,
        p_expected_version: target.version,
        p_station: activeStation.station_code,
        p_clear_station: false,
        p_reason: "Assigned via Stations floor map",
        p_request_id: makeRequestId("floor_assign"),
      });
      if (rpcErr) throw rpcErr;
      setToast(`Assigned ${target.employee.username} to ${activeStation.base_code}`);
      setAssignMemberId("");
      setActiveStation(null);
      await loadData({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to assign staff to station.");
    } finally {
      setAssigning(false);
    }
  }

  async function handleSyncBatches(
    batches: { chamberId: string; chamberName: string; rows: ParsedStationStatusRow[] }[]
  ) {
    setSyncSaving(true);
    setSyncError(null);
    try {
      let total = 0;
      for (const batch of batches) {
        const { error: rpcErr } = await supabase.rpc("bulk_upsert_stations", {
          p_chamber_id: batch.chamberId,
          p_items: batch.rows.map((r) => ({
            station_code: r.station_code,
            base_code: r.base_code,
            aisle: r.aisle,
            station_number: r.station_number,
            side: r.side,
            is_platform: r.is_platform,
            status: r.status,
            note: r.note,
            scanner_type: r.scanner_type,
          })),
          p_request_id: makeRequestId("stations_sync"),
        });
        if (rpcErr) throw rpcErr;
        total += batch.rows.length;
      }
      setSyncOpen(false);
      setToast(`Synced ${total} stations across ${batches.length} chamber(s)`);
      await loadData({ silent: true });
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : "Failed to sync station statuses.");
    } finally {
      setSyncSaving(false);
    }
  }

  function renderStationCard(
    st: Station | null,
    key: string,
    slot: { aisle: string; side: "left" | "right"; rowIndex: number }
  ) {
    const isDraggable = Boolean(canEditLayout && editLayoutMode && st);
    const isDropTarget = dragOverKey === key && draggingSlot !== null;

    const dropHandlers =
      canEditLayout && editLayoutMode
        ? {
            onDragOver: (e: React.DragEvent) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              if (dragOverKey !== key) setDragOverKey(key);
            },
            onDragLeave: () => {
              if (dragOverKey === key) setDragOverKey(null);
            },
            onDrop: (e: React.DragEvent) => {
              e.preventDefault();
              void handleDropOnSlot(slot.aisle, slot.side, slot.rowIndex, st);
            },
          }
        : {};

    if (!st) {
      return (
        <div
          key={key}
          {...dropHandlers}
          className={`${
            fitScreen
              ? "h-[24px] w-[156px] rounded border border-dashed"
              : "h-[52px] w-[200px] rounded-lg border border-dashed"
          } transition-colors ${
            isDropTarget
              ? "border-indigo-500 bg-indigo-100/80 ring-2 ring-indigo-300"
              : editLayoutMode
                ? "border-indigo-200 bg-indigo-50/20"
                : "border-slate-200/70 bg-slate-50/40"
          }`}
        />
      );
    }

    const cat = classifyStationStatus(st.status);
    const occ = occupantsByBase.get(st.base_code) ?? [];
    const mk2 = isMk2Station(st);
    const isConflict = occ.length >= 2;
    const isDimmed = !stationMatchesFilter(st);
    const hasLayoutOverride = Boolean(st.layout_column || typeof st.layout_order === "number");
    const isBeingDragged = draggingSlot?.stationId === st.id;

    let cardClass =
      "border-emerald-300 bg-emerald-50/80 text-emerald-950 hover:border-emerald-500 hover:bg-emerald-50";
    if (cat === "disabled") {
      cardClass =
        "border-dashed border-slate-300 bg-slate-100/70 text-slate-500 hover:border-slate-400";
    } else if (cat === "out_of_order") {
      cardClass =
        "border-rose-300 bg-rose-50/90 text-rose-950 hover:border-rose-500 hover:bg-rose-50";
    } else if (isConflict) {
      cardClass =
        "border-rose-500 bg-rose-50 text-rose-950 ring-2 ring-rose-300/70 hover:bg-rose-100/80";
    } else if (occ.length > 0) {
      cardClass = chamberTheme.isChill
        ? "border-sky-300 bg-sky-50 text-sky-950 hover:border-sky-500"
        : "border-orange-300 bg-orange-50 text-orange-950 hover:border-orange-500";
    }

    const tooltip = `${st.station_code} — ${st.status}${st.note ? ` · ${st.note}` : ""}${
      occ.length > 0 ? ` · ${occ.map((o) => o.employee.username).join(", ")}` : ""
    }${isDraggable ? " (Drag to move or swap)" : ""}`;

    const dragHandlers = isDraggable
      ? {
          draggable: true,
          onDragStart: (e: React.DragEvent) => {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", st.id);
            setDraggingSlot({
              stationId: st.id,
              aisle: slot.aisle,
              side: slot.side,
              rowIndex: slot.rowIndex,
            });
          },
          onDragEnd: () => {
            setDraggingSlot(null);
            setDragOverKey(null);
          },
        }
      : {};

    if (fitScreen) {
      return (
        <button
          key={st.id}
          type="button"
          {...dragHandlers}
          {...dropHandlers}
          onClick={() => openStationDetail(st)}
          title={tooltip}
          className={`flex h-[24px] w-[156px] items-center justify-between gap-1 rounded border px-1.5 text-left transition-all ${cardClass} ${
            isDimmed ? "opacity-20 saturate-0" : ""
          } ${isDraggable ? "cursor-grab active:cursor-grabbing" : ""} ${
            isBeingDragged ? "opacity-40" : ""
          } ${
            isDropTarget
              ? "ring-2 ring-indigo-500 border-indigo-500"
              : editLayoutMode && hasLayoutOverride
                ? "ring-1 ring-indigo-400"
                : ""
          }`}
        >
          <span className="flex items-center gap-0.5 min-w-0">
            {isDraggable && <GripVertical className="h-2.5 w-2.5 shrink-0 opacity-45" />}
            <span className="font-mono text-[10px] font-bold leading-none">
              {shortStationLabel(st)}
            </span>
            {st.side && (
              <span className="text-[8px] font-bold uppercase opacity-65">
                {st.side === "left" ? "L" : "R"}
              </span>
            )}
          </span>
          <span className="flex items-center gap-1 min-w-0">
            {mk2 && (
              <span className="rounded bg-amber-200 px-0.5 text-[8px] font-bold leading-none text-amber-950">
                MK2
              </span>
            )}
            {cat === "disabled" ? (
              <span className="truncate text-[9px] font-medium">Off</span>
            ) : cat === "out_of_order" ? (
              <span className="truncate text-[9px] font-semibold text-rose-700">
                {st.status}
              </span>
            ) : occ.length > 0 ? (
              <span className="truncate font-mono text-[9px] font-semibold">
                {occ[0].employee.username}
                {occ.length > 1 ? `+${occ.length - 1}` : ""}
              </span>
            ) : (
              <span className="truncate text-[9px] font-semibold text-emerald-700">OK</span>
            )}
          </span>
        </button>
      );
    }

    return (
      <button
        key={st.id}
        type="button"
        {...dragHandlers}
        {...dropHandlers}
        onClick={() => openStationDetail(st)}
        title={tooltip}
        className={`group relative flex h-[52px] w-[200px] flex-col justify-between rounded-lg border px-2 py-1.5 text-left transition-all active:scale-[0.98] ${cardClass} ${
          isDimmed ? "opacity-25 saturate-0" : "shadow-[0_1px_1px_rgba(15,23,42,0.03)]"
        } ${isDraggable ? "cursor-grab active:cursor-grabbing" : ""} ${
          isBeingDragged ? "opacity-40" : ""
        } ${
          isDropTarget
            ? "ring-2 ring-indigo-500 border-indigo-500 scale-[1.01]"
            : editLayoutMode
              ? "ring-1 ring-dashed ring-indigo-300"
              : ""
        }`}
      >
        {/* Top row: Station code + tags */}
        <div className="flex items-center justify-between gap-1 min-w-0">
          <div className="flex items-center gap-1 min-w-0">
            {isDraggable && <GripVertical className="h-3 w-3 shrink-0 opacity-45" />}
            <span className="font-mono text-xs font-bold leading-none truncate">
              {shortStationLabel(st)}
            </span>
            {st.side && (
              <span className="rounded bg-black/5 px-1 py-0.5 text-[9px] font-bold uppercase leading-none opacity-75">
                {st.side === "left" ? "L" : "R"}
              </span>
            )}
            {editLayoutMode && hasLayoutOverride && (
              <span className="rounded bg-indigo-100 px-1 py-0.5 text-[9px] font-bold leading-none text-indigo-700">
                Moved
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {mk2 && (
              <span className="rounded bg-amber-200/90 px-1 py-0.5 text-[9px] font-bold leading-none text-amber-950">
                MK2
              </span>
            )}
            {isConflict && <AlertTriangle className="h-3 w-3 text-rose-600" />}
          </div>
        </div>

        {/* Bottom row: occupancy / status / note */}
        <div className="flex items-center justify-between gap-1 min-w-0">
          {cat === "disabled" ? (
            <span className="truncate text-[10px] font-medium">Disabled</span>
          ) : cat === "out_of_order" ? (
            <span className="truncate text-[10px] font-semibold text-rose-700">{st.status}</span>
          ) : occ.length > 0 ? (
            <span className="truncate font-mono text-[10px] font-semibold">
              {occ.map((o) => o.employee.username).join(", ")}
            </span>
          ) : (
            <span className="truncate text-[10px] font-semibold text-emerald-700">Empty</span>
          )}

          {st.note && (
            <span
              className={`max-w-[54%] truncate rounded px-1 py-0.5 text-[9px] font-semibold leading-none ${
                mk2
                  ? "bg-amber-100 text-amber-900"
                  : "bg-white/75 text-slate-700 border border-black/5"
              }`}
            >
              {st.note}
            </span>
          )}
        </div>
      </button>
    );
  }

  return (
    <div className={fitScreen ? "space-y-2" : "space-y-4"}>
      {/* Header row */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className={`${fitScreen ? "text-base" : "text-xl"} font-bold tracking-tight text-slate-900`}>
            Stations Floor Map
          </h1>
          {!fitScreen && (
            <p className="text-xs text-slate-600">
              Bird&apos;s-eye view (
              {floorConfig.order_direction === "desc" ? "highest numbers at top" : "lowest numbers at top"}
              ). Only <span className="font-semibold text-emerald-700">OK</span> counts as working.
              {!shift && (
                <span className="ml-1 text-amber-700">
                  (No shift found for {shiftDate} — showing station status only.)
                </span>
              )}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-0.5 shadow-xs">
            {chambers.map((c) => {
              const active = c.id === selectedChamberId;
              const t = getChamberTheme(c.name);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSelectedChamberId(c.id)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition-all ${
                    active ? t.activeButton : "border-transparent text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {c.name}
                </button>
              );
            })}
          </div>

          <input
            type="date"
            value={shiftDate}
            onChange={(e) => setShiftDate(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 focus:border-slate-900 focus:outline-none"
          />

          <button
            type="button"
            onClick={() => setFitScreen((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
              fitScreen
                ? "border-indigo-600 bg-indigo-600 text-white"
                : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            }`}
            title="Toggle compact fit-on-one-screen view"
          >
            {fitScreen ? <Maximize2 className="h-3.5 w-3.5" /> : <Minimize2 className="h-3.5 w-3.5" />}
            <span>{fitScreen ? "Normal View" : "Fit Screen"}</span>
          </button>

          {canEditLayout && (
            <button
              type="button"
              onClick={() => setEditLayoutMode((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                editLayoutMode
                  ? "border-indigo-700 bg-indigo-50 text-indigo-900"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
              title="Admin: fix aisle, column, order, and flip direction"
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>{editLayoutMode ? "Done Editing" : "Edit Layout"}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void loadData({ silent: true })}
            disabled={refreshing}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            title="Refresh"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={() => {
              setSyncError(null);
              setSyncOpen(true);
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Sync CSV / Paste</span>
          </button>
        </div>
      </div>

      {/* Admin Layout Controls Bar */}
      {canEditLayout && editLayoutMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/80 px-3 py-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-indigo-950">
            <LayoutPanelTop className="h-4 w-4 text-indigo-600" />
            <span>
              Drag any station to another spot or empty slot to move/swap it on the floor.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              ref={layoutFileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (file) await handleImportLayout(file);
                e.target.value = "";
              }}
            />

            <button
              type="button"
              disabled={savingConfig || stations.length === 0}
              onClick={handleExportLayout}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50"
              title="Download this chamber's floor layout as a JSON file"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export Layout</span>
            </button>

            <button
              type="button"
              disabled={savingConfig}
              onClick={() => layoutFileInputRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-white px-2.5 py-1 text-xs font-semibold text-indigo-900 hover:bg-indigo-100 disabled:opacity-50"
              title="Load a previously exported layout JSON file"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>Load Layout</span>
            </button>

            <button
              type="button"
              disabled={savingConfig}
              onClick={() => {
                const nextDir = floorConfig.order_direction === "desc" ? "asc" : "desc";
                void persistFloorConfig(
                  { ...floorConfig, order_direction: nextDir },
                  nextDir === "desc"
                    ? "Direction set: High numbers at top"
                    : "Direction set: Low numbers at top"
                );
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-white px-2.5 py-1 text-xs font-semibold text-indigo-900 hover:bg-indigo-100 disabled:opacity-50"
            >
              <ArrowDownUp className="h-3.5 w-3.5" />
              <span>
                {floorConfig.order_direction === "desc" ? "High → Low (Top)" : "Low → High (Top)"}
              </span>
            </button>

            <button
              type="button"
              disabled={savingConfig}
              onClick={() => void handleResetChamberLayout()}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Layout</span>
            </button>
          </div>
        </div>
      )}

      {/* Alerts / Toast */}
      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-xl bg-slate-900 px-3.5 py-2.5 text-xs font-semibold text-white shadow-lg">
          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          <span>{toast}</span>
        </div>
      )}

      {/* Filter & Summary Strip */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200/90 bg-white shadow-xs ${
          fitScreen ? "p-1.5" : "p-2.5"
        }`}
      >
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              {
                key: "all",
                label: "All",
                count: counts.totalActive,
                activeCls: "bg-slate-900 text-white border-slate-900",
              },
              {
                key: "empty",
                label: "Empty & OK",
                count: counts.emptyOk,
                activeCls: "bg-emerald-600 text-white border-emerald-600",
              },
              {
                key: "occupied",
                label: "Occupied",
                count: counts.occupied,
                activeCls: chamberTheme.isChill
                  ? "bg-sky-600 text-white border-sky-600"
                  : "bg-orange-500 text-white border-orange-500",
              },
              {
                key: "out_of_order",
                label: "Out of order",
                count: counts.outOfOrder,
                activeCls: "bg-rose-600 text-white border-rose-600",
              },
              {
                key: "mk2",
                label: "MK2",
                count: counts.mk2,
                activeCls: "bg-amber-500 text-white border-amber-500",
              },
            ] as const
          ).map((pill) => {
            const active = filterMode === pill.key;
            return (
              <button
                key={pill.key}
                type="button"
                onClick={() => setFilterMode(pill.key)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-semibold transition-all ${
                  active
                    ? pill.activeCls
                    : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                {pill.key === "mk2" && <Gauge className="h-3 w-3" />}
                <span>{pill.label}</span>
                <span
                  className={`rounded px-1 text-[10px] font-bold tabular-nums ${
                    active ? "bg-white/20 text-white" : "bg-white text-slate-600"
                  }`}
                >
                  {pill.count}
                </span>
              </button>
            );
          })}

          {counts.conflict > 0 && (
            <button
              type="button"
              onClick={() => setFilterMode("conflict")}
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-semibold ${
                filterMode === "conflict"
                  ? "border-rose-700 bg-rose-700 text-white"
                  : "border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100"
              }`}
            >
              <AlertTriangle className="h-3 w-3" />
              <span>Conflicts</span>
              <span className="rounded bg-white/80 px-1 text-[10px] font-bold text-rose-800">
                {counts.conflict}
              </span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowDisabled((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-semibold ${
              showDisabled
                ? "border-slate-700 bg-slate-800 text-white"
                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
            }`}
          >
            {showDisabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            <span>Disabled ({counts.disabled})</span>
          </button>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search B14, MR..."
              className="w-36 rounded-lg border border-slate-200 bg-slate-50 py-0.5 pl-6 pr-2 text-[11px] text-slate-800 placeholder:text-slate-400 focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Floor Map */}
      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
          Loading station layout...
        </div>
      ) : stations.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center space-y-3">
          <Wrench className="mx-auto h-8 w-8 text-slate-400" />
          <div className="text-sm font-semibold text-slate-900">
            No stations loaded for {selectedChamber?.name ?? "this chamber"} yet
          </div>
          <p className="mx-auto max-w-md text-xs text-slate-500">
            Click <span className="font-semibold">Sync CSV / Paste</span> to upload your company
            Google Sheet export or paste stations directly.
          </p>
        </div>
      ) : (
        <div
          className={`grid ${fitScreen ? "gap-4" : "gap-6"} ${
            aisleGroups.length >= 2 ? "lg:grid-cols-2" : "grid-cols-1 max-w-2xl mx-auto w-full"
          }`}
        >
          {aisleGroups.map((group) => (
            <section
              key={group.aisle}
              className={`rounded-2xl border border-slate-200/90 bg-white shadow-xs ${
                fitScreen ? "p-2.5 space-y-1.5" : "p-4 space-y-2.5"
              }`}
            >
              <div
                className={`flex items-center justify-between border-b border-slate-100 ${
                  fitScreen ? "pb-1" : "pb-2"
                }`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                      chamberTheme.isChill
                        ? "bg-sky-100 text-sky-900"
                        : "bg-orange-100 text-orange-900"
                    }`}
                  >
                    {selectedChamber?.name} · {group.label}
                  </span>
                  <span className="text-[10px] font-medium text-slate-500">
                    {group.totalCount}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    {floorConfig.order_direction === "desc" ? "↑ High→Low" : "↓ Low→High"}
                  </span>
                </div>
              </div>

              <div
                className={`grid grid-cols-[auto_1fr_auto] items-stretch ${
                  fitScreen ? "gap-y-0.5" : "gap-y-1.5"
                }`}
              >
                <div
                  className={`${
                    fitScreen ? "w-[156px]" : "w-[200px]"
                  } text-center text-[9px] font-bold uppercase tracking-wider text-slate-400`}
                >
                  {group.leftLabel}
                </div>
                <div />
                <div
                  className={`${
                    fitScreen ? "w-[156px]" : "w-[200px]"
                  } text-center text-[9px] font-bold uppercase tracking-wider text-slate-400`}
                >
                  {group.rightLabel}
                </div>

                {group.rows.map((row) => (
                  <div key={`${group.aisle}-${row.rowIndex}`} className="contents">
                    <div>
                      {renderStationCard(row.left, `${group.aisle}-${row.rowIndex}-left`, {
                        aisle: group.aisle,
                        side: "left",
                        rowIndex: row.rowIndex,
                      })}
                    </div>
                    <div className="flex items-center justify-center px-2">
                      <div className="h-full w-px bg-slate-200/80" />
                    </div>
                    <div>
                      {renderStationCard(row.right, `${group.aisle}-${row.rowIndex}-right`, {
                        aisle: group.aisle,
                        side: "right",
                        rowIndex: row.rowIndex,
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Station Detail / Quick Override / Assign / Admin Layout Modal */}
      {activeStation && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 overflow-y-auto"
          onClick={() => setActiveStation(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl space-y-4 my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="font-mono text-lg font-bold text-slate-900">
                    {activeStation.station_code}
                  </h2>
                  <button
                    type="button"
                    onClick={() => void handleCopyCode(activeStation.station_code)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                  >
                    {copiedCode === activeStation.station_code ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
                <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] text-slate-500">
                  <span>Aisle {activeStation.aisle}</span>
                  <span>#{activeStation.station_number}</span>
                  {activeStation.is_platform && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-700">
                      Platform (P)
                    </span>
                  )}
                  {activeStation.scanner_type && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-700">
                      {activeStation.scanner_type}
                    </span>
                  )}
                  {isMk2Station(activeStation) && (
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 font-bold text-amber-900">
                      MK2 (Slow scanner)
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveStation(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Current occupant(s) */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                Current Occupant
              </div>
              {(occupantsByBase.get(activeStation.base_code) ?? []).length === 0 ? (
                <div className="text-xs font-semibold text-emerald-700">Empty</div>
              ) : (
                <ul className="space-y-1">
                  {(occupantsByBase.get(activeStation.base_code) ?? []).map((occ) => (
                    <li
                      key={occ.id}
                      className="flex items-center justify-between text-xs text-slate-800"
                    >
                      <span className="font-mono font-bold">
                        {occ.employee.username}
                        {occ.employee.display_name ? ` · ${occ.employee.display_name}` : ""}
                      </span>
                      <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-600 border border-slate-200">
                        {occ.shift_type}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Admin Floor Layout Editor */}
            {canEditLayout && editLayoutMode && (
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3 space-y-2.5">
                <div className="text-xs font-bold text-indigo-950">Fix Station Layout (Admin)</div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-0.5 text-[11px] font-semibold text-slate-700">
                    <span>Aisle</span>
                    <input
                      type="text"
                      value={editAisle}
                      onChange={(e) => setEditAisle(e.target.value)}
                      className="w-full rounded-lg border border-indigo-200 bg-white px-2 py-1 text-xs font-mono"
                    />
                  </label>
                  <label className="space-y-0.5 text-[11px] font-semibold text-slate-700">
                    <span>Station #</span>
                    <input
                      type="number"
                      min={0}
                      value={editStationNumber}
                      onChange={(e) => setEditStationNumber(e.target.value)}
                      className="w-full rounded-lg border border-indigo-200 bg-white px-2 py-1 text-xs font-mono"
                    />
                  </label>
                  <label className="space-y-0.5 text-[11px] font-semibold text-slate-700">
                    <span>Floor Column</span>
                    <select
                      value={editLayoutCol}
                      onChange={(e) => setEditLayoutCol(e.target.value as "" | "left" | "right")}
                      className="w-full rounded-lg border border-indigo-200 bg-white px-2 py-1 text-xs"
                    >
                      <option value="">Auto (Even/Odd)</option>
                      <option value="left">Force Left</option>
                      <option value="right">Force Right</option>
                    </select>
                  </label>
                  <label className="space-y-0.5 text-[11px] font-semibold text-slate-700">
                    <span>Order override</span>
                    <input
                      type="number"
                      value={editLayoutOrder}
                      onChange={(e) => setEditLayoutOrder(e.target.value)}
                      placeholder="Same as #"
                      className="w-full rounded-lg border border-indigo-200 bg-white px-2 py-1 text-xs font-mono"
                    />
                  </label>
                  <label className="space-y-0.5 text-[11px] font-semibold text-slate-700">
                    <span>Side Badge (L/R)</span>
                    <select
                      value={editSide}
                      onChange={(e) => setEditSide(e.target.value as "" | "left" | "right")}
                      className="w-full rounded-lg border border-indigo-200 bg-white px-2 py-1 text-xs"
                    >
                      <option value="">None</option>
                      <option value="left">Left</option>
                      <option value="right">Right</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-2 pt-4 text-xs font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={editPlatform}
                      onChange={(e) => setEditPlatform(e.target.checked)}
                      className="rounded border-indigo-300"
                    />
                    <span>Platform (P)</span>
                  </label>
                </div>
                <div className="flex justify-between gap-2 pt-1">
                  <button
                    type="button"
                    disabled={savingLayout}
                    onClick={() => void handleSaveStationLayout({ reset: true })}
                    className="rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                  >
                    Reset Override
                  </button>
                  <button
                    type="button"
                    disabled={savingLayout}
                    onClick={() => void handleSaveStationLayout()}
                    className="rounded-lg bg-indigo-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {savingLayout ? "Saving..." : "Save Layout"}
                  </button>
                </div>
              </div>
            )}

            {/* Quick assign staff */}
            {shift && classifyStationStatus(activeStation.status) === "ok" && (
              <div className="space-y-1.5 border-t border-slate-100 pt-3">
                <label className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                  <UserPlus className="h-3.5 w-3.5 text-emerald-600" />
                  Assign staff to this station
                </label>
                <div className="flex gap-2">
                  <select
                    value={assignMemberId}
                    onChange={(e) => setAssignMemberId(e.target.value)}
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  >
                    <option value="">Select staff member...</option>
                    {unassignedMembers.map((m) => {
                      const cur = (m.new_station || m.station || "").trim();
                      return (
                        <option key={m.id} value={m.id}>
                          {m.employee.username}
                          {m.employee.display_name ? ` — ${m.employee.display_name}` : ""}
                          {cur ? ` (${cur})` : " (No station)"}
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="button"
                    disabled={!assignMemberId || assigning}
                    onClick={() => void handleAssignMember()}
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {assigning ? "Saving..." : "Assign"}
                  </button>
                </div>
              </div>
            )}

            {/* Quick status override */}
            <div className="space-y-2 border-t border-slate-100 pt-3">
              <div className="text-xs font-bold text-slate-700">Update Status / Note</div>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_STATUS_OPTIONS.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setEditStatus(opt)}
                    className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
                      editStatus.toLowerCase() === opt.toLowerCase()
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {opt}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value)}
                placeholder="Status (e.g. OK, Gui Issue, Robotic)"
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
              />
              <input
                type="text"
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                placeholder="Note (e.g. MR, MK2, ticket ref...)"
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
              />
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setActiveStation(null)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={savingStation}
                  onClick={() => void handleSaveStationStatus()}
                  className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {savingStation ? "Saving..." : "Save Status"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {syncOpen && (
        <SyncStationStatusModal
          chambers={chambers}
          activeChamberName={selectedChamber?.name ?? ""}
          saving={syncSaving}
          error={syncError}
          onSync={(batches) => void handleSyncBatches(batches)}
          onClose={() => setSyncOpen(false)}
        />
      )}
    </div>
  );
}
