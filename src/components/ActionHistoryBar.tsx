"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, History, RotateCcw, RotateCw } from "lucide-react";
import { formatRelativeTime, type HistoryEntry } from "@/lib/action-history";

interface ActionHistoryBarProps {
  past: HistoryEntry[];
  future: HistoryEntry[];
  disabled?: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onUndoTo: (index: number) => void;
}

export function ActionHistoryBar({
  past,
  future,
  disabled = false,
  onUndo,
  onRedo,
  onUndoTo,
}: ActionHistoryBarProps) {
  const [open, setOpen] = useState(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [open]);

  const canUndo = past.length > 0 && !disabled;
  const canRedo = future.length > 0 && !disabled;
  const undoTitle = past[0] ? `Undo: ${past[0].label} (Ctrl/⌘+Z)` : "Nothing to undo (Ctrl/⌘+Z)";
  const redoTitle = future[0]
    ? `Redo: ${future[0].label} (Ctrl/⌘+Shift+Z)`
    : "Nothing to redo (Ctrl/⌘+Shift+Z)";

  return (
    <div className="relative inline-flex items-center" ref={containerRef}>
      <div className="inline-flex items-center overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xs">
        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo}
          title={undoTitle}
          aria-label={undoTitle}
          className="inline-flex min-h-[38px] items-center gap-1.5 px-2.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Undo</span>
          {past.length > 0 && (
            <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-slate-600">
              {past.length}
            </span>
          )}
        </button>

        <div className="h-5 w-px bg-slate-200" />

        <button
          type="button"
          onClick={onRedo}
          disabled={!canRedo}
          title={redoTitle}
          aria-label={redoTitle}
          className="inline-flex min-h-[38px] items-center gap-1 px-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <RotateCw className="h-3.5 w-3.5" />
        </button>

        <div className="h-5 w-px bg-slate-200" />

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          disabled={past.length === 0 || disabled}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="Recent action history"
          title="View recent actions & undo multiple steps"
          className="inline-flex min-h-[38px] items-center px-1.5 text-slate-500 transition-colors hover:bg-slate-50 hover:text-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      </div>

      {open && past.length > 0 && (
        <div
          role="menu"
          aria-label="Undo history"
          className="absolute right-0 top-full z-40 mt-1.5 w-72 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
          onMouseLeave={() => setHoveredIdx(null)}
        >
          <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3 py-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-600">
              <History className="h-3.5 w-3.5 text-slate-500" />
              Recent actions ({past.length})
            </span>
            <span className="text-[10px] text-slate-400">Click to rewind</span>
          </div>

          <ul className="max-h-72 overflow-y-auto py-1">
            {past.map((entry, idx) => {
              const highlighted = hoveredIdx !== null && idx <= hoveredIdx;
              const stepCount = idx + 1;
              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={disabled}
                    onMouseEnter={() => setHoveredIdx(idx)}
                    onClick={() => {
                      setOpen(false);
                      setHoveredIdx(null);
                      onUndoTo(idx);
                    }}
                    className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors ${
                      highlighted
                        ? "bg-amber-50 text-amber-950"
                        : "text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-semibold">{entry.label}</div>
                      <div className="mt-0.5 text-[10px] text-slate-400">
                        {formatRelativeTime(entry.timestamp)}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                        highlighted
                          ? "bg-amber-200 text-amber-950"
                          : "bg-slate-100 text-slate-500"
                      }`}
                    >
                      {stepCount === 1 ? "Undo" : `Undo ${stepCount}`}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="border-t border-slate-100 bg-slate-50/70 px-3 py-1.5 text-[10px] text-slate-500">
            Shortcuts: <kbd className="rounded bg-white px-1 py-0.5 font-mono shadow-xs">Ctrl/⌘+Z</kbd> undo
            {future.length > 0 && (
              <>
                {" · "}
                <kbd className="rounded bg-white px-1 py-0.5 font-mono shadow-xs">Ctrl/⌘+⇧+Z</kbd> redo
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface UndoToastProps {
  label: string;
  secondsLeft: number;
  disabled?: boolean;
  onUndo: () => void;
  onDismiss: () => void;
  moreCount?: number;
}

export function UndoToast({
  label,
  secondsLeft,
  disabled = false,
  onUndo,
  onDismiss,
  moreCount = 0,
}: UndoToastProps) {
  if (secondsLeft <= 0) return null;
  return (
    <div className="no-print fixed bottom-5 right-5 z-50 flex items-center gap-4 rounded-2xl border border-slate-700 bg-slate-900 px-5 py-3.5 text-sm text-white shadow-2xl">
      <div className="min-w-0">
        <div className="font-semibold">{label}</div>
        {moreCount > 0 && (
          <div className="text-[11px] text-slate-400">
            +{moreCount} earlier {moreCount === 1 ? "step" : "steps"} in Undo history
          </div>
        )}
      </div>
      <button
        type="button"
        disabled={disabled}
        onClick={onUndo}
        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
      >
        <RotateCcw className="h-4 w-4" />
        <span>Undo ({secondsLeft}s)</span>
      </button>
      <button
        type="button"
        onClick={onDismiss}
        className="rounded-lg p-1.5 text-base text-slate-400 hover:bg-slate-800 hover:text-white"
        aria-label="Dismiss undo"
      >
        ✕
      </button>
    </div>
  );
}
