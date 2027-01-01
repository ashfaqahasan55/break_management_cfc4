"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, RefreshCw, Search, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { addDaysISO, formatLondonTime } from "@/lib/london-time";
import {
  compareStrings,
  compareTimestamps,
  formatDateWithDay,
  toggleSort,
  type SortDirection,
  type SortState,
} from "@/lib/sort-utils";
import {
  fetchBreakHistory,
  fetchLatestShiftDate,
  type BreakHistoryRecord,
  type HistoryBreakItem,
} from "@/lib/break-history";
import { SortableHeader } from "./SortableHeader";
import type { Chamber } from "@/lib/types";

type RangePreset = "last_shift" | "7d" | "14d" | "30d";
type HistorySortKey = "date" | "day" | "username" | "chamber" | "station" | "b1" | "b2";

function renderBreakSummary(b: HistoryBreakItem | null) {
  if (!b) return <span className="text-slate-400">—</span>;
  const actualMins =
    b.startedAt && b.returnedAt
      ? Math.round(
          (new Date(b.returnedAt).getTime() - new Date(b.startedAt).getTime()) / 60_000
        )
      : null;
  const isOver = actualMins !== null && actualMins > b.minutes + 2;
  const isOpen = Boolean(b.startedAt && !b.returnedAt);

  return (
    <div className="space-y-0.5 text-xs">
      <div className="flex items-center gap-1.5">
        <span className="font-mono font-semibold text-slate-900">
          {formatLondonTime(b.startsAt)}
        </span>
        <span className="text-[11px] text-slate-500">{b.minutes}m</span>
      </div>
      {b.startedAt ? (
        <div className="flex flex-wrap items-center gap-1 font-mono text-[11px]">
          <span className={isOpen ? "font-semibold text-amber-700" : "text-slate-600"}>
            {formatLondonTime(b.startedAt)}–{b.returnedAt ? formatLondonTime(b.returnedAt) : "open"}
          </span>
          {actualMins !== null && (
            <span
              className={`rounded px-1 py-0.5 text-[10px] font-semibold ${
                isOver ? "bg-rose-100 text-rose-800" : "bg-emerald-50 text-emerald-800"
              }`}
            >
              {actualMins}m
            </span>
          )}
        </div>
      ) : (
        <div className="text-[10px] text-slate-400">Not scanned</div>
      )}
    </div>
  );
}

function formatBreakForCsv(b: HistoryBreakItem | null): string {
  if (!b) return "";
  const sched = formatLondonTime(b.startsAt);
  if (!b.startedAt) return `${sched} (${b.minutes}m, not scanned)`;
  const out = formatLondonTime(b.startedAt);
  const back = b.returnedAt ? formatLondonTime(b.returnedAt) : "open";
  const mins =
    b.returnedAt
      ? Math.round((new Date(b.returnedAt).getTime() - new Date(b.startedAt).getTime()) / 60_000)
      : null;
  return `${sched} (${b.minutes}m) | ${out}-${back}${mins !== null ? ` (${mins}m)` : ""}`;
}

export function BreakHistoryPanel({
  chambers,
  selectedChamberId,
  currentShiftDate,
  initialStaffFilter = "",
}: {
  chambers: Chamber[];
  selectedChamberId: string;
  currentShiftDate: string;
  initialStaffFilter?: string;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [rangePreset, setRangePreset] = useState<RangePreset>("30d");
  const [chamberFilter, setChamberFilter] = useState<string>(selectedChamberId || "all");
  const [staffSearch, setStaffSearch] = useState(initialStaffFilter);
  const [sort, setSort] = useState<SortState<HistorySortKey>>({
    key: "date",
    dir: "desc",
  });

  const [records, setRecords] = useState<BreakHistoryRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rangeLabel, setRangeLabel] = useState("");

  useEffect(() => {
    if (initialStaffFilter) setStaffSearch(initialStaffFilter);
  }, [initialStaffFilter]);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);

    let fromDate = addDaysISO(currentShiftDate, -29);
    let toDate = currentShiftDate;

    if (rangePreset === "last_shift") {
      const latest = await fetchLatestShiftDate(supabase, currentShiftDate);
      if (latest.error) {
        setError(latest.error);
        setLoading(false);
        return;
      }
      if (!latest.date) {
        setRecords([]);
        setRangeLabel("No shifts found");
        setLoading(false);
        return;
      }
      fromDate = latest.date;
      toDate = latest.date;
    } else if (rangePreset === "7d") {
      fromDate = addDaysISO(currentShiftDate, -6);
    } else if (rangePreset === "14d") {
      fromDate = addDaysISO(currentShiftDate, -13);
    }

    setRangeLabel(
      fromDate === toDate
        ? formatDateWithDay(fromDate)
        : `${formatDateWithDay(fromDate)} → ${formatDateWithDay(toDate)}`
    );

    const res = await fetchBreakHistory(supabase, {
      fromDate,
      toDate,
      chambers,
      chamberId: chamberFilter === "all" ? null : chamberFilter,
    });

    if (res.error) {
      setError(res.error);
      setRecords([]);
    } else {
      setRecords(res.records);
    }
    setLoading(false);
  }, [supabase, rangePreset, currentShiftDate, chambers, chamberFilter]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  function handleSort(key: HistorySortKey, defaultDir: SortDirection = "asc") {
    setSort((prev) => toggleSort(prev, key, defaultDir));
  }

  const filteredAndSorted = useMemo(() => {
    const q = staffSearch.trim().toLowerCase();
    const filtered = q
      ? records.filter(
          (r) =>
            r.username.toLowerCase().includes(q) ||
            (r.displayName ?? "").toLowerCase().includes(q) ||
            (r.station ?? "").toLowerCase().includes(q) ||
            (r.newStation ?? "").toLowerCase().includes(q)
        )
      : records;

    return [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (sort.key) {
        case "date":
          cmp = compareStrings(a.shiftDate, b.shiftDate, sort.dir);
          break;
        case "day": {
          const monFirst = (d: number) => (d === 0 ? 7 : d);
          cmp =
            sort.dir === "asc"
              ? monFirst(a.dayIndex) - monFirst(b.dayIndex)
              : monFirst(b.dayIndex) - monFirst(a.dayIndex);
          break;
        }
        case "username":
          cmp = compareStrings(a.username, b.username, sort.dir);
          break;
        case "chamber":
          cmp = compareStrings(a.chamberName, b.chamberName, sort.dir);
          break;
        case "station":
          cmp = compareStrings(a.newStation ?? a.station, b.newStation ?? b.station, sort.dir);
          break;
        case "b1":
          cmp = compareTimestamps(a.firstBreak?.startsAt, b.firstBreak?.startsAt, sort.dir);
          break;
        case "b2":
          cmp = compareTimestamps(a.secondBreak?.startsAt, b.secondBreak?.startsAt, sort.dir);
          break;
      }
      if (cmp !== 0) return cmp;
      const dateCmp = compareStrings(a.shiftDate, b.shiftDate, "desc");
      if (dateCmp !== 0) return dateCmp;
      return compareStrings(a.username, b.username, "asc");
    });
  }, [records, staffSearch, sort]);

  function handleExportCsv() {
    const headers = [
      "DD Date",
      "Day",
      "Username",
      "Display Name",
      "Chamber",
      "Station",
      "1st Break",
      "2nd Break",
    ];
    const escapeCell = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const rows = filteredAndSorted.map((r) => [
      r.shiftDate,
      r.dayLong,
      r.username,
      r.displayName ?? "",
      r.chamberName,
      r.newStation && r.newStation !== r.station
        ? `${r.station ?? ""} -> ${r.newStation}`
        : r.station ?? "",
      formatBreakForCsv(r.firstBreak),
      formatBreakForCsv(r.secondBreak),
    ]);
    const csv = [headers, ...rows].map((row) => row.map(escapeCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `break-history-${rangePreset}-${currentShiftDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">Break History</h2>
            <p className="text-xs text-slate-500">
              {rangeLabel ? `${rangeLabel} · ` : ""}
              {filteredAndSorted.length} record{filteredAndSorted.length === 1 ? "" : "s"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadHistory}
              disabled={loading}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredAndSorted.length === 0}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={staffSearch}
              onChange={(e) => setStaffSearch(e.target.value)}
              placeholder="Search username, name, or station…"
              className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white pl-9 pr-8 text-xs focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
            />
            {staffSearch && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setStaffSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <select
            aria-label="Chamber filter"
            value={chamberFilter}
            onChange={(e) => setChamberFilter(e.target.value)}
            className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
          >
            <option value="all">All chambers</option>
            {chambers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1">
            {(
              [
                { id: "last_shift", label: "Last shift" },
                { id: "7d", label: "7d" },
                { id: "14d", label: "14d" },
                { id: "30d", label: "1 mo" },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setRangePreset(p.id)}
                className={`min-h-[38px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                  rangePreset === p.id
                    ? "bg-slate-900 text-white"
                    : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-900"
        >
          {error}
        </div>
      )}

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {loading ? (
          <div className="p-10 text-center text-sm text-slate-500">Loading break history…</div>
        ) : filteredAndSorted.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No break history records found for the selected range and chamber.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs">
                <tr>
                  <SortableHeader label="Date" sortKey="date" sort={sort} onSort={handleSort} defaultDir="desc" />
                  <SortableHeader label="Day" sortKey="day" sort={sort} onSort={handleSort} />
                  <SortableHeader label="Username" sortKey="username" sort={sort} onSort={handleSort} />
                  <SortableHeader label="Chamber" sortKey="chamber" sort={sort} onSort={handleSort} />
                  <SortableHeader label="Station" sortKey="station" sort={sort} onSort={handleSort} />
                  <SortableHeader label="1st Break" sortKey="b1" sort={sort} onSort={handleSort} />
                  <SortableHeader label="2nd Break" sortKey="b2" sort={sort} onSort={handleSort} />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredAndSorted.map((r) => {
                  const isChill = r.chamberName.toLowerCase().includes("chill");
                  return (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs font-semibold text-slate-900">
                        {r.shiftDate}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <span className="inline-flex rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                          {r.dayShort}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          onClick={() => setStaffSearch(r.username)}
                          title={`Filter to ${r.username}`}
                          className="font-mono text-xs font-bold text-slate-900 hover:text-indigo-700 hover:underline"
                        >
                          {r.username}
                        </button>
                        {r.displayName && (
                          <div className="text-[11px] text-slate-500">{r.displayName}</div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            isChill
                              ? "bg-sky-100 text-sky-800"
                              : "bg-amber-100 text-amber-900"
                          }`}
                        >
                          {r.chamberName}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-slate-700">
                        {r.newStation && r.newStation !== r.station ? (
                          <span>
                            <span className="text-slate-400">{r.station ?? "—"}</span>
                            <span className="mx-1 text-slate-400">→</span>
                            <strong className="text-indigo-700">{r.newStation}</strong>
                          </span>
                        ) : (
                          r.station ?? "—"
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">{renderBreakSummary(r.firstBreak)}</td>
                      <td className="whitespace-nowrap px-3 py-2.5">{renderBreakSummary(r.secondBreak)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
