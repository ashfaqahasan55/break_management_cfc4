"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Coffee,
  Droplets,
  LogIn,
  LogOut,
  RefreshCw,
  Search,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { formatLondonTime, getDefaultShiftDate } from "@/lib/london-time";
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

export function MyBreakClient({ initialUsername }: { initialUsername?: string }) {
  const supabase = useMemo(() => createClient(), []);
  const [username, setUsername] = useState(initialUsername ?? "");
  const [loading, setLoading] = useState(false);
  const [breakSaving, setBreakSaving] = useState<1 | 2 | null>(null);
  const [breakNotices, setBreakNotices] = useState<Partial<Record<1 | 2, Notice>>>({});
  const [toiletSaving, setToiletSaving] = useState(false);
  const [toiletNotice, setToiletNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MyBreakResponse | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Tick every 15s so the break scan-out button unlocks right at 5 mins before break time.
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

        setResult(data as MyBreakResponse);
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

  const isOnScheduledBreak = useMemo(() => {
    if (!result?.found) return false;
    const b1 = result.first_break;
    const b2 = result.second_break;
    return Boolean(
      (b1 && b1.started_at && !b1.returned_at) ||
        (b2 && b2.started_at && !b2.returned_at)
    );
  }, [result]);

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
            // Backend closes any open restroom visit automatically when starting a break.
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

    const statusLabel =
      state.phase === "unassigned"
        ? "Not assigned yet"
        : state.phase === "completed"
        ? "Completed"
        : state.phase === "on_break"
        ? "On break now"
        : state.phase === "ready"
        ? "Ready to sign out"
        : "Scheduled";

    const statusBadgeClass =
      state.phase === "unassigned"
        ? "bg-slate-100 text-slate-600"
        : state.phase === "completed"
        ? "bg-slate-200 text-slate-700"
        : state.phase === "on_break"
        ? "bg-emerald-100 text-emerald-800"
        : state.phase === "ready"
        ? "bg-indigo-100 text-indigo-800"
        : "bg-sky-100 text-sky-800";

    const cardClass =
      state.phase === "on_break"
        ? "border-emerald-300 bg-emerald-50/70"
        : state.phase === "ready"
        ? "border-indigo-300 bg-indigo-50/60"
        : "border-slate-200 bg-slate-50";

    return (
      <div className={`rounded-xl border p-4 space-y-3 transition ${cardClass}`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Coffee
              className={`h-4 w-4 ${
                state.phase === "on_break"
                  ? "text-emerald-700"
                  : state.phase === "ready"
                  ? "text-indigo-700"
                  : "text-slate-500"
              }`}
            />
            <span className="text-xs font-bold uppercase tracking-wide text-slate-700">
              {title}
            </span>
          </div>
          <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${statusBadgeClass}`}>
            {statusLabel}
          </span>
        </div>

        <div className="flex items-baseline gap-2">
          <span className="font-mono text-3xl font-bold text-slate-900">
            {info ? formatLondonTime(info.starts_at) : "—"}
          </span>
          {info && (
            <span className="text-xs font-medium text-slate-500">({info.minutes} min)</span>
          )}
        </div>

        {selfBreakEnabled && state.phase === "locked" && state.opensAtIso && (
          <p className="rounded-lg border border-slate-200 bg-white/80 px-3 py-2 text-[11px] font-medium text-slate-600">
            Sign-out opens at{" "}
            <span className="font-mono font-semibold text-slate-800">
              {formatLondonTime(state.opensAtIso)}
            </span>{" "}
            ({SELF_BREAK_EARLY_MINUTES} mins before your break).
          </p>
        )}

        {selfBreakEnabled && state.phase === "ready" && (
          <div className="space-y-1.5">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => handleToggleBreak(breakNo, "start")}
              className="flex w-full min-h-[50px] items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-bold text-white shadow-xs transition hover:bg-indigo-700 active:bg-indigo-800 disabled:opacity-60"
            >
              <LogOut className="h-4 w-4" />
              <span>{isSaving ? "Signing out…" : `Sign Out for ${title}`}</span>
            </button>
            <p className="text-center text-[11px] text-slate-600">
              Tap when leaving for your scheduled {title.toLowerCase()}.
            </p>
          </div>
        )}

        {state.phase === "on_break" && info?.started_at && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-medium text-emerald-900">
              <span>
                Out at <span className="font-mono font-bold">{formatLondonTime(info.started_at)}</span>
              </span>
              {state.dueBackAtIso && (
                <span>
                  Due back{" "}
                  <span className="font-mono font-bold">{formatLondonTime(state.dueBackAtIso)}</span>
                </span>
              )}
            </div>
            {selfBreakEnabled && (
              <>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleToggleBreak(breakNo, "back")}
                  className="flex w-full min-h-[50px] items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-bold text-white shadow-xs transition hover:bg-emerald-700 active:bg-emerald-800 disabled:opacity-60"
                >
                  <LogIn className="h-4 w-4" />
                  <span>{isSaving ? "Signing in…" : `Sign Back In from ${title}`}</span>
                </button>
                <p className="text-center text-[11px] text-emerald-900/80">
                  Tap when you return from your {title.toLowerCase()}.
                </p>
              </>
            )}
          </div>
        )}

        {state.phase === "completed" && info?.started_at && info?.returned_at && (
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-600">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            <span>
              Signed out{" "}
              <span className="font-mono font-semibold text-slate-800">
                {formatLondonTime(info.started_at)}
              </span>{" "}
              · Back{" "}
              <span className="font-mono font-semibold text-slate-800">
                {formatLondonTime(info.returned_at)}
              </span>
            </span>
          </div>
        )}

        {notice && (
          <div
            role="status"
            className={`rounded-lg border px-3 py-2 text-xs font-medium ${
              notice.kind === "ok"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-red-200 bg-red-50 text-red-900"
            }`}
          >
            {notice.text}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-8">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white">
            <Clock className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">Check My Break</h1>
            <p className="text-xs text-slate-600">
              View your break times and sign out or back in for tonight.
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value.toUpperCase())}
              placeholder="Username (e.g. TEST001)"
              autoCapitalize="characters"
              autoComplete="off"
              className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white pl-9 pr-3 font-mono text-sm uppercase focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="min-h-[46px] rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {loading ? "Checking…" : "Check"}
          </button>
        </form>

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-900"
          >
            {error}
          </div>
        )}

        {result && !result.found && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
            {result.reason === "not_on_shift"
              ? "You are not listed on tonight's shift yet. Please check with your manager."
              : result.reason === "no_shift"
              ? "Tonight's shift has not been set up yet."
              : "Username not found. Check spelling and try again."}
          </div>
        )}

        {result && result.found && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-4">
              <div>
                <div className="font-mono text-lg font-bold text-slate-900">
                  {result.username}
                </div>
                <div className="text-xs text-slate-600">
                  {result.chamber_name ?? "Chamber"} · Station{" "}
                  <span className="font-mono font-semibold text-slate-900">
                    {result.station ?? "—"}
                  </span>{" "}
                  · <span className="uppercase">{result.shift_type}</span>
                </div>
              </div>

              <button
                type="button"
                disabled={loading}
                onClick={() => lookupBreak(result.username ?? username)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                <span>Refresh</span>
              </button>
            </div>

            {result.gone_at ? (
              <div className="rounded-xl border border-slate-200 bg-slate-100 p-4 text-sm font-medium text-slate-700">
                Marked as gone home for this shift.
              </div>
            ) : (
              <>
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Scheduled Breaks
                    </span>
                    {result.self_break_checkin_enabled !== false && (
                      <span className="text-[11px] text-slate-400">
                        Self sign-out opens {SELF_BREAK_EARLY_MINUTES}m before
                      </span>
                    )}
                  </div>
                  <div className="grid gap-3">
                    {renderBreakCard(1, "1st Break", result.first_break)}
                    {result.shift_type?.toLowerCase() !== "10pm" &&
                      result.shift_type?.toLowerCase() !== "infill" &&
                      renderBreakCard(2, "2nd Break", result.second_break)}
                  </div>
                </div>

                {/* Clear divider separating scheduled breaks from short restroom visit */}
                <div className="relative py-1">
                  <div className="absolute inset-0 flex items-center" aria-hidden="true">
                    <div className="w-full border-t border-slate-200" />
                  </div>
                  <div className="relative flex justify-center">
                    <span className="bg-white px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Short Unscheduled Visit
                    </span>
                  </div>
                </div>

                {/* Self-service Restroom Break toggle */}
                <div
                  className={`rounded-xl border p-4 space-y-3 ${
                    result.toilet_out_at
                      ? "border-sky-300 bg-sky-50"
                      : "border-slate-200 bg-white"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Droplets
                        className={`h-4 w-4 ${
                          result.toilet_out_at ? "text-sky-700" : "text-slate-500"
                        }`}
                      />
                      <span className="text-xs font-bold uppercase tracking-wide text-slate-700">
                        Restroom Break
                      </span>
                    </div>
                    {result.toilet_out_at && (
                      <span className="rounded-full bg-sky-200 px-2.5 py-0.5 text-[11px] font-semibold text-sky-900">
                        Away since {formatLondonTime(result.toilet_out_at)}
                      </span>
                    )}
                  </div>

                  {isOnScheduledBreak && !result.toilet_out_at ? (
                    <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] font-medium text-slate-500 text-center">
                      Unavailable while signed out on a scheduled break.
                    </p>
                  ) : (
                    <button
                      type="button"
                      disabled={toiletSaving || loading || breakSaving !== null}
                      onClick={handleToggleToilet}
                      className={`flex w-full min-h-[46px] items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition disabled:opacity-60 ${
                        result.toilet_out_at
                          ? "bg-sky-700 text-white shadow-xs hover:bg-sky-800 active:bg-sky-900"
                          : "border border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100 active:bg-slate-200"
                      }`}
                    >
                      {result.toilet_out_at ? (
                        <>
                          <CheckCircle2 className="h-4 w-4" />
                          <span>{toiletSaving ? "Updating…" : "End Restroom Break"}</span>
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
                      ? "Tap when you return to your station to update the live board."
                      : "Separate from your scheduled break. Tap before leaving your station."}
                  </p>

                  {toiletNotice && (
                    <div
                      role="status"
                      className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                        toiletNotice.kind === "ok"
                          ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                          : "border-red-200 bg-red-50 text-red-900"
                      }`}
                    >
                      {toiletNotice.text}
                    </div>
                  )}
                </div>
              </>
            )}

            {checkedAt && (
              <p className="text-center text-[11px] text-slate-400">
                Last checked at {checkedAt} (Europe/London)
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
