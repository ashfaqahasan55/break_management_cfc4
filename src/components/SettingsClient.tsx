"use client";

import { useMemo, useState } from "react";
import { CheckCircle2, Settings, XCircle } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { ManagersAdminPanel, type AdminManagerRow } from "./ManagersAdminPanel";
import type { Chamber } from "@/lib/types";

interface SettingRow {
  id: string;
  key: string;
  value: unknown;
}

export function SettingsClient({
  initialSettings,
  chambers = [],
  initialManagers = [],
}: {
  initialSettings: SettingRow[];
  chambers?: Chamber[];
  initialManagers?: AdminManagerRow[];
}) {
  const supabase = useMemo(() => createClient(), []);
  const map = useMemo(() => {
    const m = new Map<string, unknown>();
    for (const r of initialSettings) m.set(r.key, r.value);
    return m;
  }, [initialSettings]);

  const [autoAlloc, setAutoAlloc] = useState<boolean>(Boolean(map.get("auto_allocation_enabled") ?? false));
  const [bulkPasteScan, setBulkPasteScan] = useState<boolean>(
    map.has("bulk_paste_scan_enabled") ? Boolean(map.get("bulk_paste_scan_enabled")) : true
  );
  const [selfBreakCheckin, setSelfBreakCheckin] = useState<boolean>(
    map.has("self_break_checkin_enabled") ? Boolean(map.get("self_break_checkin_enabled")) : true
  );
  const [maxSlotDiff, setMaxSlotDiff] = useState<number>(Number(map.get("max_slot_diff") ?? 2));
  const [friendGroupMax, setFriendGroupMax] = useState<number>(Number(map.get("friend_group_max_size") ?? 4));
  const [lateGrace, setLateGrace] = useState<number>(Number(map.get("late_grace_minutes") ?? 15));
  const [snoozeMinutes, setSnoozeMinutes] = useState<number>(Number(map.get("snooze_minutes") ?? 15));

  const initialFirst = (map.get("first_break_slots") as string[] | undefined) ?? ["21:00", "21:40", "22:20", "23:00", "23:40"];
  const initialSecond = (map.get("second_break_slots") as string[] | undefined) ?? ["01:00", "01:40", "02:20", "03:00", "03:40"];
  const [firstSlotsText, setFirstSlotsText] = useState(initialFirst.join(", "));
  const [secondSlotsText, setSecondSlotsText] = useState(initialSecond.join(", "));

  const ret = (map.get("retention") as { break_history_days?: number; hourly_counts_days?: number; action_log_days?: number } | undefined) ?? {};
  const [breakDays, setBreakDays] = useState<number>(Number(ret.break_history_days ?? 90));
  const [hourlyDays, setHourlyDays] = useState<number>(Number(ret.hourly_counts_days ?? 90));
  const [logDays, setLogDays] = useState<number>(Number(ret.action_log_days ?? 14));

  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  async function saveSetting(key: string, value: unknown, immediate = false) {
    setBanner(null);
    setSavingKey(key);
    try {
      const { error } = await supabase.rpc("update_setting", {
        p_key: key,
        p_value: value,
        p_chamber_id: null,
      });
      if (error) {
        setBanner({ kind: "err", text: error.message });
      } else {
        setBanner({
          kind: "ok",
          text: immediate
            ? `Saved "${key}". Takes effect immediately.`
            : `Saved "${key}". Applies to future shifts (each shift keeps its own copy).`,
        });
      }
    } finally {
      setSavingKey(null);
    }
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <div className="flex items-center gap-2">
          <Settings className="h-6 w-6 text-slate-800" />
          <h1 className="text-2xl font-bold text-slate-900">Settings</h1>
        </div>
        <p className="mt-1 text-sm text-slate-600">
          Authorised managers only. Changes apply to future shifts; existing shifts keep their own
          settings snapshot.
        </p>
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

      {/* Auto-allocation toggle */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">Auto-allocation engine</h2>
          <p className="text-xs text-slate-600">
            Off by default — managers allocate manually by station or username. Turn on to show
            &ldquo;Run Auto-Allocate&rdquo; in Break Planner.
          </p>
        </div>
        <button
          type="button"
          disabled={savingKey === "auto_allocation_enabled"}
          onClick={() => {
            const next = !autoAlloc;
            setAutoAlloc(next);
            saveSetting("auto_allocation_enabled", next);
          }}
          className={`min-h-[42px] rounded-lg px-5 text-sm font-semibold transition ${
            autoAlloc ? "bg-emerald-700 text-white" : "bg-slate-200 text-slate-800 hover:bg-slate-300"
          }`}
        >
          {autoAlloc ? "Enabled (ON)" : "Disabled (OFF)"}
        </button>
      </section>

      {/* Legacy Google Sheet sync toggle */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">Legacy Google Sheet sync (paste &amp; copy)</h2>
          <p className="text-xs text-slate-600">
            Shows the &ldquo;Paste Scan&rdquo; and &ldquo;Copy for Sheet&rdquo; buttons on the Live
            Board so you can paste usernames from your legacy Google Sheet or copy scanned staff
            back out to paste into it. Turn off once the sheet is retired.
          </p>
        </div>
        <button
          type="button"
          disabled={savingKey === "bulk_paste_scan_enabled"}
          onClick={() => {
            const next = !bulkPasteScan;
            setBulkPasteScan(next);
            saveSetting("bulk_paste_scan_enabled", next);
          }}
          className={`min-h-[42px] rounded-lg px-5 text-sm font-semibold transition ${
            bulkPasteScan ? "bg-emerald-700 text-white" : "bg-slate-200 text-slate-800 hover:bg-slate-300"
          }`}
        >
          {bulkPasteScan ? "Enabled (ON)" : "Disabled (OFF)"}
        </button>
      </section>

      {/* Self-service break check-in toggle (/my-break) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">Staff self-service break check-in (/my-break)</h2>
          <p className="text-xs text-slate-600">
            Allows staff on <span className="font-mono">/my-break</span> to sign out and back in for
            their scheduled breaks starting 5 minutes before the slot. Takes effect immediately. Turn
            off if you want managers to scan breaks manually.
          </p>
        </div>
        <button
          type="button"
          disabled={savingKey === "self_break_checkin_enabled"}
          onClick={() => {
            const next = !selfBreakCheckin;
            setSelfBreakCheckin(next);
            saveSetting("self_break_checkin_enabled", next, true);
          }}
          className={`min-h-[42px] rounded-lg px-5 text-sm font-semibold transition ${
            selfBreakCheckin ? "bg-emerald-700 text-white" : "bg-slate-200 text-slate-800 hover:bg-slate-300"
          }`}
        >
          {selfBreakCheckin ? "Enabled (ON)" : "Disabled (OFF)"}
        </button>
      </section>

      {/* Slot times */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <h2 className="text-base font-bold text-slate-900">Default Break Slot Times</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-xs font-semibold text-slate-600">1st break slots (comma-separated)</span>
            <input
              type="text"
              value={firstSlotsText}
              onChange={(e) => setFirstSlotsText(e.target.value)}
              className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 font-mono text-sm"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-semibold text-slate-600">2nd break slots (comma-separated)</span>
            <input
              type="text"
              value={secondSlotsText}
              onChange={(e) => setSecondSlotsText(e.target.value)}
              className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 font-mono text-sm"
            />
          </label>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={savingKey === "first_break_slots"}
            onClick={() =>
              saveSetting(
                "first_break_slots",
                firstSlotsText.split(",").map((s) => s.trim()).filter(Boolean)
              )
            }
            className="min-h-[40px] rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white"
          >
            Save 1st slots
          </button>
          <button
            type="button"
            disabled={savingKey === "second_break_slots"}
            onClick={() =>
              saveSetting(
                "second_break_slots",
                secondSlotsText.split(",").map((s) => s.trim()).filter(Boolean)
              )
            }
            className="min-h-[40px] rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white"
          >
            Save 2nd slots
          </button>
        </div>
      </section>

      {/* Rules & tolerances */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <h2 className="text-base font-bold text-slate-900">Limits &amp; Timers</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1">
            <span className="text-xs font-semibold text-slate-600">Max slot difference (±)</span>
            <input
              type="number"
              min={1}
              value={maxSlotDiff}
              onChange={(e) => setMaxSlotDiff(Number(e.target.value))}
              className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-semibold text-slate-600">Friend group max size</span>
            <input
              type="number"
              min={2}
              value={friendGroupMax}
              onChange={(e) => setFriendGroupMax(Number(e.target.value))}
              className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-semibold text-slate-600">Late grace (minutes)</span>
            <input
              type="number"
              min={1}
              value={lateGrace}
              onChange={(e) => setLateGrace(Number(e.target.value))}
              className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-semibold text-slate-600">Snooze (minutes)</span>
            <input
              type="number"
              min={1}
              value={snoozeMinutes}
              onChange={(e) => setSnoozeMinutes(Number(e.target.value))}
              className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
            />
          </label>
        </div>
        <button
          type="button"
          onClick={async () => {
            await saveSetting("max_slot_diff", maxSlotDiff);
            await saveSetting("friend_group_max_size", friendGroupMax);
            await saveSetting("late_grace_minutes", lateGrace);
            await saveSetting("snooze_minutes", snoozeMinutes);
          }}
          className="min-h-[40px] rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white"
        >
          Save limits &amp; timers
        </button>
      </section>

      {/* Retention */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">Data Retention Periods</h2>
          <p className="text-xs text-slate-500">
            Toilet visits are always deleted immediately when a shift closes (not configurable).
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="space-y-1">
            <span className="text-xs font-semibold text-slate-600">Break history (days)</span>
            <input
              type="number"
              min={1}
              value={breakDays}
              onChange={(e) => setBreakDays(Number(e.target.value))}
              className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-semibold text-slate-600">Hourly headcounts (days)</span>
            <input
              type="number"
              min={1}
              value={hourlyDays}
              onChange={(e) => setHourlyDays(Number(e.target.value))}
              className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-semibold text-slate-600">Action log (days)</span>
            <input
              type="number"
              min={1}
              value={logDays}
              onChange={(e) => setLogDays(Number(e.target.value))}
              className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
            />
          </label>
        </div>
        <button
          type="button"
          onClick={() =>
            saveSetting("retention", {
              break_history_days: breakDays,
              hourly_counts_days: hourlyDays,
              action_log_days: logDays,
            })
          }
          className="min-h-[40px] rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white"
        >
          Save retention periods
        </button>
      </section>

      {/* Managers & Permissions (Admin only) */}
      <ManagersAdminPanel chambers={chambers} initialManagers={initialManagers} />
    </div>
  );
}
