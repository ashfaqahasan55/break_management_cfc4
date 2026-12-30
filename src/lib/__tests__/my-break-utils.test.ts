import { describe, expect, it } from "vitest";
import { getSelfBreakState } from "../my-break-utils";

describe("getSelfBreakState", () => {
  const baseSlot = {
    starts_at: "2026-12-30T22:00:00.000Z",
    minutes: 30,
    started_at: null,
    returned_at: null,
  };

  it("returns unassigned when slot is missing", () => {
    expect(getSelfBreakState(null, Date.parse("2026-12-30T21:00:00.000Z"))).toEqual({
      phase: "unassigned",
      opensAtIso: null,
      dueBackAtIso: null,
    });
  });

  it("stays locked more than 5 minutes before scheduled break", () => {
    const state = getSelfBreakState(baseSlot, Date.parse("2026-12-30T21:54:59.000Z"));
    expect(state.phase).toBe("locked");
    expect(state.opensAtIso).toBe("2026-12-30T21:55:00.000Z");
  });

  it("unlocks exactly 5 minutes before scheduled break", () => {
    const state = getSelfBreakState(baseSlot, Date.parse("2026-12-30T21:55:00.000Z"));
    expect(state.phase).toBe("ready");
  });

  it("stays ready after scheduled break time until started", () => {
    const state = getSelfBreakState(baseSlot, Date.parse("2026-12-30T22:10:00.000Z"));
    expect(state.phase).toBe("ready");
  });

  it("returns on_break with dueBackAtIso when started", () => {
    const state = getSelfBreakState(
      { ...baseSlot, started_at: "2026-12-30T21:58:00.000Z" },
      Date.parse("2026-12-30T22:05:00.000Z")
    );
    expect(state.phase).toBe("on_break");
    expect(state.dueBackAtIso).toBe("2026-12-30T22:28:00.000Z");
  });

  it("returns completed when returned_at is set", () => {
    const state = getSelfBreakState(
      {
        ...baseSlot,
        started_at: "2026-12-30T21:58:00.000Z",
        returned_at: "2026-12-30T22:27:00.000Z",
      },
      Date.parse("2026-12-30T22:30:00.000Z")
    );
    expect(state.phase).toBe("completed");
  });
});
