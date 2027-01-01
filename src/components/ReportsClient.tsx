"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Search,
  ShieldCheck,
  Timer,
  Users,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { addDaysISO, formatLondonTime } from "@/lib/london-time";
import {
  fetchBreakHistory,
  fetchLatestShiftDate,
  type BreakHistoryRecord,
  type HistoryBreakItem,
} from "@/lib/break-history";
import { downloadCsv, formatLondonDateKey, formatLondonDateTime } from "@/lib/reports";
import {
  compareNumbers,
  compareStrings,
  compareTimestamps,
  formatDateWithDay,
  toggleSort,
  type SortDirection,
  type SortState,
} from "@/lib/sort-utils";
import { SortableHeader } from "./SortableHeader";
import type { Chamber } from "@/lib/types";

type TabId = "breaks" | "hourly";
type RangePreset = "last_shift" | "7d" | "14d" | "30d";
type ShiftChamberSortKey =
  | "shift_date"
  | "chamber"
  | "staff"
  | "taken"
  | "planned_mins"
  | "actual_mins"
  | "variance"
  | "avg_mins"
  | "overruns";
type HourlySortKey =
  | "hour"
  | "shift_date"
  | "chamber"
  | "group"
  | "picking"
  | "on_break"
  | "toilet"
  | "total_present"
  | "status";

export interface HourlyRow {
  id: string;
  shift_date: string | null;
  chamber_id: string;
  chamber_name: string;
  hour_at: string;
  staff_group: string;
  counts: {
    picking: number;
    on_break: number;
    toilet: number;
    total_present: number;
  };
  confirmed_at: string | null;
  confirmed_by_name: string | null;
}

interface BreakAggregate {
  key: string;
  label: string;
  shiftDate?: string;
  chamberId: string;
  chamberName: string;
  staffCount: number;
  plannedCount: number;
  takenCount: number;
  openCount: number;
  notScannedCount: number;
  plannedMinsTotal: number;
  takenPlannedMins: number;
  actualMinsTotal: number;
  overrunCount: number;
}

function formatMinutes(totalMins: number): string {
  const abs = Math.abs(Math.round(totalMins));
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  const sign = totalMins < 0 ? "-" : "";
  if (h === 0) return `${sign}${m}m`;
  if (m === 0) return `${sign}${h}h`;
  return `${sign}${h}h ${m}m`;
}

function addBreakToAgg(agg: BreakAggregate, b: HistoryBreakItem | null) {
  if (!b) return;
  agg.plannedCount += 1;
  agg.plannedMinsTotal += b.minutes;

  if (b.startedAt && b.returnedAt) {
    const actualMins = Math.max(
      0,
      Math.round(
        (new Date(b.returnedAt).getTime() - new Date(b.startedAt).getTime()) / 60_000
      )
    );
    agg.takenCount += 1;
    agg.takenPlannedMins += b.minutes;
    agg.actualMinsTotal += actualMins;
    if (actualMins > b.minutes + 2) {
      agg.overrunCount += 1;
    }
  } else if (b.startedAt && !b.returnedAt) {
    agg.openCount += 1;
  } else {
    agg.notScannedCount += 1;
  }
}

function createEmptyAgg(
  key: string,
  label: string,
  chamberId: string,
  chamberName: string,
  shiftDate?: string
): BreakAggregate {
  return {
    key,
    label,
    shiftDate,
    chamberId,
    chamberName,
    staffCount: 0,
    plannedCount: 0,
    takenCount: 0,
    openCount: 0,
    notScannedCount: 0,
    plannedMinsTotal: 0,
    takenPlannedMins: 0,
    actualMinsTotal: 0,
    overrunCount: 0,
  };
}

export function ReportsClient({
  chambers,
  currentShiftDate,
  initialHourly,
}: {
  chambers: Chamber[];
  currentShiftDate: string;
  initialHourly: HourlyRow[];
}) {
  const supabase = useMemo(() => createClient(), []);
  const [tab, setTab] = useState<TabId>("breaks");

  // Break Summary state
  const [rangePreset, setRangePreset] = useState<RangePreset>("7d");
  const [chamberFilter, setChamberFilter] = useState<string>("all");
  const [records, setRecords] = useState<BreakHistoryRecord[]>([]);
  const [loadingBreaks, setLoadingBreaks] = useState(true);
  const [breaksError, setBreaksError] = useState<string | null>(null);
  const [rangeLabel, setRangeLabel] = useState("");
  const [shiftChamberSort, setShiftChamberSort] = useState<SortState<ShiftChamberSortKey>>({
    key: "shift_date",
    dir: "desc",
  });

  // Hourly Snapshots state
  const [hourlyChamberFilter, setHourlyChamberFilter] = useState<string>("all");
  const [hourlyGroupFilter, setHourlyGroupFilter] = useState<string>("all");
  const [hourlyStatusFilter, setHourlyStatusFilter] = useState<string>("all");
  const [hourlySearch, setHourlySearch] = useState("");
  const [hourlySort, setHourlySort] = useState<SortState<HourlySortKey>>({
    key: "hour",
    dir: "desc",
  });

  const todayKey = formatLondonDateKey(new Date().toISOString());

  const loadBreakSummary = useCallback(async () => {
    setLoadingBreaks(true);
    setBreaksError(null);

    try {
      let fromDate = addDaysISO(currentShiftDate, -6);
      let toDate = currentShiftDate;

      if (rangePreset === "last_shift") {
        const latest = await fetchLatestShiftDate(supabase, currentShiftDate);
        if (latest.error) {
          setBreaksError(latest.error);
          setRecords([]);
          return;
        }
        if (!latest.date) {
          setRecords([]);
          setRangeLabel("No shifts found");
          return;
        }
        fromDate = latest.date;
        toDate = latest.date;
        setRangeLabel(formatDateWithDay(latest.date));
      } else {
        const days = rangePreset === "7d" ? 7 : rangePreset === "14d" ? 14 : 30;
        fromDate = addDaysISO(currentShiftDate, -(days - 1));
        toDate = currentShiftDate;
        setRangeLabel(`${formatDateWithDay(fromDate)} – ${formatDateWithDay(toDate)}`);
      }

      const res = await fetchBreakHistory(supabase, {
        fromDate,
        toDate,
        chambers,
        chamberId: chamberFilter === "all" ? null : chamberFilter,
      });

      if (res.error) {
        setBreaksError(res.error);
        setRecords([]);
      } else {
        setRecords(res.records);
      }
    } finally {
      setLoadingBreaks(false);
    }
  }, [supabase, currentShiftDate, rangePreset, chamberFilter, chambers]);

  useEffect(() => {
    void loadBreakSummary();
  }, [loadBreakSummary]);

  // Overall totals & chamber / shift-chamber aggregates
  const { overall, byChamber, byShiftChamber } = useMemo(() => {
    const overallAgg = createEmptyAgg("all", "All Chambers", "all", "All Chambers");
    const chamberMap = new Map<string, BreakAggregate>();
    const shiftChamberMap = new Map<string, BreakAggregate>();

    for (const r of records) {
      overallAgg.staffCount += 1;
      addBreakToAgg(overallAgg, r.firstBreak);
      addBreakToAgg(overallAgg, r.secondBreak);

      let cAgg = chamberMap.get(r.chamberId);
      if (!cAgg) {
        cAgg = createEmptyAgg(r.chamberId, r.chamberName, r.chamberId, r.chamberName);
        chamberMap.set(r.chamberId, cAgg);
      }
      cAgg.staffCount += 1;
      addBreakToAgg(cAgg, r.firstBreak);
      addBreakToAgg(cAgg, r.secondBreak);

      const scKey = `${r.shiftDate}::${r.chamberId}`;
      let scAgg = shiftChamberMap.get(scKey);
      if (!scAgg) {
        scAgg = createEmptyAgg(
          scKey,
          r.chamberName,
          r.chamberId,
          r.chamberName,
          r.shiftDate
        );
        shiftChamberMap.set(scKey, scAgg);
      }
      scAgg.staffCount += 1;
      addBreakToAgg(scAgg, r.firstBreak);
      addBreakToAgg(scAgg, r.secondBreak);
    }

    const chambersList = Array.from(chamberMap.values()).sort((a, b) =>
      a.chamberName.localeCompare(b.chamberName)
    );

    const scList = Array.from(shiftChamberMap.values()).sort((a, b) => {
      let cmp = 0;
      const aVar = a.actualMinsTotal - a.takenPlannedMins;
      const bVar = b.actualMinsTotal - b.takenPlannedMins;
      const aAvg = a.takenCount > 0 ? a.actualMinsTotal / a.takenCount : 0;
      const bAvg = b.takenCount > 0 ? b.actualMinsTotal / b.takenCount : 0;
      switch (shiftChamberSort.key) {
        case "shift_date":
          cmp = compareStrings(a.shiftDate, b.shiftDate, shiftChamberSort.dir);
          break;
        case "chamber":
          cmp = compareStrings(a.chamberName, b.chamberName, shiftChamberSort.dir);
          break;
        case "staff":
          cmp = compareNumbers(a.staffCount, b.staffCount, shiftChamberSort.dir);
          break;
        case "taken":
          cmp = compareNumbers(a.takenCount, b.takenCount, shiftChamberSort.dir);
          break;
        case "planned_mins":
          cmp = compareNumbers(a.plannedMinsTotal, b.plannedMinsTotal, shiftChamberSort.dir);
          break;
        case "actual_mins":
          cmp = compareNumbers(a.actualMinsTotal, b.actualMinsTotal, shiftChamberSort.dir);
          break;
        case "variance":
          cmp = compareNumbers(aVar, bVar, shiftChamberSort.dir);
          break;
        case "avg_mins":
          cmp = compareNumbers(aAvg, bAvg, shiftChamberSort.dir);
          break;
        case "overruns":
          cmp = compareNumbers(a.overrunCount, b.overrunCount, shiftChamberSort.dir);
          break;
      }
      return cmp !== 0
        ? cmp
        : compareStrings(a.shiftDate, b.shiftDate, "desc") ||
            a.chamberName.localeCompare(b.chamberName);
    });

    return { overall: overallAgg, byChamber: chambersList, byShiftChamber: scList };
  }, [records, shiftChamberSort]);

  // Filtered hourly snapshots
  const filteredHourly = useMemo(() => {
    const q = hourlySearch.trim().toLowerCase();
    const list = initialHourly.filter((h) => {
      if (hourlyChamberFilter !== "all" && h.chamber_id !== hourlyChamberFilter) return false;
      if (hourlyGroupFilter !== "all" && h.staff_group !== hourlyGroupFilter) return false;
      if (hourlyStatusFilter === "confirmed" && !h.confirmed_at) return false;
      if (hourlyStatusFilter === "unconfirmed" && h.confirmed_at) return false;
      if (!q) return true;
      return (
        h.chamber_name.toLowerCase().includes(q) ||
        (h.shift_date ?? "").toLowerCase().includes(q) ||
        (h.confirmed_by_name ?? "").toLowerCase().includes(q) ||
        h.staff_group.toLowerCase().includes(q) ||
        formatLondonDateTime(h.hour_at).toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      let cmp = 0;
      switch (hourlySort.key) {
        case "hour":
          cmp = compareTimestamps(a.hour_at, b.hour_at, hourlySort.dir);
          break;
        case "shift_date":
          cmp = compareStrings(a.shift_date, b.shift_date, hourlySort.dir);
          break;
        case "chamber":
          cmp = compareStrings(a.chamber_name, b.chamber_name, hourlySort.dir);
          break;
        case "group":
          cmp = compareStrings(a.staff_group, b.staff_group, hourlySort.dir);
          break;
        case "picking":
          cmp = compareNumbers(a.counts.picking, b.counts.picking, hourlySort.dir);
          break;
        case "on_break":
          cmp = compareNumbers(a.counts.on_break, b.counts.on_break, hourlySort.dir);
          break;
        case "toilet":
          cmp = compareNumbers(a.counts.toilet, b.counts.toilet, hourlySort.dir);
          break;
        case "total_present":
          cmp = compareNumbers(
            a.counts.total_present,
            b.counts.total_present,
            hourlySort.dir
          );
          break;
        case "status":
          cmp = compareStrings(
            a.confirmed_at ? "Confirmed" : "Unconfirmed",
            b.confirmed_at ? "Confirmed" : "Unconfirmed",
            hourlySort.dir
          );
          break;
      }
      return cmp !== 0 ? cmp : compareTimestamps(a.hour_at, b.hour_at, "desc");
    });
  }, [
    initialHourly,
    hourlyChamberFilter,
    hourlyGroupFilter,
    hourlyStatusFilter,
    hourlySearch,
    hourlySort,
  ]);

  const hourlyAverages = useMemo(() => {
    if (filteredHourly.length === 0) return null;
    const n = filteredHourly.length;
    const sum = filteredHourly.reduce(
      (acc, h) => ({
        picking: acc.picking + h.counts.picking,
        on_break: acc.on_break + h.counts.on_break,
        toilet: acc.toilet + h.counts.toilet,
        total: acc.total + h.counts.total_present,
      }),
      { picking: 0, on_break: 0, toilet: 0, total: 0 }
    );
    return {
      picking: (sum.picking / n).toFixed(1),
      on_break: (sum.on_break / n).toFixed(1),
      toilet: (sum.toilet / n).toFixed(1),
      total: (sum.total / n).toFixed(1),
    };
  }, [filteredHourly]);

  function handleShiftChamberSort(
    key: ShiftChamberSortKey,
    defaultDir: SortDirection = "asc"
  ) {
    setShiftChamberSort((prev) => toggleSort(prev, key, defaultDir));
  }

  function handleHourlySort(key: HourlySortKey, defaultDir: SortDirection = "asc") {
    setHourlySort((prev) => toggleSort(prev, key, defaultDir));
  }

  function handleExportBreaksCsv() {
    downloadCsv(
      `break-summary-by-chamber-${todayKey || "export"}.csv`,
      [
        "Shift Date (DD)",
        "Chamber",
        "Staff Shifts",
        "Breaks Planned",
        "Breaks Taken",
        "In Progress",
        "Not Scanned",
        "Planned Total (mins)",
        "Actual Total (mins)",
        "Variance vs Planned Taken (mins)",
        "Avg Break (mins)",
        "Overruns (> +2m)",
      ],
      byShiftChamber.map((row) => [
        row.shiftDate ?? "",
        row.chamberName,
        row.staffCount,
        row.plannedCount,
        row.takenCount,
        row.openCount,
        row.notScannedCount,
        row.plannedMinsTotal,
        row.actualMinsTotal,
        row.takenCount > 0 ? row.actualMinsTotal - row.takenPlannedMins : "",
        row.takenCount > 0 ? (row.actualMinsTotal / row.takenCount).toFixed(1) : "",
        row.overrunCount,
      ])
    );
  }

  function handleExportHourlyCsv() {
    downloadCsv(
      `hourly-headcounts-${todayKey || "export"}.csv`,
      [
        "Date & Hour (London)",
        "Shift Date (DD)",
        "Chamber",
        "Group",
        "Picking",
        "On Break",
        "Toilet",
        "Total Present",
        "Status",
        "Confirmed By",
        "Confirmed At",
      ],
      filteredHourly.map((h) => [
        formatLondonDateTime(h.hour_at),
        h.shift_date ?? "",
        h.chamber_name,
        h.staff_group === "main" ? "Main" : "Infill",
        h.counts.picking,
        h.counts.on_break,
        h.counts.toilet,
        h.counts.total_present,
        h.confirmed_at ? "Confirmed" : "Unconfirmed",
        h.confirmed_by_name ?? "",
        h.confirmed_at ? formatLondonDateTime(h.confirmed_at) : "",
      ])
    );
  }

  const overallVariance =
    overall.takenCount > 0 ? overall.actualMinsTotal - overall.takenPlannedMins : 0;
  const overallAvgBreak =
    overall.takenCount > 0 ? (overall.actualMinsTotal / overall.takenCount).toFixed(1) : "—";

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white shadow-xs">
            <BarChart3 className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Reports</h1>
            <p className="text-sm text-slate-600">
              Break time totals per chamber and hourly headcount snapshots.
            </p>
          </div>
        </div>

        <div className="inline-flex items-center gap-1.5 self-start rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 sm:self-auto">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
          <span>No per-person toilet data reported</span>
        </div>
      </div>

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Reports sections"
        className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xs w-fit"
      >
        {(
          [
            { id: "breaks", label: "Break Summary by Chamber", icon: Timer },
            {
              id: "hourly",
              label: "Hourly Headcounts",
              count: initialHourly.length,
              icon: FileSpreadsheet,
            },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.id)}
              className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg px-3.5 text-sm font-semibold transition-colors ${
                active
                  ? "bg-slate-900 text-white shadow-xs"
                  : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{t.label}</span>
              {"count" in t && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${
                    active ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {t.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: BREAK SUMMARY BY CHAMBER */}
      {tab === "breaks" && (
        <div className="space-y-5">
          {/* Filters */}
          <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "last_shift", label: "Last shift" },
                  { id: "7d", label: "Last 7 days" },
                  { id: "14d", label: "Last 14 days" },
                  { id: "30d", label: "Last 30 days" },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setRangePreset(p.id)}
                  className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                    rangePreset === p.id
                      ? "bg-slate-900 text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {p.label}
                </button>
              ))}
              {rangeLabel && (
                <span className="ml-2 text-xs text-slate-500">{rangeLabel}</span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter by chamber"
                value={chamberFilter}
                onChange={(e) => setChamberFilter(e.target.value)}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700"
              >
                <option value="all">All chambers</option>
                {chambers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => void loadBreakSummary()}
                disabled={loadingBreaks}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingBreaks ? "animate-spin" : ""}`} />
                <span>Refresh</span>
              </button>

              <button
                type="button"
                onClick={handleExportBreaksCsv}
                disabled={byShiftChamber.length === 0}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export CSV</span>
              </button>
            </div>
          </div>

          {breaksError && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-900"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{breaksError}</span>
            </div>
          )}

          {/* KPI Strip */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Staff Shifts</span>
                <Users className="h-4 w-4 text-slate-400" />
              </div>
              <div className="mt-2 text-2xl font-bold tracking-tight text-slate-900">
                {loadingBreaks ? "…" : overall.staffCount}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {overall.takenCount} of {overall.plannedCount} breaks taken
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Planned Break Time</span>
                <Clock className="h-4 w-4 text-slate-400" />
              </div>
              <div className="mt-2 text-2xl font-bold tracking-tight text-slate-900">
                {loadingBreaks ? "…" : formatMinutes(overall.plannedMinsTotal)}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {overall.plannedMinsTotal} total minutes scheduled
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Actual Break Time</span>
                <Timer className="h-4 w-4 text-slate-400" />
              </div>
              <div className="mt-2 text-2xl font-bold tracking-tight text-slate-900">
                {loadingBreaks ? "…" : formatMinutes(overall.actualMinsTotal)}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                Avg {overallAvgBreak}m per completed break
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Overruns (&gt; +2m)</span>
                <AlertTriangle className="h-4 w-4 text-slate-400" />
              </div>
              <div
                className={`mt-2 text-2xl font-bold tracking-tight ${
                  overall.overrunCount > 0 ? "text-rose-700" : "text-emerald-700"
                }`}
              >
                {loadingBreaks ? "…" : overall.overrunCount}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {overall.takenCount > 0
                  ? `${overallVariance >= 0 ? "+" : ""}${overallVariance}m net variance`
                  : "No completed scans yet"}
              </div>
            </div>
          </div>

          {/* Totals by Chamber */}
          <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-bold text-slate-900">Totals by Chamber</h2>
              <p className="text-xs text-slate-500">
                Combined planned vs actual break time for the selected period
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Chamber</th>
                    <th className="px-3 py-3 text-right">Staff Shifts</th>
                    <th className="px-3 py-3 text-right">Planned</th>
                    <th className="px-3 py-3 text-right">Taken</th>
                    <th className="px-3 py-3 text-right">Not Scanned</th>
                    <th className="px-3 py-3 text-right">Planned Time</th>
                    <th className="px-3 py-3 text-right">Actual Time</th>
                    <th className="px-3 py-3 text-right">Variance</th>
                    <th className="px-3 py-3 text-right">Avg Break</th>
                    <th className="px-4 py-3 text-right">Overruns</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loadingBreaks ? (
                    <tr>
                      <td colSpan={10} className="px-4 py-8 text-center text-sm text-slate-500">
                        Loading break totals…
                      </td>
                    </tr>
                  ) : byChamber.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="px-4 py-8 text-center text-sm text-slate-500">
                        No break records found for this period.
                      </td>
                    </tr>
                  ) : (
                    byChamber.map((c) => {
                      const variance =
                        c.takenCount > 0 ? c.actualMinsTotal - c.takenPlannedMins : null;
                      const avg =
                        c.takenCount > 0 ? (c.actualMinsTotal / c.takenCount).toFixed(1) : "—";
                      return (
                        <tr key={c.key} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 font-semibold text-slate-900">
                            {c.chamberName}
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-xs text-slate-700">
                            {c.staffCount}
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-xs text-slate-700">
                            {c.plannedCount}
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-xs text-emerald-700 font-semibold">
                            {c.takenCount}
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-xs text-slate-500">
                            {c.notScannedCount}
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-xs text-slate-800">
                            {formatMinutes(c.plannedMinsTotal)}
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-xs font-bold text-slate-900">
                            {formatMinutes(c.actualMinsTotal)}
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-xs">
                            {variance === null ? (
                              <span className="text-slate-400">—</span>
                            ) : (
                              <span
                                className={
                                  variance > 0
                                    ? "font-semibold text-rose-700"
                                    : "font-semibold text-emerald-700"
                                }
                              >
                                {variance > 0 ? "+" : ""}
                                {variance}m
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-xs text-slate-700">
                            {avg === "—" ? "—" : `${avg}m`}
                          </td>
                          <td className="px-4 py-3 text-right">
                            {c.overrunCount > 0 ? (
                              <span className="inline-flex rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                                {c.overrunCount}
                              </span>
                            ) : (
                              <span className="text-xs text-slate-400">0</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Breakdown by Shift & Chamber */}
          <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-bold text-slate-900">Breakdown by Shift &amp; Chamber</h2>
              <p className="text-xs text-slate-500">
                Night-by-night breakdown of break times and overruns
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                  <tr>
                    <SortableHeader
                      label="Shift (DD)"
                      sortKey="shift_date"
                      sort={shiftChamberSort}
                      onSort={handleShiftChamberSort}
                      defaultDir="desc"
                    />
                    <SortableHeader
                      label="Chamber"
                      sortKey="chamber"
                      sort={shiftChamberSort}
                      onSort={handleShiftChamberSort}
                    />
                    <SortableHeader
                      label="Staff"
                      sortKey="staff"
                      sort={shiftChamberSort}
                      onSort={handleShiftChamberSort}
                      align="right"
                    />
                    <SortableHeader
                      label="Taken / Planned"
                      sortKey="taken"
                      sort={shiftChamberSort}
                      onSort={handleShiftChamberSort}
                      align="right"
                    />
                    <SortableHeader
                      label="Planned Time"
                      sortKey="planned_mins"
                      sort={shiftChamberSort}
                      onSort={handleShiftChamberSort}
                      align="right"
                    />
                    <SortableHeader
                      label="Actual Time"
                      sortKey="actual_mins"
                      sort={shiftChamberSort}
                      onSort={handleShiftChamberSort}
                      align="right"
                    />
                    <SortableHeader
                      label="Variance"
                      sortKey="variance"
                      sort={shiftChamberSort}
                      onSort={handleShiftChamberSort}
                      align="right"
                    />
                    <SortableHeader
                      label="Avg Break"
                      sortKey="avg_mins"
                      sort={shiftChamberSort}
                      onSort={handleShiftChamberSort}
                      align="right"
                    />
                    <SortableHeader
                      label="Overruns"
                      sortKey="overruns"
                      sort={shiftChamberSort}
                      onSort={handleShiftChamberSort}
                      align="right"
                    />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loadingBreaks ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-8 text-center text-sm text-slate-500">
                        Loading shift breakdown…
                      </td>
                    </tr>
                  ) : byShiftChamber.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-8 text-center text-sm text-slate-500">
                        No shift data found for this period.
                      </td>
                    </tr>
                  ) : (
                    byShiftChamber.map((row) => {
                      const variance =
                        row.takenCount > 0 ? row.actualMinsTotal - row.takenPlannedMins : null;
                      const avg =
                        row.takenCount > 0
                          ? (row.actualMinsTotal / row.takenCount).toFixed(1)
                          : "—";
                      return (
                        <tr key={row.key} className="hover:bg-slate-50/70">
                          <td className="whitespace-nowrap px-3 py-2.5 text-xs font-semibold text-slate-900">
                            {row.shiftDate ? formatDateWithDay(row.shiftDate) : "—"}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-xs font-medium text-slate-800">
                            {row.chamberName}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-xs text-slate-700">
                            {row.staffCount}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-xs text-slate-700">
                            <span className="font-semibold text-emerald-700">
                              {row.takenCount}
                            </span>{" "}
                            / {row.plannedCount}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-xs text-slate-700">
                            {formatMinutes(row.plannedMinsTotal)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-xs font-bold text-slate-900">
                            {formatMinutes(row.actualMinsTotal)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-xs">
                            {variance === null ? (
                              <span className="text-slate-400">—</span>
                            ) : (
                              <span
                                className={
                                  variance > 0
                                    ? "font-semibold text-rose-700"
                                    : "font-semibold text-emerald-700"
                                }
                              >
                                {variance > 0 ? "+" : ""}
                                {variance}m
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-xs text-slate-700">
                            {avg === "—" ? "—" : `${avg}m`}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            {row.overrunCount > 0 ? (
                              <span className="inline-flex rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                                {row.overrunCount}
                              </span>
                            ) : (
                              <span className="text-xs text-slate-400">0</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: HOURLY HEADCOUNTS */}
      {tab === "hourly" && (
        <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="border-b border-slate-200 p-4 space-y-3">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="relative flex-1 max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={hourlySearch}
                  onChange={(e) => setHourlySearch(e.target.value)}
                  placeholder="Search date, chamber, or manager…"
                  className="min-h-[40px] w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm focus:border-slate-500 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Filter by chamber"
                  value={hourlyChamberFilter}
                  onChange={(e) => setHourlyChamberFilter(e.target.value)}
                  className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700"
                >
                  <option value="all">All chambers</option>
                  {chambers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter by group"
                  value={hourlyGroupFilter}
                  onChange={(e) => setHourlyGroupFilter(e.target.value)}
                  className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700"
                >
                  <option value="all">All groups</option>
                  <option value="main">Main</option>
                  <option value="infill">Infill</option>
                </select>

                <select
                  aria-label="Filter by confirmation status"
                  value={hourlyStatusFilter}
                  onChange={(e) => setHourlyStatusFilter(e.target.value)}
                  className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700"
                >
                  <option value="all">All statuses</option>
                  <option value="confirmed">Confirmed</option>
                  <option value="unconfirmed">Unconfirmed</option>
                </select>

                <button
                  type="button"
                  onClick={handleExportHourlyCsv}
                  disabled={filteredHourly.length === 0}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            {hourlyAverages && (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-xl bg-slate-50 px-3.5 py-2 text-xs text-slate-600">
                <span className="font-semibold text-slate-800">
                  Average across {filteredHourly.length} snapshot
                  {filteredHourly.length === 1 ? "" : "s"}:
                </span>
                <span>
                  Picking <strong className="text-slate-900">{hourlyAverages.picking}</strong>
                </span>
                <span>
                  On break <strong className="text-amber-700">{hourlyAverages.on_break}</strong>
                </span>
                <span>
                  Toilet <strong className="text-sky-700">{hourlyAverages.toilet}</strong>
                </span>
                <span>
                  Total present <strong className="text-slate-900">{hourlyAverages.total}</strong>
                </span>
              </div>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <SortableHeader
                    label="Date & Hour"
                    sortKey="hour"
                    sort={hourlySort}
                    onSort={handleHourlySort}
                    defaultDir="desc"
                  />
                  <SortableHeader
                    label="Shift (DD)"
                    sortKey="shift_date"
                    sort={hourlySort}
                    onSort={handleHourlySort}
                    defaultDir="desc"
                  />
                  <SortableHeader
                    label="Chamber"
                    sortKey="chamber"
                    sort={hourlySort}
                    onSort={handleHourlySort}
                  />
                  <SortableHeader
                    label="Group"
                    sortKey="group"
                    sort={hourlySort}
                    onSort={handleHourlySort}
                  />
                  <SortableHeader
                    label="Picking"
                    sortKey="picking"
                    sort={hourlySort}
                    onSort={handleHourlySort}
                    align="right"
                  />
                  <SortableHeader
                    label="On break"
                    sortKey="on_break"
                    sort={hourlySort}
                    onSort={handleHourlySort}
                    align="right"
                  />
                  <SortableHeader
                    label="Toilet"
                    sortKey="toilet"
                    sort={hourlySort}
                    onSort={handleHourlySort}
                    align="right"
                  />
                  <SortableHeader
                    label="Total"
                    sortKey="total_present"
                    sort={hourlySort}
                    onSort={handleHourlySort}
                    align="right"
                  />
                  <SortableHeader
                    label="Status"
                    sortKey="status"
                    sort={hourlySort}
                    onSort={handleHourlySort}
                  />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredHourly.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-10 text-center text-sm text-slate-500">
                      No hourly snapshots match your current filters.
                    </td>
                  </tr>
                ) : (
                  filteredHourly.map((h) => (
                    <tr key={h.id} className="hover:bg-slate-50/70">
                      <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs font-semibold text-slate-900">
                        {formatLondonDateTime(h.hour_at)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-600">
                        {h.shift_date ? formatDateWithDay(h.shift_date) : "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs font-semibold text-slate-800">
                        {h.chamber_name}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                            h.staff_group === "main"
                              ? "border-slate-200 bg-slate-100 text-slate-700"
                              : "border-indigo-200 bg-indigo-50 text-indigo-800"
                          }`}
                        >
                          {h.staff_group}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-xs text-slate-700">
                        {h.counts.picking}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-xs text-amber-700">
                        {h.counts.on_break}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-xs text-sky-700">
                        {h.counts.toilet}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-xs font-bold text-slate-900">
                        {h.counts.total_present}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                        {h.confirmed_at ? (
                          <div className="space-y-0.5">
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                              <CheckCircle2 className="h-3 w-3" />
                              Confirmed
                            </span>
                            <div className="text-[11px] text-slate-500">
                              {h.confirmed_by_name ? `${h.confirmed_by_name} · ` : ""}
                              {formatLondonTime(h.confirmed_at)}
                            </div>
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                            <Clock className="h-3 w-3" />
                            Unconfirmed
                          </span>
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
    </div>
  );
}
