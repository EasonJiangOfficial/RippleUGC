// @vitest-environment jsdom
/**
 * lib/planner/group-mode.ts — grouping is opt-in, flat is the default.
 *
 * D7 kills the status→campaign double nesting; Q7 says a NEW user gets no
 * grouping at all ("flat is the least intimidating; grouping is a power
 * feature"); Q8 says the choice is remembered.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import {
  DEFAULT_PLANNER_GROUP_MODE,
  PLANNER_GROUP_LABELS,
  PLANNER_GROUP_MODES,
  isPlannerGroupMode,
  readPlannerGroupMode,
  writePlannerGroupMode,
} from "@/lib/planner/group-mode";

const KEY = "planner:groupMode";

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the contract", () => {
  it("defaults to flat", () => {
    expect(DEFAULT_PLANNER_GROUP_MODE).toBe("none");
  });

  it("offers exactly two modes, each with a label", () => {
    expect([...PLANNER_GROUP_MODES]).toEqual(["none", "phase"]);
    for (const m of PLANNER_GROUP_MODES) {
      expect(PLANNER_GROUP_LABELS[m]).toBeTruthy();
    }
  });

  it("does not use the sort mode's storage key", () => {
    // Sharing a key with post-sort.ts would make picking a sort silently
    // change the grouping (and vice versa).
    expect(KEY).not.toBe("planner:sortMode");
  });
});

describe("isPlannerGroupMode", () => {
  it("accepts the two modes and nothing else", () => {
    expect(isPlannerGroupMode("none")).toBe(true);
    expect(isPlannerGroupMode("phase")).toBe(true);
    for (const bad of ["brand", "", null, undefined, 3, {}]) {
      expect(isPlannerGroupMode(bad)).toBe(false);
    }
  });
});

describe("persistence", () => {
  it("round-trips a chosen mode", () => {
    writePlannerGroupMode("phase");
    expect(window.localStorage.getItem(KEY)).toBe("phase");
    expect(readPlannerGroupMode()).toBe("phase");
  });

  it("falls back to the default for a garbage stored value", () => {
    window.localStorage.setItem(KEY, "brand");
    expect(readPlannerGroupMode()).toBe(DEFAULT_PLANNER_GROUP_MODE);
  });

  it("falls back to the default when nothing is stored", () => {
    expect(readPlannerGroupMode()).toBe(DEFAULT_PLANNER_GROUP_MODE);
  });

  it("survives a throwing localStorage (private mode / quota)", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(readPlannerGroupMode()).toBe(DEFAULT_PLANNER_GROUP_MODE);

    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(() => writePlannerGroupMode("phase")).not.toThrow();
  });
});
