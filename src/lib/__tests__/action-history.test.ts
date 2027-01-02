import { describe, expect, it } from "vitest";
import {
  createHistoryState,
  formatRelativeTime,
  isEditableTarget,
  popRedoEntry,
  popUndoEntry,
  pushHistoryEntry,
  splitUndoToIndex,
  type HistoryEntry,
} from "../action-history";

function makeEntry(id: string, withRedo = false): HistoryEntry {
  return {
    id,
    label: `Action ${id}`,
    timestamp: 1_000_000,
    undo: async () => {},
    redo: withRedo ? async () => {} : undefined,
  };
}

describe("action-history helpers", () => {
  it("pushes newest entry first and respects maxSize", () => {
    let state = createHistoryState(2);
    state = pushHistoryEntry(state, makeEntry("1"));
    state = pushHistoryEntry(state, makeEntry("2"));
    state = pushHistoryEntry(state, makeEntry("3"));

    expect(state.past.map((e) => e.id)).toEqual(["3", "2"]);
  });

  it("clears future redo stack when a new action is pushed", () => {
    let state = createHistoryState(5);
    state = pushHistoryEntry(state, makeEntry("1", true));
    state = popUndoEntry(state).nextState;
    expect(state.future.map((e) => e.id)).toEqual(["1"]);

    state = pushHistoryEntry(state, makeEntry("2", true));
    expect(state.future).toEqual([]);
  });

  it("pops undo and pushes redo only when redo callback exists", () => {
    let state = createHistoryState(5);
    state = pushHistoryEntry(state, makeEntry("no-redo", false));
    state = pushHistoryEntry(state, makeEntry("with-redo", true));

    const first = popUndoEntry(state);
    expect(first.entry?.id).toBe("with-redo");
    expect(first.nextState.future.map((e) => e.id)).toEqual(["with-redo"]);

    const second = popUndoEntry(first.nextState);
    expect(second.entry?.id).toBe("no-redo");
    expect(second.nextState.future.map((e) => e.id)).toEqual(["with-redo"]);

    const redone = popRedoEntry(second.nextState);
    expect(redone.entry?.id).toBe("with-redo");
    expect(redone.nextState.past.map((e) => e.id)).toEqual(["with-redo"]);
    expect(redone.nextState.future).toEqual([]);
  });

  it("splits history correctly for multi-step rewind", () => {
    let state = createHistoryState(10);
    state = pushHistoryEntry(state, makeEntry("1"));
    state = pushHistoryEntry(state, makeEntry("2"));
    state = pushHistoryEntry(state, makeEntry("3"));

    const split = splitUndoToIndex(state, 1);
    expect(split.entriesToUndo.map((e) => e.id)).toEqual(["3", "2"]);
    expect(split.remainingPast.map((e) => e.id)).toEqual(["1"]);

    expect(splitUndoToIndex(state, -1).entriesToUndo).toEqual([]);
    expect(splitUndoToIndex(state, 5).entriesToUndo).toEqual([]);
  });

  it("detects editable targets for keyboard shortcut guarding", () => {
    expect(isEditableTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: "textarea" } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: "SELECT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: "BUTTON" } as unknown as EventTarget)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it("formats relative timestamps cleanly", () => {
    const base = 1_000_000;
    expect(formatRelativeTime(base, base + 5_000)).toBe("just now");
    expect(formatRelativeTime(base, base + 25_000)).toBe("25s ago");
    expect(formatRelativeTime(base, base + 120_000)).toBe("2m ago");
    expect(formatRelativeTime(base, base + 7_200_000)).toBe("2h ago");
  });
});
