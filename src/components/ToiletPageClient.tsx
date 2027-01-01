"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Barcode, CheckCircle2, RefreshCw, Search, Volume2, VolumeX, XCircle } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { formatLondonTime } from "@/lib/london-time";
import { normalizeUsername } from "@/lib/paste-parser";
import { playScanTone } from "@/lib/sound";
import { compareStrings, compareTimestamps } from "@/lib/sort-utils";
import type { Chamber, Shift, ShiftMemberWithEmployee } from "@/lib/types";

interface OpenToiletVisit {
  id: string;
  shift_member_id: string;
  out_at: string;
}

export function ToiletPageClient({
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
  const [openVisits, setOpenVisits] = useState<OpenToiletVisit[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const scanRef = useRef<HTMLInputElement | null>(null);
  const [scanValue, setScanValue] = useState("");
  const [search, setSearch] = useState("");
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadData = useCallback(
    async (dateISO: string, chamberId: string) => {
      if (!chamberId) {
        setLoading(false);
        return;
      }
      setLoading(true);

      try {
        const { data: sData, error: sErr } = await supabase
          .from("shifts")
          .select("*")
          .eq("shift_date", dateISO)
          .maybeSingle();

        if (sErr || !sData) {
          setShift(null);
          setMembers([]);
          setOpenVisits([]);
          return;
        }
        const loadedShift = sData as Shift;
        setShift(loadedShift);

        const { data: mRows } = await supabase
          .from("shift_members")
          .select("*, employee:employees(*)")
          .eq("shift_id", loadedShift.id)
          .eq("chamber_id", chamberId)
          .is("gone_at", null)
          .order("created_at", { ascending: true });

        const loadedMembers = (mRows ?? []) as ShiftMemberWithEmployee[];
        setMembers(loadedMembers);

        if (loadedMembers.length > 0) {
          const { data: vRows } = await supabase
            .from("toilet_visits")
            .select("id, shift_member_id, out_at")
            .in(
              "shift_member_id",
              loadedMembers.map((m) => m.id)
            )
            .is("back_at", null);
          setOpenVisits((vRows ?? []) as OpenToiletVisit[]);
        } else {
          setOpenVisits([]);
        }
      } finally {
        setLoading(false);
      }
    },
    [supabase]
  );

  useEffect(() => {
    loadData(shiftDate, selectedChamberId);
  }, [shiftDate, selectedChamberId, loadData]);

  useEffect(() => {
    scanRef.current?.focus();
  }, [selectedChamberId, shiftDate]);

  useEffect(() => {
    if (!shift?.id) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const channel = supabase
      .channel(`toilet-${shift.id}-${selectedChamberId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "toilet_visits" },
        () => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            timer = null;
            void loadData(shiftDate, selectedChamberId);
          }, 250);
        }
      )
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [supabase, shift?.id, selectedChamberId, shiftDate, loadData]);

  const openByMember = useMemo(() => {
    const map = new Map<string, OpenToiletVisit>();
    for (const v of openVisits) map.set(v.shift_member_id, v);
    return map;
  }, [openVisits]);

  async function toggleMember(member: ShiftMemberWithEmployee) {
    if (!navigator.onLine) {
      setBanner({ kind: "err", text: "Offline — tap NOT saved." });
      playScanTone("invalid", soundEnabled);
      return;
    }

    setSaving(true);
    try {
      const { data, error } = await supabase.rpc("toggle_toilet_visit", {
        p_shift_member_id: member.id,
      });
      if (error) {
        setBanner({ kind: "err", text: error.message });
        playScanTone("invalid", soundEnabled);
        return;
      }

      const res = data as { status: string; message?: string };
      if (res.status === "out") {
        setBanner({ kind: "ok", text: `${member.employee.username} marked OUT.` });
        playScanTone("success", soundEnabled);
      } else if (res.status === "back") {
        setBanner({ kind: "ok", text: `${member.employee.username} marked BACK.` });
        playScanTone("success", soundEnabled);
      } else {
        setBanner({ kind: "err", text: res.message ?? "Could not update." });
        playScanTone("invalid", soundEnabled);
      }
      await loadData(shiftDate, selectedChamberId);
    } finally {
      setSaving(false);
    }
  }

  async function handleScan(rawInput?: string) {
    const raw = rawInput ?? scanRef.current?.value ?? scanValue;
    const username = normalizeUsername(raw);
    setScanValue("");
    requestAnimationFrame(() => scanRef.current?.focus());

    if (!username) return;
    const match = members.find((m) => normalizeUsername(m.employee.username) === username);
    if (!match) {
      setBanner({ kind: "err", text: `${username} is not on this chamber's shift.` });
      playScanTone("unknown", soundEnabled);
      return;
    }
    await toggleMember(match);
  }

  const outMembers = useMemo(
    () =>
      members
        .filter((m) => openByMember.has(m.id))
        .sort((a, b) => {
          const visitCmp = compareTimestamps(
            openByMember.get(a.id)?.out_at,
            openByMember.get(b.id)?.out_at,
            "asc"
          );
          return visitCmp !== 0
            ? visitCmp
            : compareStrings(a.employee.username, b.employee.username, "asc");
        }),
    [members, openByMember]
  );

  const filteredMembers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return members
      .filter((m) => {
        if (!q) return true;
        return (
          m.employee.username.toLowerCase().includes(q) ||
          (m.employee.display_name ?? "").toLowerCase().includes(q)
        );
      })
      .sort((a, b) => compareStrings(a.employee.username, b.employee.username, "asc"));
  }, [members, search]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Toilet</h1>
          <p className="text-sm text-slate-600">
            One scan or tap marks Out or Back. No per-person counts or reports are kept; visits
            delete automatically when the shift closes.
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
            onClick={() => loadData(shiftDate, selectedChamberId)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Chamber switcher */}
      <div className="flex gap-2">
        {initialChambers.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setSelectedChamberId(c.id)}
            className={`min-h-[44px] rounded-xl px-5 text-sm font-bold ${
              c.id === selectedChamberId
                ? "bg-slate-900 text-white"
                : "border border-slate-200 bg-white text-slate-700"
            }`}
          >
            {c.name}
          </button>
        ))}
      </div>

      {banner && (
        <div
          role="alert"
          className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-sm font-semibold ${
            banner.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-red-200 bg-red-50 text-red-900"
          }`}
        >
          {banner.kind === "ok" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <XCircle className="h-4 w-4 shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {/* Barcode Scan Box */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-800">
            <Barcode className="h-4 w-4" />
            <span>Scan badge (Enter or Tab)</span>
          </div>
          <button
            type="button"
            onClick={() => setSoundEnabled((v) => !v)}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-700"
          >
            {soundEnabled ? <Volume2 className="h-3.5 w-3.5 text-emerald-600" /> : <VolumeX className="h-3.5 w-3.5" />}
            <span>{soundEnabled ? "Sound on" : "Muted"}</span>
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleScan();
          }}
          className="flex gap-2"
        >
          <input
            ref={scanRef}
            type="text"
            autoComplete="off"
            autoFocus
            disabled={saving}
            value={scanValue}
            onChange={(e) => setScanValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                handleScan(e.currentTarget.value);
              }
            }}
            placeholder="Scan or type username and press Enter…"
            className="flex-1 min-h-[56px] rounded-xl border-2 border-slate-900 bg-slate-50 px-4 font-mono text-lg font-bold uppercase focus:bg-white focus:outline-none"
          />
          <button
            type="submit"
            disabled={saving}
            className="min-h-[56px] rounded-xl bg-slate-900 px-6 text-sm font-semibold text-white hover:bg-slate-800"
          >
            Go
          </button>
        </form>
      </section>

      {/* Currently Out */}
      <section className="rounded-2xl border border-amber-200 bg-amber-50/60 p-5 space-y-3">
        <div className="text-sm font-bold text-amber-950">
          Currently Out ({outMembers.length})
        </div>
        {outMembers.length === 0 ? (
          <p className="text-xs text-amber-900/75">Nobody currently out.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {outMembers.map((m) => {
              const visit = openByMember.get(m.id)!;
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={saving}
                  onClick={() => toggleMember(m)}
                  className="flex min-h-[60px] items-center justify-between rounded-xl border border-amber-300 bg-white px-4 py-3 text-left shadow-xs hover:bg-amber-50"
                >
                  <div>
                    <div className="font-mono text-base font-bold text-slate-900">
                      {m.employee.username}
                    </div>
                    <div className="text-xs text-slate-500">Out at {formatLondonTime(visit.out_at)}</div>
                  </div>
                  <span className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white">
                    Mark Back
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Quick Tap Grid */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold text-slate-900">All Staff ({filteredMembers.length})</h2>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search username…"
              className="min-h-[38px] rounded-lg border border-slate-300 pl-9 pr-3 text-sm"
            />
          </div>
        </div>

        {!shift ? (
          <p className="text-sm text-slate-500">No shift found for DD {shiftDate}. Create it in Shift Setup first.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
            {filteredMembers.map((m) => {
              const isOut = openByMember.has(m.id);
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={saving}
                  onClick={() => toggleMember(m)}
                  className={`flex min-h-[54px] items-center justify-between rounded-xl border px-3.5 py-2.5 text-left transition ${
                    isOut
                      ? "border-amber-400 bg-amber-50 text-amber-950"
                      : "border-slate-200 bg-slate-50 text-slate-900 hover:bg-slate-100"
                  }`}
                >
                  <span className="font-mono text-sm font-bold">{m.employee.username}</span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      isOut ? "bg-amber-200 text-amber-950" : "bg-white text-slate-600 border border-slate-200"
                    }`}
                  >
                    {isOut ? "Toilet (Tap Back)" : "Tap Out"}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
