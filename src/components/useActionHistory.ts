"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  createHistoryState,
  isEditableTarget,
  popRedoEntry,
  popUndoEntry,
  pushHistoryEntry,
  splitUndoToIndex,
  type ActionHistoryState,
  type HistoryEntry,
} from "@/lib/action-history";

interface UseActionHistoryOptions {
  maxSize?: number;
  toastSeconds?: number;
  /** Optional guard returning an error message if undo/redo cannot run right now (e.g. offline). */
  canRun?: () => string | null;
  /** Called once after a successful undo, redo, or multi-step rollback. */
  onAfterChange: () => Promise<void>;
  onStatus: (message: string) => void;
  onError: (message: string) => void;
  setBusy?: (busy: boolean) => void;
  /** When true, keyboard shortcuts are temporarily ignored (e.g. while saving). */
  busy?: boolean;
}

function makeHistoryId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function useActionHistory({
  maxSize = 20,
  toastSeconds = 10,
  canRun,
  onAfterChange,
  onStatus,
  onError,
  setBusy,
  busy = false,
}: UseActionHistoryOptions) {
  const [state, setState] = useState<ActionHistoryState>(() => createHistoryState(maxSize));
  const [toastSecondsLeft, setToastSecondsLeft] = useState(0);
  const stateRef = useRef(state);
  const inFlightRef = useRef(false);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    if (toastSecondsLeft <= 0) return;
    const t = setTimeout(() => setToastSecondsLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(t);
  }, [toastSecondsLeft]);

  const push = useCallback(
    (label: string, undo: () => Promise<void>, redo?: () => Promise<void>) => {
      const entry: HistoryEntry = {
        id: makeHistoryId(),
        label,
        timestamp: Date.now(),
        undo,
        redo,
      };
      setState((prev) => {
        const next = pushHistoryEntry(prev, entry);
        stateRef.current = next;
        return next;
      });
      setToastSecondsLeft(toastSeconds);
    },
    [toastSeconds]
  );

  const dismissToast = useCallback(() => {
    setToastSecondsLeft(0);
  }, []);

  const clear = useCallback(() => {
    const empty = createHistoryState(maxSize);
    stateRef.current = empty;
    setState(empty);
    setToastSecondsLeft(0);
  }, [maxSize]);

  const undo = useCallback(async () => {
    if (inFlightRef.current) return;
    const current = stateRef.current;
    const { entry, nextState } = popUndoEntry(current);
    if (!entry) return;

    const blocked = canRun?.();
    if (blocked) {
      onError(blocked);
      return;
    }

    inFlightRef.current = true;
    setBusy?.(true);
    try {
      await entry.undo();
      stateRef.current = nextState;
      setState(nextState);
      setToastSecondsLeft(0);
      onStatus(`Undid: ${entry.label}`);
      await onAfterChange();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to undo action.");
    } finally {
      inFlightRef.current = false;
      setBusy?.(false);
    }
  }, [canRun, onAfterChange, onError, onStatus, setBusy]);

  const redo = useCallback(async () => {
    if (inFlightRef.current) return;
    const current = stateRef.current;
    const { entry, nextState } = popRedoEntry(current);
    if (!entry || !entry.redo) return;

    const blocked = canRun?.();
    if (blocked) {
      onError(blocked);
      return;
    }

    inFlightRef.current = true;
    setBusy?.(true);
    try {
      await entry.redo();
      stateRef.current = nextState;
      setState(nextState);
      setToastSecondsLeft(0);
      onStatus(`Redid: ${entry.label}`);
      await onAfterChange();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to redo action.");
    } finally {
      inFlightRef.current = false;
      setBusy?.(false);
    }
  }, [canRun, onAfterChange, onError, onStatus, setBusy]);

  const undoTo = useCallback(
    async (index: number) => {
      if (inFlightRef.current) return;
      const current = stateRef.current;
      const { entriesToUndo } = splitUndoToIndex(current, index);
      if (entriesToUndo.length === 0) return;

      if (entriesToUndo.length === 1) {
        await undo();
        return;
      }

      const blocked = canRun?.();
      if (blocked) {
        onError(blocked);
        return;
      }

      inFlightRef.current = true;
      setBusy?.(true);
      let completedCount = 0;
      const newFutureAdditions: HistoryEntry[] = [];
      let workingPast = [...current.past];
      let failedMessage: string | null = null;

      try {
        for (const entry of entriesToUndo) {
          try {
            await entry.undo();
            completedCount += 1;
            workingPast = workingPast.slice(1);
            if (entry.redo) {
              newFutureAdditions.unshift(entry);
            }
          } catch (err) {
            failedMessage = err instanceof Error ? err.message : "Failed to undo action.";
            break;
          }
        }

        const nextState: ActionHistoryState = {
          ...current,
          past: workingPast,
          future: [...newFutureAdditions, ...current.future].slice(0, current.maxSize),
        };
        stateRef.current = nextState;
        setState(nextState);
        setToastSecondsLeft(0);

        if (failedMessage) {
          if (completedCount > 0) {
            onError(
              `Undid ${completedCount} of ${entriesToUndo.length} steps, then stopped: ${failedMessage}`
            );
            await onAfterChange();
          } else {
            onError(failedMessage);
          }
        } else {
          onStatus(`Undid ${completedCount} steps.`);
          await onAfterChange();
        }
      } finally {
        inFlightRef.current = false;
        setBusy?.(false);
      }
    },
    [canRun, onAfterChange, onError, onStatus, setBusy, undo]
  );

  // Global Cmd/Ctrl+Z (Undo) and Cmd/Ctrl+Shift+Z or Ctrl+Y (Redo)
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (busy || inFlightRef.current) return;
      if (isEditableTarget(e.target)) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;

      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) {
        if (stateRef.current.past.length === 0) return;
        e.preventDefault();
        void undo();
      } else if ((key === "z" && e.shiftKey) || (key === "y" && !e.shiftKey && !e.metaKey)) {
        if (stateRef.current.future.length === 0) return;
        e.preventDefault();
        void redo();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busy, redo, undo]);

  return {
    past: state.past,
    future: state.future,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    latest: state.past[0] ?? null,
    toastSecondsLeft,
    push,
    undo,
    redo,
    undoTo,
    clear,
    dismissToast,
  };
}
