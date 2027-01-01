"use client";

import { useMemo, useState } from "react";
import { BarChart3, CheckCircle2, Trash2, XCircle } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { formatLondonTime } from "@/lib/london-time";
import {
  compareNumbers,
  compareStrings,
  compareTimestamps,
  toggleSort,
  type SortDirection,
  type SortState,
} from "@/lib/sort-utils";
import { SortableHeader } from "./SortableHeader";

type EventSortKey = "time" | "type" | "reason";
type HourlySortKey =
  | "hour"
  | "group"
  | "picking"
  | "on_break"
  | "toilet"
  | "total_present"
  | "status";

interface EventRow {
  id: string;
  type: string;
  reason: string | null;
  created_at: string;
  request_id: string;
}

interface HourlyRow {
  id: string;
  hour_at: string;
  staff_group: string;
  counts: { picking: number; on_break: number; toilet: number; total_present: number };
  confirmed_at: string | null;
}

export function ReportsClient({
  initialEvents,
  initialHourly,
}: {
  initialEvents: EventRow[];
  initialHourly: HourlyRow[];
}) {
  const supabase = useMemo(() => createClient(), []);
  const [tab, setTab] = useState<"log" | "hourly" | "retention">("log");
  const [search, setSearch] = useState("");
  const [eventSort, setEventSort] = useState<SortState<EventSortKey>>({
    key: "time",
    dir: "desc",
  });
  const [hourlySort, setHourlySort] = useState<SortState<HourlySortKey>>({
    key: "hour",
    dir: "desc",
  });
  const [purging, setPurging] = useState(false);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  function handleEventSort(key: EventSortKey, defaultDir: SortDirection = "asc") {
    setEventSort((prev) => toggleSort(prev, key, defaultDir));
  }

  function handleHourlySort(key: HourlySortKey, defaultDir: SortDirection = "asc") {
    setHourlySort((prev) => toggleSort(prev, key, defaultDir));
  }

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? initialEvents.filter(
          (e) =>
            e.type.toLowerCase().includes(q) ||
            (e.reason ?? "").toLowerCase().includes(q)
        )
      : initialEvents;

    return [...list].sort((a, b) => {
      let cmp = 0;
      switch (eventSort.key) {
        case "time":
          cmp = compareTimestamps(a.created_at, b.created_at, eventSort.dir);
          break;
        case "type":
          cmp = compareStrings(a.type, b.type, eventSort.dir);
          break;
        case "reason":
          cmp = compareStrings(a.reason, b.reason, eventSort.dir);
          break;
      }
      return cmp !== 0 ? cmp : compareTimestamps(a.created_at, b.created_at, "desc");
    });
  }, [initialEvents, search, eventSort]);

  const sortedHourly = useMemo(() => {
    return [...initialHourly].sort((a, b) => {
      let cmp = 0;
      switch (hourlySort.key) {
        case "hour":
          cmp = compareTimestamps(a.hour_at, b.hour_at, hourlySort.dir);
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
          cmp = compareNumbers(a.counts.total_present, b.counts.total_present, hourlySort.dir);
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
  }, [initialHourly, hourlySort]);

  async function handleRunPurge() {
    setBanner(null);
    setPurging(true);
    try {
      const { data, error } = await supabase.rpc("purge_expired_data");
      if (error) {
        setBanner({ kind: "err", text: error.message });
        return;
      }
      const res = data as {
        deleted_events: number;
        deleted_hourly_counts: number;
        deleted_assignments: number;
      };
      setBanner({
        kind: "ok",
        text: `Purge complete: ${res.deleted_events} action logs, ${res.deleted_hourly_counts} hourly snapshots, ${res.deleted_assignments} break records removed.`,
      });
    } finally {
      setPurging(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-2">
          <BarChart3 className="h-6 w-6 text-slate-800" />
          <h1 className="text-2xl font-bold text-slate-900">Reports &amp; Action Log</h1>
        </div>
        <p className="mt-1 text-sm text-slate-600">
          No per-person toilet data is ever logged or reported here.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {(
          [
            { id: "log", label: "Action Log (14d)" },
            { id: "hourly", label: "Hourly Snapshots (90d)" },
            { id: "retention", label: "Retention Purge" },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`min-h-[42px] rounded-lg px-4 text-sm font-semibold ${
              tab === t.id ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {banner && (
        <div
          role="alert"
          className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-sm font-medium ${
            banner.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-red-200 bg-red-50 text-red-900"
          }`}
        >
          {banner.kind === "ok" ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <XCircle className="h-4 w-4 shrink-0" />}
          <span>{banner.text}</span>
        </div>
      )}

      {tab === "log" && (
        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          <div className="border-b border-slate-200 p-4">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter action log by type or reason…"
              className="w-full max-w-sm min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
            />
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <SortableHeader label="Time" sortKey="time" sort={eventSort} onSort={handleEventSort} defaultDir="desc" className="px-4" />
                  <SortableHeader label="Action" sortKey="type" sort={eventSort} onSort={handleEventSort} className="px-4" />
                  <SortableHeader label="Reason" sortKey="reason" sort={eventSort} onSort={handleEventSort} className="px-4" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredEvents.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-4 py-8 text-center text-sm text-slate-500">
                      No events recorded yet.
                    </td>
                  </tr>
                ) : (
                  filteredEvents.map((e) => (
                    <tr key={e.id}>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600">
                        {formatLondonTime(e.created_at)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-900">
                        {e.type}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-700">{e.reason ?? "—"}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === "hourly" && (
        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <SortableHeader label="Hour" sortKey="hour" sort={hourlySort} onSort={handleHourlySort} defaultDir="desc" className="px-4" />
                  <SortableHeader label="Group" sortKey="group" sort={hourlySort} onSort={handleHourlySort} className="px-4" />
                  <SortableHeader label="Picking" sortKey="picking" sort={hourlySort} onSort={handleHourlySort} className="px-4" />
                  <SortableHeader label="On break" sortKey="on_break" sort={hourlySort} onSort={handleHourlySort} className="px-4" />
                  <SortableHeader label="Toilet" sortKey="toilet" sort={hourlySort} onSort={handleHourlySort} className="px-4" />
                  <SortableHeader label="Total present" sortKey="total_present" sort={hourlySort} onSort={handleHourlySort} className="px-4" />
                  <SortableHeader label="Status" sortKey="status" sort={hourlySort} onSort={handleHourlySort} className="px-4" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sortedHourly.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-500">
                      No hourly snapshots recorded yet.
                    </td>
                  </tr>
                ) : (
                  sortedHourly.map((h) => (
                    <tr key={h.id}>
                      <td className="px-4 py-2.5 font-mono text-xs font-semibold">
                        {formatLondonTime(h.hour_at)}
                      </td>
                      <td className="px-4 py-2.5 text-xs uppercase font-semibold">
                        {h.staff_group}
                      </td>
                      <td className="px-4 py-2.5">{h.counts.picking}</td>
                      <td className="px-4 py-2.5">{h.counts.on_break}</td>
                      <td className="px-4 py-2.5">{h.counts.toilet}</td>
                      <td className="px-4 py-2.5 font-bold">{h.counts.total_present}</td>
                      <td className="px-4 py-2.5 text-xs">
                        {h.confirmed_at ? "Confirmed" : "Unconfirmed"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === "retention" && (
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-4 max-w-xl">
          <h2 className="text-base font-bold text-slate-900">Retention Purge</h2>
          <p className="text-sm text-slate-600">
            Deletes expired records according to your retention settings (defaults: 90 days break
            history, 90 days hourly headcounts, 14 days action log). Toilet visits are deleted
            automatically whenever a shift closes.
          </p>
          <button
            type="button"
            disabled={purging}
            onClick={handleRunPurge}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-red-600 px-5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            <Trash2 className="h-4 w-4" />
            <span>{purging ? "Purging…" : "Run retention purge now"}</span>
          </button>
        </section>
      )}
    </div>
  );
}
