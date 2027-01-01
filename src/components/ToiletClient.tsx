"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bell, Check, Copy, Droplets, RefreshCw, ShieldCheck, Volume2, VolumeX } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { formatLondonTime } from "@/lib/london-time";
import { getChamberTheme } from "@/lib/chamber-theme";
import { playScanTone } from "@/lib/sound";
import { useSyncChamberTheme } from "./ChamberThemeProvider";
import type { Chamber, Shift, ShiftMemberWithEmployee } from "@/lib/types";

interface OpenVisitRow {
  id: string;
  shift_member_id: string;
  out_at: string;
  back_at: string | null;
}

interface LiveNotification {
  id: string;
  username: string;
  action: "out" | "back";
  at: string;
}

export function ToiletClient({
  initialChambers,
  initialShiftDate,
}: {
  initialChambers: Chamber[];
  initialShiftDate: string;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [shiftDate, setShiftDate] = useState(initialShiftDate);
  const [selectedChamberId, setSelectedChamberId] = useState(initialChambers[0]?.id ?? "");
  const [shift, setShift] = useState<Shift | null>(null);
  const [members, setMembers] = useState<ShiftMemberWithEmployee[]>([]);
  const [openVisits, setOpenVisits] = useState<OpenVisitRow[]>([]);
  const [scanValue, setScanValue] = useState("");
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [banner, setBanner] = useState<{ kind: "ok" | "warn" | "err"; text: string } | null>(null);
  const [notifications, setNotifications] = useState<LiveNotification[]>([]);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);
  const scanRef = useRef<HTMLInputElement | null>(null);
  const membersRef = useRef<ShiftMemberWithEmployee[]>([]);
  const soundEnabledRef = useRef(true);
  const localActionRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    membersRef.current = members;
  }, [members]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  const shiftRef = useRef<Shift | null>(null);
  const loadInFlightRef = useRef(false);
  const pendingSilentRef = useRef(false);
  const realtimeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    shiftRef.current = shift;
  }, [shift]);

  const loadData = useCallback(async (options?: { silent?: boolean; forceShiftRpc?: boolean }) => {
    if (!selectedChamberId) {
      setLoading(false);
      return;
    }

    if (loadInFlightRef.current) {
      pendingSilentRef.current = true;
      return;
    }
    loadInFlightRef.current = true;

    const isInitialForDate =
      !shiftRef.current || shiftRef.current.shift_date !== shiftDate;
    const silent = options?.silent ?? !isInitialForDate;

    if (!silent) {
      setLoading(true);
    }
    try {
      let loadedShift = shiftRef.current;
      if (options?.forceShiftRpc || !loadedShift || loadedShift.shift_date !== shiftDate) {
        const { data: ensured } = await supabase.rpc("ensure_shift", {
          p_shift_date: shiftDate,
        });
        if (!ensured) return;
        loadedShift = ensured as Shift;
        shiftRef.current = loadedShift;
        setShift(loadedShift);
      }

      if (!loadedShift) return;

      const { data: memberRows } = await supabase
        .from("shift_members")
        .select("*, employee:employees(*)")
        .eq("shift_id", loadedShift.id)
        .eq("chamber_id", selectedChamberId)
        .is("gone_at", null)
        .order("created_at", { ascending: true });

      const loadedMembers = (memberRows ?? []) as ShiftMemberWithEmployee[];
      setMembers(loadedMembers);

      if (loadedMembers.length > 0) {
        const { data: visits } = await supabase
          .from("toilet_visits")
          .select("id, shift_member_id, out_at, back_at")
          .is("back_at", null)
          .in(
            "shift_member_id",
            loadedMembers.map((m) => m.id)
          );
        setOpenVisits((visits ?? []) as OpenVisitRow[]);
      } else {
        setOpenVisits([]);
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
    loadData({ silent: false });
    scanRef.current?.focus();
  }, [loadData]);

  useEffect(() => {
    if (!shift?.id) return;
    const ch = supabase
      .channel(`toilet-${shift.id}-${selectedChamberId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "toilet_visits" }, (payload) => {
        const eventType = payload.eventType;
        const row = (payload.new ?? null) as Partial<OpenVisitRow> | null;
        if (row?.shift_member_id) {
          const member = membersRef.current.find((m) => m.id === row.shift_member_id);
          if (member) {
            const action: "out" | "back" | null =
              eventType === "INSERT" && !row.back_at
                ? "out"
                : eventType === "UPDATE" && row.back_at
                ? "back"
                : null;

            if (action) {
              const key = `${member.employee.username.toUpperCase()}:${action}`;
              const lastLocal = localActionRef.current.get(key) ?? 0;
              const isLocalEcho = Date.now() - lastLocal < 4000;

              if (!isLocalEcho) {
                const timestamp = action === "out" ? row.out_at : row.back_at;
                const timeStr = timestamp ? formatLondonTime(timestamp) : formatLondonTime(new Date().toISOString());
                const message =
                  action === "out"
                    ? `${member.employee.username} went to toilet (${timeStr}).`
                    : `${member.employee.username} is back from toilet (${timeStr}).`;

                setBanner({ kind: "ok", text: message });
                setNotifications((prev) => [
                  {
                    id: `${row.id ?? member.id}-${action}-${Date.now()}`,
                    username: member.employee.username,
                    action,
                    at: timestamp ?? new Date().toISOString(),
                  },
                  ...prev,
                ].slice(0, 10));
                playScanTone("success", soundEnabledRef.current);
              }
            }
          }
        }
        if (realtimeTimerRef.current) {
          clearTimeout(realtimeTimerRef.current);
        }
        realtimeTimerRef.current = setTimeout(() => {
          realtimeTimerRef.current = null;
          void loadData({ silent: true });
        }, 250);
      })
      .subscribe();
    return () => {
      if (realtimeTimerRef.current) {
        clearTimeout(realtimeTimerRef.current);
        realtimeTimerRef.current = null;
      }
      supabase.removeChannel(ch);
    };
  }, [supabase, shift?.id, selectedChamberId, loadData]);

  const openVisitByMember = useMemo(() => {
    const map = new Map<string, OpenVisitRow>();
    for (const v of openVisits) map.set(v.shift_member_id, v);
    return map;
  }, [openVisits]);

  async function handleToggle(username: string, action: "toggle" | "out" | "back" = "toggle") {
    if (!shift || !selectedChamberId) return;
    const cleaned = username.trim().toUpperCase();
    if (!cleaned) return;

    if (!navigator.onLine) {
      setBanner({ kind: "err", text: "Offline — NOT saved." });
      playScanTone("invalid", soundEnabled);
      return;
    }

    const { data, error } = await supabase.rpc("toggle_toilet_visit", {
      p_shift_id: shift.id,
      p_chamber_id: selectedChamberId,
      p_username: cleaned,
      p_action: action,
    });

    if (error) {
      setBanner({ kind: "err", text: error.message });
      playScanTone("invalid", soundEnabled);
    } else {
      const res = data as { status: string; message?: string };
      if (res.status === "out") {
        localActionRef.current.set(`${cleaned}:out`, Date.now());
        setBanner({ kind: "ok", text: `${cleaned} marked OUT.` });
        playScanTone("success", soundEnabled);
      } else if (res.status === "back") {
        localActionRef.current.set(`${cleaned}:back`, Date.now());
        setBanner({ kind: "ok", text: `${cleaned} marked BACK.` });
        playScanTone("success", soundEnabled);
      } else if (res.status === "duplicate") {
        setBanner({ kind: "warn", text: res.message ?? `${cleaned} already in that state.` });
        playScanTone("duplicate", soundEnabled);
      } else {
        setBanner({ kind: "err", text: res.message ?? `${cleaned} not found on this shift.` });
        playScanTone("unknown", soundEnabled);
      }
      await loadData();
    }

    setScanValue("");
    requestAnimationFrame(() => scanRef.current?.focus());
  }

  const currentlyOutMembers = useMemo(
    () => members.filter((m) => openVisitByMember.has(m.id)),
    [members, openVisitByMember]
  );

  async function handleCopyCurrentlyOut() {
    if (currentlyOutMembers.length === 0) return;

    const lines = [
      ["Username", "Station", "Out At"].join("\t"),
      ...currentlyOutMembers.map((m) => {
        const v = openVisitByMember.get(m.id);
        const station = m.new_station ?? m.station ?? "";
        const outAt = v ? formatLondonTime(v.out_at) : "";
        return [m.employee.username, station, outAt].join("\t");
      }),
    ];
    const tsv = lines.join("\n");

    let ok = false;
    try {
      await navigator.clipboard.writeText(tsv);
      ok = true;
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = tsv;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }

    if (ok) {
      setCopied(true);
      setBanner({
        kind: "ok",
        text: `Copied ${currentlyOutMembers.length} ${currentlyOutMembers.length === 1 ? "person" : "people"} currently on toilet break for Excel.`,
      });
      setTimeout(() => setCopied(false), 2000);
    } else {
      setBanner({ kind: "err", text: "Could not copy to clipboard." });
    }
  }

  const activeChamber = initialChambers.find((c) => c.id === selectedChamberId);
  const theme = getChamberTheme(activeChamber?.name);
  useSyncChamberTheme(activeChamber?.name);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Toilet Out / Back</h1>
          <p className="text-sm text-slate-600">
            Scan or tap once to toggle out/back · <span className="font-mono font-semibold">DD {shiftDate}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            value={shiftDate}
            onChange={(e) => setShiftDate(e.target.value)}
            className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium"
          />
          <button
            type="button"
            onClick={() => setSoundEnabled((v) => !v)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
          >
            {soundEnabled ? <Volume2 className="h-4 w-4 text-emerald-600" /> : <VolumeX className="h-4 w-4 text-slate-400" />}
            <span>{soundEnabled ? "Sound on" : "Muted"}</span>
          </button>
          <button
            type="button"
            onClick={() => loadData({ silent: false, forceShiftRpc: true })}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Mandatory privacy notice */}
      <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-950">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
        <span>
          <strong>Privacy enforced:</strong> No per-person counts, rankings, reports, or overtime
          alerts are recorded. Visits are not written to the action log and are automatically
          deleted when the shift closes.
        </span>
      </div>

      <div className="flex gap-2">
        {initialChambers.map((c) => {
          const cTheme = getChamberTheme(c.name);
          const isActive = c.id === selectedChamberId;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => setSelectedChamberId(c.id)}
              className={`min-h-[44px] rounded-xl border px-5 text-sm font-bold transition ${
                isActive ? cTheme.activeButton : cTheme.inactiveButton
              }`}
            >
              {c.name}
            </button>
          );
        })}
      </div>

      {/* Scan input */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleToggle(scanRef.current?.value ?? scanValue);
        }}
        className={`flex gap-2 rounded-2xl border p-4 shadow-sm ${theme.accentPanel}`}
      >
        <input
          ref={scanRef}
          type="text"
          autoFocus
          autoComplete="off"
          value={scanValue}
          onChange={(e) => setScanValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              handleToggle(e.currentTarget.value);
            }
          }}
          placeholder="Scan badge or type username to mark OUT / BACK…"
          className={`flex-1 min-h-[58px] rounded-xl border-2 bg-white px-4 font-mono text-lg font-bold uppercase focus:outline-none focus:ring-4 ${theme.scannerBorder}`}
        />
        <button
          type="submit"
          className="min-h-[58px] rounded-xl bg-slate-900 px-6 text-sm font-semibold text-white hover:bg-slate-800"
        >
          Toggle
        </button>
      </form>

      {banner && (
        <div
          role="alert"
          className={`rounded-xl border px-4 py-3 text-sm font-semibold ${
            banner.kind === "ok"
              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
              : banner.kind === "warn"
              ? "border-amber-300 bg-amber-50 text-amber-900"
              : "border-red-300 bg-red-50 text-red-900"
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Live self-service notifications (in-memory only) */}
      {notifications.length > 0 && (
        <section className="rounded-2xl border border-sky-200 bg-sky-50/70 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-sky-900">
              <Bell className="h-3.5 w-3.5 text-sky-700" />
              <span>Recent Live Updates ({notifications.length})</span>
            </div>
            <button
              type="button"
              onClick={() => setNotifications([])}
              className="rounded-lg border border-sky-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-sky-800 hover:bg-sky-100"
            >
              Clear
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {notifications.map((n) => (
              <span
                key={n.id}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${
                  n.action === "out"
                    ? "border-sky-300 bg-white text-sky-900"
                    : "border-emerald-300 bg-emerald-50 text-emerald-900"
                }`}
              >
                <span className="font-mono font-bold">{n.username}</span>
                <span>{n.action === "out" ? "OUT" : "BACK"}</span>
                <span className="font-normal opacity-75">{formatLondonTime(n.at)}</span>
              </span>
            ))}
          </div>
        </section>
      )}

      {/* Currently out (NO duration / NO overtime alerts) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Droplets className="h-4 w-4 text-sky-600" />
            <span>Currently out ({currentlyOutMembers.length})</span>
          </div>
          <button
            type="button"
            disabled={currentlyOutMembers.length === 0}
            onClick={handleCopyCurrentlyOut}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-600" />
                <span className="text-emerald-700">Copied!</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>Copy for Excel</span>
              </>
            )}
          </button>
        </div>
        {currentlyOutMembers.length === 0 ? (
          <p className="text-sm text-slate-500">Nobody is currently marked out.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {currentlyOutMembers.map((m) => {
                const v = openVisitByMember.get(m.id)!;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => handleToggle(m.employee.username, "back")}
                    className="inline-flex min-h-[48px] items-center gap-3 rounded-xl border border-sky-300 bg-sky-50 px-4 text-sm font-semibold text-sky-950 hover:bg-sky-100"
                  >
                    <span className="font-mono font-bold">{m.employee.username}</span>
                    <span className="text-xs text-sky-700">Out {formatLondonTime(v.out_at)}</span>
                    <span className="rounded-lg bg-sky-700 px-2.5 py-1 text-xs text-white">Mark Back</span>
                  </button>
                );
              })}
          </div>
        )}
      </section>

      {/* Quick tap list */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <h2 className="text-sm font-bold text-slate-900">All staff on shift (one-tap)</h2>
        <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
          {members.map((m) => {
            const isOut = openVisitByMember.has(m.id);
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => handleToggle(m.employee.username, isOut ? "back" : "out")}
                className={`flex min-h-[48px] items-center justify-between rounded-xl border px-3.5 text-sm font-semibold transition ${
                  isOut
                    ? "border-sky-400 bg-sky-50 text-sky-950"
                    : "border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100"
                }`}
              >
                <span className="font-mono">{m.employee.username}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                    isOut ? "bg-sky-700 text-white" : "bg-white text-slate-600 border border-slate-200"
                  }`}
                >
                  {isOut ? "Out → Back" : "Mark Out"}
                </span>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
