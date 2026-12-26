"use client";

import { useMemo, useState } from "react";
import { BarChart3, CheckCircle2, Trash2, XCircle } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { formatLondonTime } from "@/lib/london-time";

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
  const [purging, setPurging] = useState(false);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return initialEvents;
    return initialEvents.filter(
      (e) =>
        e.type.toLowerCase().includes(q) ||
        (e.reason ?? "").toLowerCase().includes(q)
    );
  }, [initialEvents, search]);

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
                  <th className="px-4 py-3">Time</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Reason</th>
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
                  <th className="px-4 py-3">Hour</th>
                  <th className="px-4 py-3">Group</th>
                  <th className="px-4 py-3">Picking</th>
                  <th className="px-4 py-3">On break</th>
                  <th className="px-4 py-3">Toilet</th>
                  <th className="px-4 py-3">Total present</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {initialHourly.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-500">
                      No hourly snapshots recorded yet.
                    </td>
                  </tr>
                ) : (
                  initialHourly.map((h) => (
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
