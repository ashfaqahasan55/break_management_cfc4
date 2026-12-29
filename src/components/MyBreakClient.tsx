"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Clock, Droplets, RefreshCw, Search } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { formatLondonTime, getDefaultShiftDate } from "@/lib/london-time";

interface BreakSlotInfo {
  starts_at: string;
  minutes: number;
  started_at: string | null;
  returned_at: string | null;
}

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
  first_break?: BreakSlotInfo | null;
  second_break?: BreakSlotInfo | null;
}

interface ToggleToiletResponse {
  status: "out" | "back" | "duplicate" | "invalid" | "unknown" | "no_shift" | "not_on_shift" | "gone_home";
  username?: string;
  toilet_out_at?: string | null;
  back_at?: string | null;
  message?: string;
}

const STORAGE_KEY = "bp_my_break_last_username";

export function MyBreakClient({ initialUsername }: { initialUsername?: string }) {
  const supabase = useMemo(() => createClient(), []);
  const [username, setUsername] = useState(initialUsername ?? "");
  const [loading, setLoading] = useState(false);
  const [toiletSaving, setToiletSaving] = useState(false);
  const [toiletNotice, setToiletNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MyBreakResponse | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);

  const lookupBreak = useCallback(
    async (raw: string) => {
      const clean = raw.trim().toUpperCase();
      if (!clean) {
        setError("Enter your username.");
        return;
      }

      setError(null);
      setToiletNotice(null);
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
        setCheckedAt(formatLondonTime(new Date().toISOString()));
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

  async function handleToggleToilet() {
    const targetUsername = result?.username ?? username.trim().toUpperCase();
    if (!targetUsername || !result?.found || result.gone_at) return;

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setToiletNotice({ kind: "err", text: "You appear to be offline. Please check your connection and try again." });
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
          text: `Marked on toilet break at ${formatLondonTime(outAt)}. Managers have been notified.`,
        });
      } else if (res.status === "back") {
        const backAt = res.back_at ?? new Date().toISOString();
        setResult((prev) => (prev ? { ...prev, toilet_out_at: null } : prev));
        setToiletNotice({
          kind: "ok",
          text: `Marked back at ${formatLondonTime(backAt)}. Managers have been notified.`,
        });
      } else if (res.status === "duplicate") {
        setResult((prev) => (prev ? { ...prev, toilet_out_at: res.toilet_out_at ?? null } : prev));
        setToiletNotice({
          kind: "ok",
          text: res.message ?? "Your toilet break status is already up to date.",
        });
      } else {
        setToiletNotice({
          kind: "err",
          text: res.message ?? "Could not update your toilet break right now.",
        });
      }
      setCheckedAt(formatLondonTime(new Date().toISOString()));
    } catch {
      setToiletNotice({
        kind: "err",
        text: "Could not update toilet break right now. Please try again.",
      });
    } finally {
      setToiletSaving(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    lookupBreak(username);
  }

  function renderBreakCard(title: string, info: BreakSlotInfo | null | undefined) {
    const statusLabel = !info
      ? "Not assigned yet"
      : info.returned_at
      ? "Completed"
      : info.started_at
      ? "On break now"
      : "Scheduled";

    const statusBadgeClass = !info
      ? "bg-slate-100 text-slate-600"
      : info.returned_at
      ? "bg-slate-200 text-slate-700"
      : info.started_at
      ? "bg-emerald-100 text-emerald-800"
      : "bg-sky-100 text-sky-800";

    return (
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase tracking-wide text-slate-600">
            {title}
          </span>
          <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${statusBadgeClass}`}>
            {statusLabel}
          </span>
        </div>
        <div className="mt-2 flex items-baseline gap-2">
          <span className="font-mono text-3xl font-bold text-slate-900">
            {info ? formatLondonTime(info.starts_at) : "—"}
          </span>
          {info && (
            <span className="text-xs font-medium text-slate-500">({info.minutes} min)</span>
          )}
        </div>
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
              Enter your username to see your latest break times for tonight.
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
                <div className="grid gap-3">
                  {renderBreakCard("1st Break", result.first_break)}
                  {result.shift_type?.toLowerCase() !== "10pm" &&
                    result.shift_type?.toLowerCase() !== "infill" &&
                    renderBreakCard("2nd Break", result.second_break)}
                </div>

                {/* Self-service Toilet Break toggle */}
                <div
                  className={`rounded-xl border p-4 space-y-3 ${
                    result.toilet_out_at
                      ? "border-sky-300 bg-sky-50"
                      : "border-slate-200 bg-slate-50"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Droplets className={`h-4 w-4 ${result.toilet_out_at ? "text-sky-700" : "text-slate-600"}`} />
                      <span className="text-xs font-bold uppercase tracking-wide text-slate-700">
                        Toilet Break
                      </span>
                    </div>
                    {result.toilet_out_at && (
                      <span className="rounded-full bg-sky-200 px-2.5 py-0.5 text-[11px] font-semibold text-sky-900">
                        Out at {formatLondonTime(result.toilet_out_at)}
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={toiletSaving || loading}
                    onClick={handleToggleToilet}
                    className={`flex w-full min-h-[52px] items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold text-white shadow-xs transition disabled:opacity-60 ${
                      result.toilet_out_at
                        ? "bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800"
                        : "bg-sky-600 hover:bg-sky-700 active:bg-sky-800"
                    }`}
                  >
                    {result.toilet_out_at ? (
                      <>
                        <CheckCircle2 className="h-5 w-5" />
                        <span>{toiletSaving ? "Updating…" : "I'm Back from Toilet"}</span>
                      </>
                    ) : (
                      <>
                        <Droplets className="h-5 w-5" />
                        <span>{toiletSaving ? "Updating…" : "Going to Toilet"}</span>
                      </>
                    )}
                  </button>

                  <p className="text-center text-[11px] text-slate-600">
                    {result.toilet_out_at
                      ? "Tap when you return to your station to notify managers."
                      : "Tap when leaving for the toilet so managers are updated automatically."}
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
