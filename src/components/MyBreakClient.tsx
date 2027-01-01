"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Coffee,
  Droplets,
  LogIn,
  LogOut,
  RefreshCw,
  Search,
  Snowflake,
  Sun,
  UserRound,
  X,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { formatLondonTime, getDefaultShiftDate } from "@/lib/london-time";
import { getChamberTheme } from "@/lib/chamber-theme";
import {
  getSelfBreakState,
  SELF_BREAK_EARLY_MINUTES,
  type SelfBreakSlot,
} from "@/lib/my-break-utils";

interface MyBreakResponse {
  found: boolean;
  reason?: string;
  username?: string;
  shift_date?: string;
  chamber_name?: string;
  station?: string | null;
  shift_type?: string;
  expected_end_at?: string | null;
  gone_at?: string | null;
  toilet_out_at?: string | null;
  self_break_checkin_enabled?: boolean;
  first_break?: SelfBreakSlot | null;
  second_break?: SelfBreakSlot | null;
}

interface ToggleToiletResponse {
  status:
    | "out"
    | "back"
    | "duplicate"
    | "invalid"
    | "unknown"
    | "no_shift"
    | "not_on_shift"
    | "gone_home";
  username?: string;
  toilet_out_at?: string | null;
  back_at?: string | null;
  message?: string;
}

interface ToggleBreakResponse {
  status:
    | "started"
    | "back"
    | "duplicate"
    | "disabled"
    | "too_early"
    | "not_started"
    | "no_break"
    | "invalid"
    | "unknown"
    | "no_shift"
    | "not_on_shift"
    | "gone_home";
  username?: string;
  break_no?: 1 | 2;
  started_at?: string | null;
  returned_at?: string | null;
  starts_at?: string | null;
  message?: string;
}

type Notice = { kind: "ok" | "err"; text: string };

const STORAGE_KEY = "bp_my_break_last_username";

function formatRelativeMinutes(targetIso: string | null | undefined, nowMs: number): {
  minutes: number;
  label: string;
  overdue: boolean;
} | null {
  if (!targetIso) return null;
  const targetMs = new Date(targetIso).getTime();
  if (Number.isNaN(targetMs)) return null;
  const diffMs = targetMs - nowMs;
  const absMin = Math.floor(Math.abs(diffMs) / 60_000);
  if (diffMs >= 0) {
    const mins = Math.max(0, Math.ceil(diffMs / 60_000));
    if (mins === 0) return { minutes: 0, label: "now", overdue: false };
    if (mins < 60) return { minutes: mins, label: `${mins}m`, overdue: false };
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return { minutes: mins, label: m > 0 ? `${h}h ${m}m` : `${h}h`, overdue: false };
  }
  if (absMin === 0) return { minutes: 0, label: "due now", overdue: true };
  return { minutes: -absMin, label: `${absMin}m ago`, overdue: true };
}

function formatElapsedMinutes(sinceIso: string | null | undefined, nowMs: number): string {
  if (!sinceIso) return "0m";
  const sinceMs = new Date(sinceIso).getTime();
  if (Number.isNaN(sinceMs)) return "0m";
  const mins = Math.max(0, Math.floor((nowMs - sinceMs) / 60_000));
  if (mins < 1) return "<1m";
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function MyBreakClient({ initialUsername }: { initialUsername?: string }) {
  const supabase = useMemo(() => createClient(), []);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [username, setUsername] = useState(initialUsername ?? "");
  const [showSwitchForm, setShowSwitchForm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [breakSaving, setBreakSaving] = useState<1 | 2 | null>(null);
  const [breakNotices, setBreakNotices] = useState<Partial<Record<1 | 2, Notice>>>({});
  const [toiletSaving, setToiletSaving] = useState(false);
  const [toiletNotice, setToiletNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MyBreakResponse | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [breakChangeNotice, setBreakChangeNotice] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const lastBreaksRef = useRef<{
    username: string;
    b1: string | null;
    b2: string | null;
  } | null>(null);

  // Tick every 15s so countdowns and the 5-min early sign-out window stay accurate.
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const lookupBreak = useCallback(
    async (raw: string) => {
      const clean = raw.trim().toUpperCase();
      if (!clean) {
        setError("Enter your username.");
        return;
      }

      setError(null);
      setToiletNotice(null);
      setBreakNotices({});
      setLoading(true);
      try {
        try {
          window.localStorage.setItem(STORAGE_KEY, clean);
        } catch {
          // ignore storage errors
        }

        const { data, error: rpcError } = await supabase.rpc("get_my_break", {
          p_username: clean,
          p_shift_date: getDefaultShiftDate(),
        });

        if (rpcError) {
          setError(rpcError.message);
          setResult(null);
          return;
        }

        const parsed = data as MyBreakResponse;
        if (parsed.found) {
          const uname = parsed.username ?? clean;
          const nextB1 = parsed.first_break?.starts_at ?? null;
          const nextB2 = parsed.second_break?.starts_at ?? null;
          const prev = lastBreaksRef.current;
          if (prev && prev.username === uname) {
            const changes: string[] = [];
            if (prev.b1 && nextB1 && prev.b1 !== nextB1) {
              changes.push(
                `1st Break moved ${formatLondonTime(prev.b1)} → ${formatLondonTime(nextB1)}`
              );
            }
            if (prev.b2 && nextB2 && prev.b2 !== nextB2) {
              changes.push(
                `2nd Break moved ${formatLondonTime(prev.b2)} → ${formatLondonTime(nextB2)}`
              );
            }
            if (changes.length > 0) {
              setBreakChangeNotice(changes.join(" · "));
            } else {
              setBreakChangeNotice(null);
            }
          } else {
            setBreakChangeNotice(null);
          }
          lastBreaksRef.current = { username: uname, b1: nextB1, b2: nextB2 };
          setShowSwitchForm(false);
          setUsername(uname);
        } else {
          lastBreaksRef.current = null;
          setBreakChangeNotice(null);
        }
        setResult(parsed);
        const now = new Date();
        setNowMs(now.getTime());
        setCheckedAt(formatLondonTime(now.toISOString()));
      } catch {
        setError("Could not check break right now. Check your connection and try again.");
      } finally {
        setLoading(false);
      }
    },
    [supabase]
  );

  useEffect(() => {
    if (initialUsername) {
      lookupBreak(initialUsername);
      return;
    }
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) {
        setUsername(saved);
        lookupBreak(saved);
      }
    } catch {
      // ignore
    }
  }, [initialUsername, lookupBreak]);

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === "visible" && result?.found && result.username) {
        lookupBreak(result.username);
      }
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [lookupBreak, result?.found, result?.username]);

  useEffect(() => {
    if (showSwitchForm) {
      const id = window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 40);
      return () => window.clearTimeout(id);
    }
  }, [showSwitchForm]);

  const chamberTheme = useMemo(
    () => getChamberTheme(result?.found ? result.chamber_name : null),
    [result]
  );

  const hasSecondBreakCard = useMemo(() => {
    if (!result?.found) return false;
    const st = result.shift_type?.toLowerCase();
    return st !== "10pm" && st !== "infill";
  }, [result]);

  const isOnScheduledBreak = useMemo(() => {
    if (!result?.found) return false;
    const b1 = result.first_break;
    const b2 = result.second_break;
    return Boolean(
      (b1 && b1.started_at && !b1.returned_at) ||
        (b2 && b2.started_at && !b2.returned_at)
    );
  }, [result]);

  const activeStatusBanner = useMemo(() => {
    if (!result?.found || result.gone_at) return null;

    if (result.toilet_out_at) {
      return {
        tone: "sky" as const,
        title: "Restroom break active",
        detail: `Away ${formatElapsedMinutes(result.toilet_out_at, nowMs)} · started ${formatLondonTime(
          result.toilet_out_at
        )}`,
      };
    }

    const s1 = getSelfBreakState(result.first_break, nowMs, SELF_BREAK_EARLY_MINUTES);
    const s2 = hasSecondBreakCard
      ? getSelfBreakState(result.second_break, nowMs, SELF_BREAK_EARLY_MINUTES)
      : null;

    if (s1.phase === "on_break") {
      const rel = formatRelativeMinutes(s1.dueBackAtIso, nowMs);
      return {
        tone: rel?.overdue ? ("rose" as const) : ("emerald" as const),
        title: "On 1st Break",
        detail: s1.dueBackAtIso
          ? rel?.overdue
            ? `Due back at ${formatLondonTime(s1.dueBackAtIso)} (${rel.label})`
            : `Due back at ${formatLondonTime(s1.dueBackAtIso)} · in ${rel?.label ?? "—"}`
          : "Tap Sign Back In when you return",
      };
    }

    if (s2?.phase === "on_break") {
      const rel = formatRelativeMinutes(s2.dueBackAtIso, nowMs);
      return {
        tone: rel?.overdue ? ("rose" as const) : ("emerald" as const),
        title: "On 2nd Break",
        detail: s2.dueBackAtIso
          ? rel?.overdue
            ? `Due back at ${formatLondonTime(s2.dueBackAtIso)} (${rel.label})`
            : `Due back at ${formatLondonTime(s2.dueBackAtIso)} · in ${rel?.label ?? "—"}`
          : "Tap Sign Back In when you return",
      };
    }

    if (result.self_break_checkin_enabled !== false) {
      if (s1.phase === "ready" && result.first_break) {
        return {
          tone: "indigo" as const,
          title: "1st Break ready",
          detail: `Scheduled ${formatLondonTime(result.first_break.starts_at)} · tap Sign Out below`,
        };
      }
      if (s2?.phase === "ready" && result.second_break) {
        return {
          tone: "indigo" as const,
          title: "2nd Break ready",
          detail: `Scheduled ${formatLondonTime(result.second_break.starts_at)} · tap Sign Out below`,
        };
      }
    }

    return null;
  }, [result, nowMs, hasSecondBreakCard]);

  async function handleToggleBreak(breakNo: 1 | 2, action: "start" | "back") {
    const targetUsername = result?.username ?? username.trim().toUpperCase();
    if (!targetUsername || !result?.found || result.gone_at) return;

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setBreakNotices((prev) => ({
        ...prev,
        [breakNo]: {
          kind: "err",
          text: "You appear to be offline. Please check your connection and try again.",
        },
      }));
      return;
    }

    const field = breakNo === 1 ? "first_break" : "second_break";
    const label = breakNo === 1 ? "1st Break" : "2nd Break";

    setBreakSaving(breakNo);
    setBreakNotices((prev) => {
      const next = { ...prev };
      delete next[breakNo];
      return next;
    });
    setToiletNotice(null);

    try {
      const { data, error: rpcError } = await supabase.rpc("toggle_my_break", {
        p_username: targetUsername,
        p_break_no: breakNo,
        p_action: action,
        p_shift_date: getDefaultShiftDate(),
      });

      if (rpcError) {
        setBreakNotices((prev) => ({
          ...prev,
          [breakNo]: { kind: "err", text: rpcError.message },
        }));
        return;
      }

      const res = data as ToggleBreakResponse;
      if (res.status === "started") {
        const startedAt = res.started_at ?? new Date().toISOString();
        setResult((prev) => {
          if (!prev) return prev;
          const current = prev[field];
          return {
            ...prev,
            toilet_out_at: null,
            [field]: current ? { ...current, started_at: startedAt } : current,
          };
        });
        const minutes = result[field]?.minutes ?? 0;
        const dueBackText =
          minutes > 0
            ? ` Due back at ${formatLondonTime(
                new Date(new Date(startedAt).getTime() + minutes * 60_000).toISOString()
              )}.`
            : "";
        setBreakNotices((prev) => ({
          ...prev,
          [breakNo]: {
            kind: "ok",
            text: `${label} signed out at ${formatLondonTime(startedAt)}.${dueBackText}`,
          },
        }));
      } else if (res.status === "back") {
        const returnedAt = res.returned_at ?? new Date().toISOString();
        setResult((prev) => {
          if (!prev) return prev;
          const current = prev[field];
          return {
            ...prev,
            [field]: current
              ? {
                  ...current,
                  started_at: res.started_at ?? current.started_at,
                  returned_at: returnedAt,
                }
              : current,
          };
        });
        setBreakNotices((prev) => ({
          ...prev,
          [breakNo]: {
            kind: "ok",
            text: `${label} signed back in at ${formatLondonTime(returnedAt)}. Welcome back!`,
          },
        }));
      } else if (res.status === "duplicate") {
        setResult((prev) => {
          if (!prev) return prev;
          const current = prev[field];
          return {
            ...prev,
            [field]: current
              ? {
                  ...current,
                  started_at: res.started_at ?? current.started_at,
                  returned_at: res.returned_at ?? current.returned_at,
                }
              : current,
          };
        });
        setBreakNotices((prev) => ({
          ...prev,
          [breakNo]: {
            kind: "ok",
            text: res.message ?? `${label} status is already up to date.`,
          },
        }));
      } else if (res.status === "disabled") {
        setResult((prev) => (prev ? { ...prev, self_break_checkin_enabled: false } : prev));
        setBreakNotices((prev) => ({
          ...prev,
          [breakNo]: {
            kind: "err",
            text:
              res.message ??
              "Self-service break sign-in/out is currently disabled. Please see your manager.",
          },
        }));
      } else {
        setBreakNotices((prev) => ({
          ...prev,
          [breakNo]: {
            kind: "err",
            text: res.message ?? `Could not update ${label} right now.`,
          },
        }));
      }

      const now = new Date();
      setNowMs(now.getTime());
      setCheckedAt(formatLondonTime(now.toISOString()));
    } catch {
      setBreakNotices((prev) => ({
        ...prev,
        [breakNo]: {
          kind: "err",
          text: `Could not update ${label} right now. Please try again.`,
        },
      }));
    } finally {
      setBreakSaving(null);
    }
  }

  async function handleToggleToilet() {
    const targetUsername = result?.username ?? username.trim().toUpperCase();
    if (!targetUsername || !result?.found || result.gone_at) return;

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setToiletNotice({
        kind: "err",
        text: "You appear to be offline. Please check your connection and try again.",
      });
      return;
    }

    const isCurrentlyOut = Boolean(result.toilet_out_at);
    const desiredAction = isCurrentlyOut ? "back" : "out";

    setToiletSaving(true);
    setToiletNotice(null);
    try {
      const { data, error: rpcError } = await supabase.rpc("toggle_my_toilet_visit", {
        p_username: targetUsername,
        p_action: desiredAction,
        p_shift_date: getDefaultShiftDate(),
      });

      if (rpcError) {
        setToiletNotice({ kind: "err", text: rpcError.message });
        return;
      }

      const res = data as ToggleToiletResponse;
      if (res.status === "out") {
        const outAt = res.toilet_out_at ?? new Date().toISOString();
        setResult((prev) => (prev ? { ...prev, toilet_out_at: outAt } : prev));
        setToiletNotice({
          kind: "ok",
          text: `Restroom break started at ${formatLondonTime(outAt)}. Managers have been updated.`,
        });
      } else if (res.status === "back") {
        const backAt = res.back_at ?? new Date().toISOString();
        setResult((prev) => (prev ? { ...prev, toilet_out_at: null } : prev));
        setToiletNotice({
          kind: "ok",
          text: `Restroom break ended at ${formatLondonTime(backAt)}. Managers have been updated.`,
        });
      } else if (res.status === "duplicate") {
        setResult((prev) => (prev ? { ...prev, toilet_out_at: res.toilet_out_at ?? null } : prev));
        setToiletNotice({
          kind: "ok",
          text: res.message ?? "Your restroom break status is already up to date.",
        });
      } else {
        setToiletNotice({
          kind: "err",
          text: res.message ?? "Could not update your restroom break right now.",
        });
      }
      const now = new Date();
      setNowMs(now.getTime());
      setCheckedAt(formatLondonTime(now.toISOString()));
    } catch {
      setToiletNotice({
        kind: "err",
        text: "Could not update restroom break right now. Please try again.",
      });
    } finally {
      setToiletSaving(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    lookupBreak(username);
  }

  function renderBreakCard(
    breakNo: 1 | 2,
    title: string,
    info: SelfBreakSlot | null | undefined
  ) {
    const state = getSelfBreakState(info, nowMs, SELF_BREAK_EARLY_MINUTES);
    const notice = breakNotices[breakNo];
    const isSaving = breakSaving === breakNo;
    const isBusy = breakSaving !== null || loading || toiletSaving;
    const selfBreakEnabled = result?.self_break_checkin_enabled !== false;

    const startsCountdown =
      state.phase === "locked" ? formatRelativeMinutes(info?.starts_at, nowMs) : null;
    const opensCountdown =
      state.phase === "locked" ? formatRelativeMinutes(state.opensAtIso, nowMs) : null;
    const dueBackCountdown =
      state.phase === "on_break" ? formatRelativeMinutes(state.dueBackAtIso, nowMs) : null;

    const statusLabel =
      state.phase === "unassigned"
        ? "Not assigned"
        : state.phase === "completed"
        ? "Done"
        : state.phase === "on_break"
        ? dueBackCountdown?.overdue
          ? "Due back now"
          : "On break"
        : state.phase === "ready"
        ? "Open now"
        : "Upcoming";

    const statusBadgeClass =
      state.phase === "unassigned"
        ? "bg-slate-100 text-slate-600"
        : state.phase === "completed"
        ? "bg-emerald-50 text-emerald-700 border border-emerald-200/80"
        : state.phase === "on_break"
        ? dueBackCountdown?.overdue
          ? "bg-rose-100 text-rose-900 border border-rose-200"
          : "bg-emerald-100 text-emerald-900 border border-emerald-200"
        : state.phase === "ready"
        ? "bg-indigo-100 text-indigo-900 border border-indigo-200"
        : "bg-slate-100 text-slate-700 border border-slate-200/80";

    const cardClass =
      state.phase === "on_break"
        ? dueBackCountdown?.overdue
          ? "border-rose-300 bg-rose-50/60 shadow-sm"
          : "border-emerald-300 bg-emerald-50/60 shadow-sm"
        : state.phase === "ready"
        ? "border-indigo-300 bg-white shadow-sm ring-1 ring-indigo-500/15"
        : "border-slate-200/90 bg-white shadow-xs";

    const accentBarClass =
      state.phase === "on_break"
        ? dueBackCountdown?.overdue
          ? "bg-rose-500"
          : "bg-emerald-500"
        : state.phase === "ready"
        ? "bg-indigo-600"
        : state.phase === "completed"
        ? "bg-emerald-400"
        : "bg-slate-200";

    return (
      <section
        className={`relative overflow-hidden rounded-2xl border p-4 space-y-3 transition ${cardClass}`}
      >
        <span aria-hidden="true" className={`absolute inset-x-0 top-0 h-1 ${accentBarClass}`} />

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <div className="flex items-center gap-2">
            <span
              className={`flex h-7 w-7 items-center justify-center rounded-lg ${
                state.phase === "on_break"
                  ? dueBackCountdown?.overdue
                    ? "bg-rose-100 text-rose-700"
                    : "bg-emerald-100 text-emerald-700"
                  : state.phase === "ready"
                  ? "bg-indigo-100 text-indigo-700"
                  : "bg-slate-100 text-slate-500"
              }`}
            >
              <Coffee className="h-4 w-4" />
            </span>
            <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
              {title}
            </span>
          </div>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${statusBadgeClass}`}
          >
            {state.phase === "completed" && <CheckCircle2 className="h-3 w-3" />}
            <span>{statusLabel}</span>
          </span>
        </div>

        <div className="flex items-end justify-between gap-3">
          <div className="flex items-baseline gap-2">
            <span
              className={`font-mono text-3xl font-bold tracking-tight tabular-nums ${
                state.phase === "unassigned" ? "text-slate-300" : "text-slate-900"
              }`}
            >
              {info ? formatLondonTime(info.starts_at) : "—"}
            </span>
            {info && (
              <span className="text-xs font-semibold text-slate-500">{info.minutes} min</span>
            )}
          </div>

          {state.phase === "locked" && startsCountdown && !startsCountdown.overdue && (
            <span className="rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-semibold tabular-nums text-slate-600">
              in {startsCountdown.label}
            </span>
          )}
          {state.phase === "on_break" && dueBackCountdown && (
            <span
              className={`rounded-lg px-2 py-1 text-[11px] font-bold tabular-nums ${
                dueBackCountdown.overdue
                  ? "bg-rose-100 text-rose-800"
                  : "bg-emerald-100 text-emerald-800"
              }`}
            >
              {dueBackCountdown.overdue
                ? `${dueBackCountdown.label}`
                : `${dueBackCountdown.label} left`}
            </span>
          )}
        </div>

        {selfBreakEnabled && state.phase === "locked" && state.opensAtIso && (
          <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2 text-[11px] text-slate-600">
            <span>
              Sign-out opens{" "}
              <span className="font-mono font-bold tabular-nums text-slate-900">
                {formatLondonTime(state.opensAtIso)}
              </span>
            </span>
            {opensCountdown && !opensCountdown.overdue && (
              <span className="font-semibold tabular-nums text-slate-500">
                in {opensCountdown.label}
              </span>
            )}
          </div>
        )}

        {selfBreakEnabled && state.phase === "ready" && (
          <button
            type="button"
            disabled={isBusy}
            onClick={() => handleToggleBreak(breakNo, "start")}
            className="flex w-full min-h-[52px] items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-bold text-white shadow-sm transition hover:bg-indigo-700 active:scale-[0.99] active:bg-indigo-800 disabled:opacity-60"
          >
            <LogOut className="h-4 w-4" />
            <span>{isSaving ? "Signing out…" : `Sign Out for ${title}`}</span>
          </button>
        )}

        {state.phase === "on_break" && info?.started_at && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between rounded-xl bg-white/80 border border-slate-200/70 px-3 py-2 text-xs text-slate-700">
              <span>
                Out{" "}
                <span className="font-mono font-bold tabular-nums text-slate-900">
                  {formatLondonTime(info.started_at)}
                </span>
              </span>
              {state.dueBackAtIso && (
                <span>
                  Due back{" "}
                  <span
                    className={`font-mono font-bold tabular-nums ${
                      dueBackCountdown?.overdue ? "text-rose-700" : "text-emerald-800"
                    }`}
                  >
                    {formatLondonTime(state.dueBackAtIso)}
                  </span>
                </span>
              )}
            </div>
            {selfBreakEnabled && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleToggleBreak(breakNo, "back")}
                className={`flex w-full min-h-[52px] items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold text-white shadow-sm transition active:scale-[0.99] disabled:opacity-60 ${
                  dueBackCountdown?.overdue
                    ? "bg-rose-600 hover:bg-rose-700 active:bg-rose-800"
                    : "bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800"
                }`}
              >
                <LogIn className="h-4 w-4" />
                <span>{isSaving ? "Signing back in…" : `Sign Back In`}</span>
              </button>
            )}
          </div>
        )}

        {state.phase === "completed" && info?.started_at && info?.returned_at && (
          <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2 text-[11px] font-medium text-slate-600">
            <span>
              Out{" "}
              <span className="font-mono font-semibold tabular-nums text-slate-900">
                {formatLondonTime(info.started_at)}
              </span>
            </span>
            <span className="text-slate-300">→</span>
            <span>
              Back{" "}
              <span className="font-mono font-semibold tabular-nums text-slate-900">
                {formatLondonTime(info.returned_at)}
              </span>
            </span>
          </div>
        )}

        {notice && (
          <div
            role="status"
            className={`rounded-xl border px-3 py-2.5 text-xs font-medium ${
              notice.kind === "ok"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-red-200 bg-red-50 text-red-900"
            }`}
          >
            {notice.text}
          </div>
        )}
      </section>
    );
  }

  function renderLookupForm(compact: boolean) {
    return (
      <form onSubmit={handleSubmit} className="flex gap-2">
        <div className="relative flex-1 min-w-0">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            ref={inputRef}
            type="text"
            inputMode="text"
            enterKeyHint="search"
            value={username}
            onChange={(e) => setUsername(e.target.value.toUpperCase())}
            placeholder="Username (e.g. TEST001)"
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            className={`w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 font-mono text-base font-semibold uppercase text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:normal-case placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15 ${
              compact ? "min-h-[44px]" : "min-h-[50px]"
            }`}
          />
        </div>
        <button
          type="submit"
          disabled={loading}
          className={`shrink-0 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white shadow-xs transition hover:bg-slate-800 active:scale-[0.98] disabled:opacity-50 ${
            compact ? "min-h-[44px]" : "min-h-[50px] px-5"
          }`}
        >
          {loading ? "Checking…" : "Check"}
        </button>
      </form>
    );
  }

  return (
    <div
      className={`min-h-screen transition-colors duration-200 ${
        result?.found ? chamberTheme.pageBg : "bg-slate-50"
      }`}
    >
      {/* Compact sticky mobile header */}
      <header
        className={`sticky top-0 z-20 border-b backdrop-blur-sm transition-colors duration-200 ${
          result?.found ? chamberTheme.headerSurface : "border-slate-200/90 bg-white/95"
        }`}
      >
        {result?.found && (chamberTheme.isChill || chamberTheme.isAmbient) && (
          <div aria-hidden="true" className={`h-1 w-full ${chamberTheme.headerStrip}`} />
        )}
        <div className="mx-auto flex max-w-md items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white shadow-xs transition-colors ${
                result?.found && chamberTheme.isChill
                  ? "bg-sky-600"
                  : result?.found && chamberTheme.isAmbient
                  ? "bg-orange-500"
                  : "bg-slate-900"
              }`}
            >
              {result?.found && chamberTheme.isChill ? (
                <Snowflake className="h-4 w-4" />
              ) : result?.found && chamberTheme.isAmbient ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Clock className="h-4 w-4" />
              )}
            </div>
            <div className="min-w-0">
              <div className="truncate text-sm font-bold leading-tight text-slate-900">
                My Break
              </div>
              <div className="truncate text-[11px] font-medium leading-tight text-slate-500">
                CFC4 · Night Shift
              </div>
            </div>
          </div>

          {result?.found && (
            <button
              type="button"
              disabled={loading}
              aria-label="Refresh break times"
              onClick={() => lookupBreak(result.username ?? username)}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 text-xs font-semibold text-white shadow-xs transition hover:bg-slate-800 active:scale-95 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>{loading ? "Refreshing…" : "Refresh"}</span>
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-md px-4 pt-4 pb-10 space-y-4">
        {/* Initial lookup view when no user is loaded */}
        {!result?.found && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4 mt-4">
            <div className="space-y-1">
              <h1 className="text-xl font-bold tracking-tight text-slate-900">
                Check My Break
              </h1>
              <p className="text-sm text-slate-600">
                Enter your username to view tonight&apos;s break times and sign out or back in.
              </p>
            </div>
            {renderLookupForm(false)}
          </div>
        )}

        {/* Break time changed notice */}
        {result?.found && breakChangeNotice && (
          <div
            role="status"
            className="flex items-start justify-between gap-2 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-950 shadow-xs"
          >
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wide text-amber-800">
                Break time updated
              </div>
              <div className="mt-0.5 tabular-nums">{breakChangeNotice}</div>
            </div>
            <button
              type="button"
              aria-label="Dismiss update notice"
              onClick={() => setBreakChangeNotice(null)}
              className="rounded-lg p-1 text-amber-700 hover:bg-amber-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-xs font-medium text-red-900"
          >
            {error}
          </div>
        )}

        {result && !result.found && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm font-medium text-amber-950">
            {result.reason === "not_on_shift"
              ? "You are not listed on tonight's shift yet. Please check with your manager."
              : result.reason === "no_shift"
              ? "Tonight's shift has not been set up yet."
              : "Username not found. Check spelling and try again."}
          </div>
        )}

        {result && result.found && (
          <>
            {/* Compact identity card */}
            <section className="rounded-2xl border border-slate-200/90 bg-white px-4 py-3.5 shadow-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-mono text-xl font-bold tracking-tight text-slate-900">
                    {result.username}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                    {result.chamber_name && (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${chamberTheme.badge}`}
                      >
                        {chamberTheme.isChill ? (
                          <Snowflake className="h-3 w-3" />
                        ) : chamberTheme.isAmbient ? (
                          <Sun className="h-3 w-3" />
                        ) : null}
                        <span>{result.chamber_name}</span>
                      </span>
                    )}
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                      Station{" "}
                      <span className="font-mono font-bold text-slate-900">
                        {result.station ?? "—"}
                      </span>
                    </span>
                    {result.shift_type && (
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold uppercase text-slate-600">
                        {result.shift_type}
                      </span>
                    )}
                  </div>
                </div>

                {result.expected_end_at && (
                  <div className="shrink-0 text-right">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Ends
                    </div>
                    <div className="font-mono text-sm font-bold tabular-nums text-slate-800">
                      {formatLondonTime(result.expected_end_at)}
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* At-a-glance live status banner when active */}
            {activeStatusBanner && (
              <div
                role="status"
                className={`rounded-2xl border px-4 py-3 flex items-center gap-3 shadow-xs ${
                  activeStatusBanner.tone === "emerald"
                    ? "border-emerald-300 bg-emerald-600 text-white"
                    : activeStatusBanner.tone === "rose"
                    ? "border-rose-400 bg-rose-600 text-white"
                    : activeStatusBanner.tone === "sky"
                    ? "border-sky-300 bg-sky-700 text-white"
                    : "border-indigo-300 bg-indigo-600 text-white"
                }`}
              >
                <span className="flex h-2.5 w-2.5 shrink-0 rounded-full bg-white animate-pulse" />
                <div className="min-w-0">
                  <div className="text-sm font-bold leading-tight">
                    {activeStatusBanner.title}
                  </div>
                  <div className="text-xs text-white/90 tabular-nums leading-snug">
                    {activeStatusBanner.detail}
                  </div>
                </div>
              </div>
            )}

            {result.gone_at ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-5 text-center space-y-1 shadow-xs">
                <div className="text-sm font-bold text-slate-800">Signed off for tonight</div>
                <div className="text-xs text-slate-500">
                  Marked as gone home at{" "}
                  <span className="font-mono font-semibold text-slate-700">
                    {formatLondonTime(result.gone_at)}
                  </span>
                  .
                </div>
              </div>
            ) : (
              <>
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between px-0.5">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Scheduled Breaks
                    </span>
                    {result.self_break_checkin_enabled !== false && (
                      <span className="text-[11px] text-slate-500">
                        Opens {SELF_BREAK_EARLY_MINUTES}m before
                      </span>
                    )}
                  </div>
                  <div className="grid gap-3">
                    {renderBreakCard(1, "1st Break", result.first_break)}
                    {hasSecondBreakCard && renderBreakCard(2, "2nd Break", result.second_break)}
                  </div>
                </div>

                {/* Clear divider separating scheduled breaks from short restroom visit */}
                <div className="relative py-1">
                  <div className="absolute inset-0 flex items-center" aria-hidden="true">
                    <div className="w-full border-t border-slate-200/90" />
                  </div>
                  <div className="relative flex justify-center">
                    <span className="rounded-full bg-slate-100/90 px-3 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      Short Visit
                    </span>
                  </div>
                </div>

                {/* Self-service Restroom Break card */}
                <section
                  className={`rounded-2xl border p-4 space-y-3 shadow-xs transition ${
                    result.toilet_out_at
                      ? "border-sky-300 bg-sky-50/90 ring-1 ring-sky-500/15"
                      : "border-slate-200/90 bg-white"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`flex h-7 w-7 items-center justify-center rounded-lg ${
                          result.toilet_out_at
                            ? "bg-sky-200/80 text-sky-800"
                            : "bg-slate-100 text-slate-500"
                        }`}
                      >
                        <Droplets className="h-4 w-4" />
                      </span>
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
                        Restroom Break
                      </span>
                    </div>
                    {result.toilet_out_at && (
                      <span className="rounded-full bg-sky-200 px-2.5 py-0.5 text-[11px] font-bold tabular-nums text-sky-900">
                        Away {formatElapsedMinutes(result.toilet_out_at, nowMs)}
                      </span>
                    )}
                  </div>

                  {isOnScheduledBreak && !result.toilet_out_at ? (
                    <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-medium text-slate-500 text-center">
                      Unavailable while signed out on a scheduled break.
                    </p>
                  ) : (
                    <button
                      type="button"
                      disabled={toiletSaving || loading || breakSaving !== null}
                      onClick={handleToggleToilet}
                      className={`flex w-full min-h-[50px] items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold transition active:scale-[0.99] disabled:opacity-60 ${
                        result.toilet_out_at
                          ? "bg-sky-700 text-white shadow-sm hover:bg-sky-800 active:bg-sky-900"
                          : "border border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100 active:bg-slate-200"
                      }`}
                    >
                      {result.toilet_out_at ? (
                        <>
                          <CheckCircle2 className="h-4 w-4" />
                          <span>{toiletSaving ? "Updating…" : "Back from Restroom"}</span>
                        </>
                      ) : (
                        <>
                          <Droplets className="h-4 w-4 text-sky-600" />
                          <span>{toiletSaving ? "Updating…" : "Start Restroom Break"}</span>
                        </>
                      )}
                    </button>
                  )}

                  <p className="text-center text-[11px] text-slate-500">
                    {result.toilet_out_at
                      ? `Started at ${formatLondonTime(result.toilet_out_at)} · tap when back at station.`
                      : "Separate from scheduled breaks · updates the live board."}
                  </p>

                  {toiletNotice && (
                    <div
                      role="status"
                      className={`rounded-xl border px-3 py-2.5 text-xs font-medium ${
                        toiletNotice.kind === "ok"
                          ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                          : "border-red-200 bg-red-50 text-red-900"
                      }`}
                    >
                      {toiletNotice.text}
                    </div>
                  )}
                </section>
              </>
            )}

            <div className="pt-2 space-y-2 text-center">
              {checkedAt && (
                <p className="text-[11px] tabular-nums text-slate-400">
                  Last updated {checkedAt} · Europe/London
                </p>
              )}

              {showSwitchForm ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-600">
                      Change username
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowSwitchForm(false)}
                      className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                      aria-label="Close change username form"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {renderLookupForm(true)}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowSwitchForm(true)}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-400 transition hover:text-slate-600"
                >
                  <UserRound className="h-3 w-3" />
                  <span>Not {result.username}? Change username</span>
                </button>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
