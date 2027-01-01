"use client";

import { useEffect, useMemo, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { addDaysISO, formatLondonTime } from "@/lib/london-time";
import { formatDateWithDay } from "@/lib/sort-utils";
import {
  fetchBreakHistory,
  type BreakHistoryRecord,
  type HistoryBreakItem,
} from "@/lib/break-history";
import type { Chamber } from "@/lib/types";

function renderBreakTime(b: HistoryBreakItem | null) {
  if (!b) return <span className="text-slate-400">—</span>;
  const actualMins =
    b.startedAt && b.returnedAt
      ? Math.round(
          (new Date(b.returnedAt).getTime() - new Date(b.startedAt).getTime()) /
            60_000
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

export function StaffBreakHistoryModal({
  employeeId,
  username,
  displayName,
  chambers,
  currentShiftDate,
  defaultChamberId,
  onClose,
}: {
  employeeId: string;
  username: string;
  displayName?: string | null;
  chambers: Chamber[];
  currentShiftDate: string;
  defaultChamberId?: string;
  onClose: () => void;
}) {
  const supabase = useMemo(() => createClient(), []);
  // Default to "all" so you immediately see both Ambient and Chill nights
  const [chamberFilter, setChamberFilter] = useState<string>("all");
  const [days, setDays] = useState<7 | 14 | 30>(30);
  const [records, setRecords] = useState<BreakHistoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const fromDate = useMemo(
    () => addDaysISO(currentShiftDate, -(days - 1)),
    [currentShiftDate, days]
  );

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      const result = await fetchBreakHistory(supabase, {
        fromDate,
        toDate: currentShiftDate,
        chambers,
        employeeId,
        chamberId: chamberFilter === "all" ? null : chamberFilter,
      });
      if (cancelled) return;
      if (result.error) {
        setError(result.error);
        setRecords([]);
      } else {
        setRecords(result.records);
      }
      setLoading(false);
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [supabase, fromDate, currentShiftDate, chambers, employeeId, chamberFilter, reloadKey]);

  const chamberCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of records) {
      counts.set(r.chamberId, (counts.get(r.chamberId) ?? 0) + 1);
    }
    return counts;
  }, [records]);

  const selectedChamberName =
    chamberFilter === "all"
      ? "All chambers"
      : chambers.find((c) => c.id === chamberFilter)?.name ?? "Chamber";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Break history for ${username}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[86vh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-mono text-lg font-bold text-slate-900">{username}</h2>
              {displayName && (
                <span className="text-sm font-medium text-slate-500">{displayName}</span>
              )}
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                Last {days} days · {records.length} shift{records.length === 1 ? "" : "s"}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              {formatDateWithDay(fromDate)} → {formatDateWithDay(currentShiftDate)} ·{" "}
              {selectedChamberName}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close break history"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Simple filters: Chamber (Ambient / Chill / All) + Range */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-5 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setChamberFilter("all")}
              className={`min-h-[32px] rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                chamberFilter === "all"
                  ? "bg-slate-900 text-white"
                  : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              All chambers
            </button>
            {chambers.map((c) => {
              const active = chamberFilter === c.id;
              const isCurrent = defaultChamberId === c.id;
              const count = chamberCounts.get(c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setChamberFilter(c.id)}
                  className={`min-h-[32px] rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                    active
                      ? "bg-slate-900 text-white"
                      : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {c.name}
                  {isCurrent && chamberFilter === "all" ? " ·" : ""}
                  {chamberFilter === "all" && count ? ` (${count})` : ""}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5">
            {([7, 14, 30] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={`min-h-[32px] rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                  days === d
                    ? "bg-indigo-700 text-white"
                    : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                }`}
              >
                {d === 30 ? "1 mo" : `${d}d`}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setReloadKey((k) => k + 1)}
              disabled={loading}
              aria-label="Refresh break history"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {error ? (
            <div className="m-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
              {error}
            </div>
          ) : loading ? (
            <div className="py-12 text-center text-sm text-slate-500">
              Loading last {days} days of breaks…
            </div>
          ) : records.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500">
              No shifts found for <strong className="font-mono">{username}</strong> in the last{" "}
              {days} days ({selectedChamberName}).
            </div>
          ) : (
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="sticky top-0 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-3 py-2.5">Day</th>
                  <th className="px-3 py-2.5">Chamber</th>
                  <th className="px-3 py-2.5">Station</th>
                  <th className="px-3 py-2.5">1st Break</th>
                  <th className="px-3 py-2.5">2nd Break</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {records.map((r) => {
                  const isChill = r.chamberName.toLowerCase().includes("chill");
                  return (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs font-semibold text-slate-900">
                        {r.shiftDate}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <span className="inline-flex rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                          {r.dayShort}
                        </span>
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
                      <td className="whitespace-nowrap px-3 py-2.5">
                        {renderBreakTime(r.firstBreak)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        {renderBreakTime(r.secondBreak)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
