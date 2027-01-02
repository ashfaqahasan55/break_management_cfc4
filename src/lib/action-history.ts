export interface HistoryEntry {
  id: string;
  label: string;
  timestamp: number;
  undo: () => Promise<void>;
  redo?: () => Promise<void>;
}

export interface ActionHistoryState {
  /** Most recent action at index 0. */
  past: HistoryEntry[];
  /** Most recently undone action at index 0. */
  future: HistoryEntry[];
  maxSize: number;
}

export function createHistoryState(maxSize = 20): ActionHistoryState {
  return { past: [], future: [], maxSize };
}

export function pushHistoryEntry(
  state: ActionHistoryState,
  entry: HistoryEntry
): ActionHistoryState {
  return {
    ...state,
    past: [entry, ...state.past].slice(0, state.maxSize),
    future: [],
  };
}

export function popUndoEntry(state: ActionHistoryState): {
  entry: HistoryEntry | null;
  nextState: ActionHistoryState;
} {
  if (state.past.length === 0) {
    return { entry: null, nextState: state };
  }
  const [entry, ...rest] = state.past;
  return {
    entry,
    nextState: {
      ...state,
      past: rest,
      future: entry.redo ? [entry, ...state.future].slice(0, state.maxSize) : state.future,
    },
  };
}

export function popRedoEntry(state: ActionHistoryState): {
  entry: HistoryEntry | null;
  nextState: ActionHistoryState;
} {
  if (state.future.length === 0) {
    return { entry: null, nextState: state };
  }
  const [entry, ...rest] = state.future;
  return {
    entry,
    nextState: {
      ...state,
      past: [entry, ...state.past].slice(0, state.maxSize),
      future: rest,
    },
  };
}

export function splitUndoToIndex(
  state: ActionHistoryState,
  index: number
): {
  entriesToUndo: HistoryEntry[];
  remainingPast: HistoryEntry[];
} {
  if (index < 0 || index >= state.past.length) {
    return { entriesToUndo: [], remainingPast: state.past };
  }
  return {
    entriesToUndo: state.past.slice(0, index + 1),
    remainingPast: state.past.slice(index + 1),
  };
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  const tag = el.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return Boolean(el.isContentEditable);
}

export function formatRelativeTime(timestamp: number, now: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (diffSec < 10) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h ago`;
}
