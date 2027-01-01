"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Check,
  CheckCircle2,
  Loader2,
  RotateCcw,
  Save,
  Settings,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { formatLondonTime } from "@/lib/london-time";
import { ManagersAdminPanel, type AdminManagerRow } from "./ManagersAdminPanel";
import { AuditLogPanel, type AuditEventRow } from "./AuditLogPanel";
import type { Chamber } from "@/lib/types";

interface SettingRow {
  id: string;
  key: string;
  value: unknown;
}

type SectionKey =
  | "auto_allocation_enabled"
  | "bulk_paste_scan_enabled"
  | "self_break_checkin_enabled"
  | "slots"
  | "limits"
  | "retention";

interface SectionStatus {
  state: "idle" | "saving" | "saved" | "error";
  label?: string;
}

function parseSlots(text: string): string[] {
  return text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function nowTimeLabel(): string {
  return formatLondonTime(new Date().toISOString());
}

export function SettingsClient({
  initialSettings,
  chambers = [],
  initialManagers = [],
  initialEvents = [],
  chamberNameById = {},
}: {
  initialSettings: SettingRow[];
  chambers?: Chamber[];
  initialManagers?: AdminManagerRow[];
  initialEvents?: AuditEventRow[];
  chamberNameById?: Record<string, string>;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [tab, setTab] = useState<"general" | "managers" | "audit">("general");
  const [auditEvents, setAuditEvents] = useState<AuditEventRow[]>(initialEvents);
  const [auditLoaded, setAuditLoaded] = useState<boolean>(initialEvents.length > 0);
  const [auditLoading, setAuditLoading] = useState<boolean>(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const loadAuditEvents = useCallback(async () => {
    setAuditLoading(true);
    setAuditError(null);
    try {
      const [{ data: rawEvents, error: eventsError }, { data: managerNames }] = await Promise.all([
        supabase
          .from("events")
          .select(
            "id, shift_member_id, manager_id, type, old, new, reason, created_at, request_id, shift_member:shift_members(chamber_id, employee:employees(username, display_name))"
          )
          .order("created_at", { ascending: false })
          .limit(500),
        supabase.from("managers").select("id, display_name"),
      ]);

      if (eventsError) {
        setAuditError(eventsError.message);
        return;
      }

      const managerNameById: Record<string, string> = {};
      for (const m of (managerNames ?? []) as { id: string; display_name: string }[]) {
        managerNameById[m.id] = m.display_name;
      }

      type EmbeddedShiftMember = {
        chamber_id: string;
        employee:
          | { username: string; display_name: string | null }
          | { username: string; display_name: string | null }[]
          | null;
      };

      const mapped: AuditEventRow[] = (rawEvents ?? []).map((e) => {
        const rawMember = e.shift_member as unknown as
          | EmbeddedShiftMember
          | EmbeddedShiftMember[]
          | null;
        const mInfo = Array.isArray(rawMember) ? (rawMember[0] ?? null) : rawMember;
        const emp = mInfo
          ? Array.isArray(mInfo.employee)
            ? (mInfo.employee[0] ?? null)
            : mInfo.employee
          : null;
        return {
          id: e.id as string,
          type: e.type as string,
          reason: (e.reason as string | null) ?? null,
          created_at: e.created_at as string,
          request_id: e.request_id as string,
          old: e.old ?? null,
          new: e.new ?? null,
          manager_id: (e.manager_id as string | null) ?? null,
          manager_name: e.manager_id ? (managerNameById[e.manager_id as string] ?? "Manager") : null,
          staff_username: emp?.username ?? null,
          staff_display_name: emp?.display_name ?? null,
          chamber_name: mInfo ? (chamberNameById[mInfo.chamber_id] ?? null) : null,
        };
      });

      setAuditEvents(mapped);
      setAuditLoaded(true);
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : "Could not load audit log.");
    } finally {
      setAuditLoading(false);
    }
  }, [supabase, chamberNameById]);

  useEffect(() => {
    if (tab === "audit" && !auditLoaded && !auditLoading) {
      void loadAuditEvents();
    }
  }, [tab, auditLoaded, auditLoading, loadAuditEvents]);

  const map = useMemo(() => {
    const m = new Map<string, unknown>();
    for (const r of initialSettings) m.set(r.key, r.value);
    return m;
  }, [initialSettings]);

  // Feature toggles
  const [autoAlloc, setAutoAlloc] = useState<boolean>(
    Boolean(map.get("auto_allocation_enabled") ?? false)
  );
  const [bulkPasteScan, setBulkPasteScan] = useState<boolean>(
    map.has("bulk_paste_scan_enabled") ? Boolean(map.get("bulk_paste_scan_enabled")) : true
  );
  const [selfBreakCheckin, setSelfBreakCheckin] = useState<boolean>(
    map.has("self_break_checkin_enabled") ? Boolean(map.get("self_break_checkin_enabled")) : true
  );

  // Break slots + saved snapshot for dirty tracking
  const initialFirst = (map.get("first_break_slots") as string[] | undefined) ?? [
    "21:00",
    "21:40",
    "22:20",
    "23:00",
    "23:40",
  ];
  const initialSecond = (map.get("second_break_slots") as string[] | undefined) ?? [
    "01:00",
    "01:40",
    "02:20",
    "03:00",
    "03:40",
  ];
  const [savedSlots, setSavedSlots] = useState({
    first: initialFirst.join(", "),
    second: initialSecond.join(", "),
  });
  const [firstSlotsText, setFirstSlotsText] = useState(savedSlots.first);
  const [secondSlotsText, setSecondSlotsText] = useState(savedSlots.second);
  const slotsDirty =
    firstSlotsText.trim() !== savedSlots.first.trim() ||
    secondSlotsText.trim() !== savedSlots.second.trim();

  // Limits & timers + saved snapshot
  const [savedLimits, setSavedLimits] = useState({
    maxSlotDiff: Number(map.get("max_slot_diff") ?? 2),
    friendGroupMax: Number(map.get("friend_group_max_size") ?? 4),
    lateGrace: Number(map.get("late_grace_minutes") ?? 15),
    snoozeMinutes: Number(map.get("snooze_minutes") ?? 15),
  });
  const [maxSlotDiff, setMaxSlotDiff] = useState(savedLimits.maxSlotDiff);
  const [friendGroupMax, setFriendGroupMax] = useState(savedLimits.friendGroupMax);
  const [lateGrace, setLateGrace] = useState(savedLimits.lateGrace);
  const [snoozeMinutes, setSnoozeMinutes] = useState(savedLimits.snoozeMinutes);
  const limitsDirty =
    maxSlotDiff !== savedLimits.maxSlotDiff ||
    friendGroupMax !== savedLimits.friendGroupMax ||
    lateGrace !== savedLimits.lateGrace ||
    snoozeMinutes !== savedLimits.snoozeMinutes;

  // Retention + saved snapshot
  const ret =
    (map.get("retention") as
      | { break_history_days?: number; hourly_counts_days?: number; action_log_days?: number }
      | undefined) ?? {};
  const [savedRetention, setSavedRetention] = useState({
    breakDays: Number(ret.break_history_days ?? 90),
    hourlyDays: Number(ret.hourly_counts_days ?? 90),
    logDays: Number(ret.action_log_days ?? 14),
  });
  const [breakDays, setBreakDays] = useState(savedRetention.breakDays);
  const [hourlyDays, setHourlyDays] = useState(savedRetention.hourlyDays);
  const [logDays, setLogDays] = useState(savedRetention.logDays);
  const retentionDirty =
    breakDays !== savedRetention.breakDays ||
    hourlyDays !== savedRetention.hourlyDays ||
    logDays !== savedRetention.logDays;

  // Per-section inline save status
  const [statuses, setStatuses] = useState<Partial<Record<SectionKey, SectionStatus>>>({});

  // Manual purge state
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [purging, setPurging] = useState(false);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  function setSectionStatus(section: SectionKey, status: SectionStatus) {
    setStatuses((prev) => ({ ...prev, [section]: status }));
  }

  async function rpcUpdateSetting(key: string, value: unknown): Promise<string | null> {
    const { error } = await supabase.rpc("update_setting", {
      p_key: key,
      p_value: value,
      p_chamber_id: null,
    });
    return error ? error.message : null;
  }

  async function handleToggleSetting(
    key: "auto_allocation_enabled" | "bulk_paste_scan_enabled" | "self_break_checkin_enabled",
    next: boolean,
    applyState: (val: boolean) => void
  ) {
    setBanner(null);
    setSectionStatus(key, { state: "saving" });
    const err = await rpcUpdateSetting(key, next);
    if (err) {
      setSectionStatus(key, { state: "error", label: "Failed to save" });
      setBanner({ kind: "err", text: `Could not update setting: ${err}` });
      return;
    }
    applyState(next);
    setSectionStatus(key, { state: "saved", label: `Saved ${nowTimeLabel()}` });
  }

  async function handleSaveSlots() {
    const first = parseSlots(firstSlotsText);
    const second = parseSlots(secondSlotsText);
    if (first.length === 0 || second.length === 0) {
      setSectionStatus("slots", { state: "error", label: "Enter at least one slot time" });
      return;
    }

    setBanner(null);
    setSectionStatus("slots", { state: "saving" });
    const [err1, err2] = await Promise.all([
      rpcUpdateSetting("first_break_slots", first),
      rpcUpdateSetting("second_break_slots", second),
    ]);
    const err = err1 ?? err2;
    if (err) {
      setSectionStatus("slots", { state: "error", label: "Save failed" });
      setBanner({ kind: "err", text: `Could not save break slots: ${err}` });
      return;
    }
    const normalized = { first: first.join(", "), second: second.join(", ") };
    setSavedSlots(normalized);
    setFirstSlotsText(normalized.first);
    setSecondSlotsText(normalized.second);
    setSectionStatus("slots", { state: "saved", label: `Saved at ${nowTimeLabel()}` });
  }

  async function handleSaveLimits() {
    setBanner(null);
    setSectionStatus("limits", { state: "saving" });
    const results = await Promise.all([
      rpcUpdateSetting("max_slot_diff", maxSlotDiff),
      rpcUpdateSetting("friend_group_max_size", friendGroupMax),
      rpcUpdateSetting("late_grace_minutes", lateGrace),
      rpcUpdateSetting("snooze_minutes", snoozeMinutes),
    ]);
    const firstErr = results.find(Boolean);
    if (firstErr) {
      setSectionStatus("limits", { state: "error", label: "Save failed" });
      setBanner({ kind: "err", text: `Could not save limits & timers: ${firstErr}` });
      return;
    }
    setSavedLimits({ maxSlotDiff, friendGroupMax, lateGrace, snoozeMinutes });
    setSectionStatus("limits", { state: "saved", label: `Saved at ${nowTimeLabel()}` });
  }

  async function handleSaveRetention() {
    setBanner(null);
    setSectionStatus("retention", { state: "saving" });
    const err = await rpcUpdateSetting("retention", {
      break_history_days: breakDays,
      hourly_counts_days: hourlyDays,
      action_log_days: logDays,
    });
    if (err) {
      setSectionStatus("retention", { state: "error", label: "Save failed" });
      setBanner({ kind: "err", text: `Could not save retention periods: ${err}` });
      return;
    }
    setSavedRetention({ breakDays, hourlyDays, logDays });
    setSectionStatus("retention", { state: "saved", label: `Saved at ${nowTimeLabel()}` });
  }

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
        text: `Purge complete: ${res.deleted_events} audit log entries, ${res.deleted_hourly_counts} hourly snapshots, and ${res.deleted_assignments} break records removed.`,
      });
      setConfirmPurge(false);
    } finally {
      setPurging(false);
    }
  }

  return (
    <div className={tab === "audit" ? "space-y-6" : "space-y-6 max-w-4xl"}>
      <div>
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white shadow-xs">
            <Settings className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Settings</h1>
            <p className="text-sm text-slate-600">
              Administrators only. Changes save directly to the database and show confirmation on
              each section.
            </p>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Settings sections"
        className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xs w-fit"
      >
        {(
          [
            { id: "general", label: "General & Retention", icon: Settings },
            {
              id: "managers",
              label: "Managers & Access",
              count: initialManagers.length,
              icon: ShieldCheck,
            },
            {
              id: "audit",
              label: "Audit Log",
              ...(auditLoaded ? { count: auditEvents.length } : {}),
              icon: Activity,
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
              className={`inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-lg px-3.5 text-sm font-semibold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/30 active:scale-[0.98] ${
                active
                  ? "bg-slate-900 text-white shadow-sm"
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

      {banner && (
        <div
          role="alert"
          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm font-medium ${
            banner.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-red-200 bg-red-50 text-red-900"
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.kind === "ok" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="cursor-pointer rounded p-1 hover:bg-black/5"
            aria-label="Dismiss message"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {tab === "general" && (
        <div className="space-y-6">
          {/* Feature Toggles */}
          <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden divide-y divide-slate-100">
            <div className="px-5 py-4 bg-slate-50/60">
              <h2 className="text-base font-bold text-slate-900">Feature Controls</h2>
              <p className="text-xs text-slate-500">
                Switches save automatically when toggled.
              </p>
            </div>

            <ToggleRow
              title="Auto-allocation engine"
              description="Off by default — managers allocate manually by station or username. Turn on to show “Run Auto-Allocate” in Break Planner."
              scope="Future shifts"
              checked={autoAlloc}
              status={statuses.auto_allocation_enabled}
              onToggle={() =>
                void handleToggleSetting("auto_allocation_enabled", !autoAlloc, setAutoAlloc)
              }
            />

            <ToggleRow
              title="Legacy Google Sheet sync (paste & copy)"
              description="Shows the “Paste Scan” and “Copy for Sheet” buttons on the Live Board so you can sync usernames with your legacy Google Sheet. Turn off once retired."
              scope="Future shifts"
              checked={bulkPasteScan}
              status={statuses.bulk_paste_scan_enabled}
              onToggle={() =>
                void handleToggleSetting(
                  "bulk_paste_scan_enabled",
                  !bulkPasteScan,
                  setBulkPasteScan
                )
              }
            />

            <ToggleRow
              title="Staff self-service break check-in (/my-break)"
              description="Allows staff on /my-break to sign out and back in for scheduled breaks starting 5 minutes before the slot. Turn off if managers should scan breaks manually."
              scope="Immediate"
              checked={selfBreakCheckin}
              status={statuses.self_break_checkin_enabled}
              onToggle={() =>
                void handleToggleSetting(
                  "self_break_checkin_enabled",
                  !selfBreakCheckin,
                  setSelfBreakCheckin
                )
              }
            />
          </section>

          {/* Slot times */}
          <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
            <div className="flex flex-wrap items-start justify-between gap-2 px-5 py-4 border-b border-slate-100">
              <div>
                <h2 className="text-base font-bold text-slate-900">Default Break Slot Times</h2>
                <p className="text-xs text-slate-500">
                  Comma-separated HH:MM times applied to future shifts.
                </p>
              </div>
              <StatusPill dirty={slotsDirty} status={statuses.slots} />
            </div>

            <div className="p-5 grid gap-4 sm:grid-cols-2">
              <label className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">1st break slots</span>
                <input
                  type="text"
                  value={firstSlotsText}
                  onChange={(e) => setFirstSlotsText(e.target.value)}
                  placeholder="21:00, 21:40, 22:20"
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 shadow-xs transition focus:border-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                />
              </label>
              <label className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">2nd break slots</span>
                <input
                  type="text"
                  value={secondSlotsText}
                  onChange={(e) => setSecondSlotsText(e.target.value)}
                  placeholder="01:00, 01:40, 02:20"
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 shadow-xs transition focus:border-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-100 bg-slate-50/60 px-5 py-3">
              {slotsDirty && (
                <button
                  type="button"
                  disabled={statuses.slots?.state === "saving"}
                  onClick={() => {
                    setFirstSlotsText(savedSlots.first);
                    setSecondSlotsText(savedSlots.second);
                    setSectionStatus("slots", { state: "idle" });
                  }}
                  className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-700 shadow-xs transition hover:bg-slate-100 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset</span>
                </button>
              )}
              <SaveButton
                label="Save break slots"
                dirty={slotsDirty}
                status={statuses.slots}
                onClick={() => void handleSaveSlots()}
              />
            </div>
          </section>

          {/* Limits & Timers */}
          <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
            <div className="flex flex-wrap items-start justify-between gap-2 px-5 py-4 border-b border-slate-100">
              <div>
                <h2 className="text-base font-bold text-slate-900">Limits &amp; Timers</h2>
                <p className="text-xs text-slate-500">
                  Controls slot balancing limits and live-board reminder timing.
                </p>
              </div>
              <StatusPill dirty={limitsDirty} status={statuses.limits} />
            </div>

            <div className="p-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <label className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Max slot difference (±)</span>
                <input
                  type="number"
                  min={1}
                  value={maxSlotDiff}
                  onChange={(e) => setMaxSlotDiff(Number(e.target.value))}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 shadow-xs transition focus:border-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                />
              </label>
              <label className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Friend group max size</span>
                <input
                  type="number"
                  min={2}
                  value={friendGroupMax}
                  onChange={(e) => setFriendGroupMax(Number(e.target.value))}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 shadow-xs transition focus:border-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                />
              </label>
              <label className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Late grace (minutes)</span>
                <input
                  type="number"
                  min={1}
                  value={lateGrace}
                  onChange={(e) => setLateGrace(Number(e.target.value))}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 shadow-xs transition focus:border-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                />
              </label>
              <label className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Snooze (minutes)</span>
                <input
                  type="number"
                  min={1}
                  value={snoozeMinutes}
                  onChange={(e) => setSnoozeMinutes(Number(e.target.value))}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 shadow-xs transition focus:border-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-100 bg-slate-50/60 px-5 py-3">
              {limitsDirty && (
                <button
                  type="button"
                  disabled={statuses.limits?.state === "saving"}
                  onClick={() => {
                    setMaxSlotDiff(savedLimits.maxSlotDiff);
                    setFriendGroupMax(savedLimits.friendGroupMax);
                    setLateGrace(savedLimits.lateGrace);
                    setSnoozeMinutes(savedLimits.snoozeMinutes);
                    setSectionStatus("limits", { state: "idle" });
                  }}
                  className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-700 shadow-xs transition hover:bg-slate-100 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset</span>
                </button>
              )}
              <SaveButton
                label="Save limits & timers"
                dirty={limitsDirty}
                status={statuses.limits}
                onClick={() => void handleSaveLimits()}
              />
            </div>
          </section>

          {/* Retention */}
          <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
            <div className="flex flex-wrap items-start justify-between gap-2 px-5 py-4 border-b border-slate-100">
              <div>
                <h2 className="text-base font-bold text-slate-900">Data Retention Periods</h2>
                <p className="text-xs text-slate-500">
                  Toilet visits are always deleted immediately when a shift closes (not
                  configurable).
                </p>
              </div>
              <StatusPill dirty={retentionDirty} status={statuses.retention} />
            </div>

            <div className="p-5 grid gap-4 sm:grid-cols-3">
              <label className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Break history (days)</span>
                <input
                  type="number"
                  min={1}
                  value={breakDays}
                  onChange={(e) => setBreakDays(Number(e.target.value))}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 shadow-xs transition focus:border-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                />
              </label>
              <label className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">
                  Hourly headcounts (days)
                </span>
                <input
                  type="number"
                  min={1}
                  value={hourlyDays}
                  onChange={(e) => setHourlyDays(Number(e.target.value))}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 shadow-xs transition focus:border-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                />
              </label>
              <label className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Audit log (days)</span>
                <input
                  type="number"
                  min={1}
                  value={logDays}
                  onChange={(e) => setLogDays(Number(e.target.value))}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 shadow-xs transition focus:border-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/60 px-5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                {!confirmPurge ? (
                  <button
                    type="button"
                    onClick={() => setConfirmPurge(true)}
                    className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border border-red-300 bg-white px-3.5 text-xs font-semibold text-red-700 shadow-xs transition hover:bg-red-50 hover:border-red-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500/30 active:scale-[0.98]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Purge expired records…</span>
                  </button>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5">
                    <span className="text-xs font-medium text-red-900">
                      Permanently delete expired records?
                    </span>
                    <button
                      type="button"
                      disabled={purging}
                      onClick={() => setConfirmPurge(false)}
                      className="min-h-[32px] cursor-pointer rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={purging}
                      onClick={() => void handleRunPurge()}
                      className="inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 rounded-md bg-red-600 px-3 text-xs font-semibold text-white shadow-xs transition hover:bg-red-700 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {purging ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Trash2 className="h-3 w-3" />
                      )}
                      <span>{purging ? "Purging…" : "Confirm purge"}</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {retentionDirty && (
                  <button
                    type="button"
                    disabled={statuses.retention?.state === "saving"}
                    onClick={() => {
                      setBreakDays(savedRetention.breakDays);
                      setHourlyDays(savedRetention.hourlyDays);
                      setLogDays(savedRetention.logDays);
                      setSectionStatus("retention", { state: "idle" });
                    }}
                    className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-700 shadow-xs transition hover:bg-slate-100 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Reset</span>
                  </button>
                )}
                <SaveButton
                  label="Save retention periods"
                  dirty={retentionDirty}
                  status={statuses.retention}
                  onClick={() => void handleSaveRetention()}
                />
              </div>
            </div>
          </section>
        </div>
      )}

      {tab === "managers" && (
        <ManagersAdminPanel chambers={chambers} initialManagers={initialManagers} />
      )}

      {tab === "audit" && (
        auditLoading && !auditLoaded ? (
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs animate-pulse">
            <div className="flex items-center gap-2 text-sm font-medium text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-slate-400" />
              Loading audit log entries…
            </div>
            <div className="space-y-2">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="h-9 w-full rounded-lg bg-slate-100" />
              ))}
            </div>
          </div>
        ) : auditError ? (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-800">
            <p className="font-semibold">Failed to load audit log</p>
            <p className="mt-1 text-red-700">{auditError}</p>
            <button
              type="button"
              onClick={() => void loadAuditEvents()}
              className="mt-3 inline-flex min-h-[36px] items-center rounded-lg bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-800"
            >
              Retry
            </button>
          </div>
        ) : (
          <AuditLogPanel
            initialEvents={auditEvents}
            chamberNameById={chamberNameById}
            actionLogRetentionDays={savedRetention.logDays}
          />
        )
      )}
    </div>
  );
}

function StatusPill({ dirty, status }: { dirty: boolean; status?: SectionStatus }) {
  if (status?.state === "saving") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-semibold text-sky-800">
        <Loader2 className="h-3 w-3 animate-spin" />
        Saving…
      </span>
    );
  }
  if (status?.state === "error") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-semibold text-red-800">
        <XCircle className="h-3 w-3" />
        {status.label ?? "Save failed"}
      </span>
    );
  }
  if (dirty) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
        Unsaved changes
      </span>
    );
  }
  if (status?.state === "saved") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800">
        <CheckCircle2 className="h-3 w-3" />
        {status.label ?? "Saved"}
      </span>
    );
  }
  return null;
}

function SaveButton({
  label,
  dirty,
  status,
  onClick,
}: {
  label: string;
  dirty: boolean;
  status?: SectionStatus;
  onClick: () => void;
}) {
  const isSaving = status?.state === "saving";
  const isJustSaved = !dirty && status?.state === "saved";

  return (
    <button
      type="button"
      disabled={isSaving || !dirty}
      onClick={onClick}
      className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-4 text-xs font-semibold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/30 ${
        isSaving
          ? "cursor-wait bg-slate-700 text-white shadow-sm"
          : dirty
            ? "cursor-pointer bg-slate-900 text-white shadow-sm hover:bg-slate-800 hover:shadow active:scale-[0.98]"
            : isJustSaved
              ? "cursor-default border border-emerald-200 bg-emerald-50 text-emerald-800"
              : "cursor-not-allowed border border-slate-200 bg-white text-slate-400"
      }`}
    >
      {isSaving ? (
        <>
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>Saving…</span>
        </>
      ) : isJustSaved ? (
        <>
          <Check className="h-3.5 w-3.5" />
          <span>Saved</span>
        </>
      ) : (
        <>
          <Save className="h-3.5 w-3.5" />
          <span>{label}</span>
        </>
      )}
    </button>
  );
}

function ToggleRow({
  title,
  description,
  scope,
  checked,
  status,
  onToggle,
}: {
  title: string;
  description: string;
  scope: "Immediate" | "Future shifts";
  checked: boolean;
  status?: SectionStatus;
  onToggle: () => void;
}) {
  const isSaving = status?.state === "saving";

  return (
    <div className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
      <div className="space-y-1 max-w-xl">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-bold text-slate-900">{title}</h3>
          <span
            className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
              scope === "Immediate"
                ? "border-sky-200 bg-sky-50 text-sky-800"
                : "border-slate-200 bg-slate-100 text-slate-600"
            }`}
          >
            {scope}
          </span>
        </div>
        <p className="text-xs leading-relaxed text-slate-600">{description}</p>
      </div>

      <div className="flex shrink-0 items-center gap-3 self-start sm:self-center">
        {status?.state === "saving" && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-700">
            <Loader2 className="h-3 w-3 animate-spin" />
            Saving…
          </span>
        )}
        {status?.state === "saved" && (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
            <CheckCircle2 className="h-3.5 w-3.5" />
            {status.label}
          </span>
        )}
        {status?.state === "error" && (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700">
            <XCircle className="h-3.5 w-3.5" />
            {status.label}
          </span>
        )}

        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={title}
          disabled={isSaving}
          onClick={onToggle}
          className={`group inline-flex items-center gap-2.5 rounded-full border px-2 py-1.5 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 ${
            isSaving
              ? "cursor-wait opacity-70"
              : "cursor-pointer hover:shadow-sm active:scale-[0.98]"
          } ${
            checked
              ? "border-emerald-300 bg-emerald-50"
              : "border-slate-300 bg-slate-100 hover:border-slate-400"
          }`}
        >
          <span
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
              checked ? "bg-emerald-600" : "bg-slate-400/70"
            }`}
          >
            <span
              className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-sm transition-transform ${
                checked ? "translate-x-[22px]" : "translate-x-[3px]"
              }`}
            />
          </span>
          <span
            className={`min-w-[28px] pr-1 text-xs font-bold ${
              checked ? "text-emerald-800" : "text-slate-600"
            }`}
          >
            {checked ? "ON" : "OFF"}
          </span>
        </button>
      </div>
    </div>
  );
}
