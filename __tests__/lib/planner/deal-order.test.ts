// @vitest-environment jsdom
/**
 * Planner layout persistence — the viewer's UGC-deal order plus the per-viewer
 * scoping (and legacy migration) of the collapse / "Show all" sets.
 *
 * Owner, 2026-10-17: "localstorage should store which things are collapsed vs
 * expanded". Every read must survive empty, corrupt and blocked storage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEAL_ORDER_MAX_KEYS,
  DEAL_ORDER_STORAGE_KEY,
  applyDealOrder,
  defaultDealKeys,
  moveDeal,
  moveDealByStep,
  readDealOrder,
  writeDealOrder,
} from "@/lib/planner/deal-order";
import {
  DEVIATIONS_STORAGE_KEY,
  SHOW_ALL_STORAGE_KEY,
  VIEWER_COLLAPSED_STORAGE_KEY,
  dateSectionKey,
  readDeviationSet,
  readShowAllSet,
  readViewerCollapsedSet,
  writeDeviationSet,
  writeShowAllSet,
  writeViewerCollapsedSet,
} from "@/lib/planner/collapse-state";

const g = (...keys: string[]) => keys.map((key) => ({ key }));
const keys = (groups: { key: string }[]) => groups.map((x) => x.key);

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("applyDealOrder", () => {
  it("empty order keeps today's default order (same array)", () => {
    const groups = g("a", "b", "c");
    expect(applyDealOrder(groups, [])).toBe(groups);
  });

  it("orders known deals and puts unknown (new) deals after, in default order", () => {
    expect(keys(applyDealOrder(g("a", "b", "c", "d"), ["c", "a"]))).toEqual([
      "c",
      "a",
      "b",
      "d",
    ]);
  });

  it("ignores saved keys for deals that are no longer on the board", () => {
    expect(keys(applyDealOrder(g("a", "b"), ["gone", "b", "also-gone", "a"]))).toEqual([
      "b",
      "a",
    ]);
  });
});

describe("moveDeal / moveDealByStep", () => {
  it("moving down lands AFTER the target; up lands BEFORE it", () => {
    expect(moveDeal([], ["a", "b", "c"], "a", "c", true)).toEqual(["b", "c", "a"]);
    expect(moveDeal([], ["a", "b", "c"], "c", "a", false)).toEqual(["c", "a", "b"]);
  });

  it("keeps one coherent global order when a section shows a subset", () => {
    // Section shows only a + c; moving c above a must also place it above b,
    // because the move is relative to the target, not by index.
    const next = moveDeal(["a", "b", "c"], ["a", "b", "c"], "c", "a", false);
    expect(next).toEqual(["c", "a", "b"]);
    expect(keys(applyDealOrder(g("a", "b", "c"), next))).toEqual(["c", "a", "b"]);
  });

  it("keeps removed deals' slots (they come back where they were)", () => {
    expect(moveDeal(["gone", "a", "b"], ["a", "b"], "b", "a", false)).toEqual([
      "gone",
      "b",
      "a",
    ]);
  });

  it("a step past the section edge is a no-op", () => {
    expect(moveDealByStep([], ["a", "b"], ["a", "b"], "a", -1)).toBeNull();
    expect(moveDealByStep([], ["a", "b"], ["a", "b"], "b", 1)).toBeNull();
    expect(moveDealByStep([], ["a", "b"], ["a", "b"], "a", 1)).toEqual(["b", "a"]);
  });
});

describe("defaultDealKeys", () => {
  const phase = (...labels: string[]) => ({
    brandGroups: labels.map((l) => ({ key: l.toLowerCase(), label: l })),
  });

  it("is the label order the board renders, not first appearance across phases", () => {
    // NOT_STARTED holds only Delta; FILMING holds Alpha..Delta.
    expect(
      defaultDealKeys([phase("Delta"), phase("Alpha", "Bravo", "Charlie", "Delta")]),
    ).toEqual(["alpha", "bravo", "charlie", "delta"]);
  });

  it("the first move only moves the deal the viewer moved (verifier repro)", () => {
    const all = defaultDealKeys([phase("Delta"), phase("Alpha", "Bravo", "Charlie", "Delta")]);
    const next = moveDealByStep(
      [],
      all,
      ["alpha", "bravo", "charlie", "delta"],
      "charlie",
      -1,
    );
    expect(next).toEqual(["alpha", "charlie", "bravo", "delta"]);
  });
});

describe("deal-order storage", () => {
  it("empty storage → []", () => {
    expect(readDealOrder("u:1")).toEqual([]);
  });

  it("round-trips per user, and two users never share", () => {
    writeDealOrder(["b", "a"], "u:1");
    writeDealOrder(["a", "b"], "u:2");
    expect(readDealOrder("u:1")).toEqual(["b", "a"]);
    expect(readDealOrder("u:2")).toEqual(["a", "b"]);
    expect(window.localStorage.getItem(`${DEAL_ORDER_STORAGE_KEY}:u:1`)).toBe(
      JSON.stringify(["b", "a"]),
    );
  });

  it("corrupt JSON, a non-array and non-string entries fall back safely", () => {
    window.localStorage.setItem(`${DEAL_ORDER_STORAGE_KEY}:u:1`, "{not json");
    expect(readDealOrder("u:1")).toEqual([]);
    window.localStorage.setItem(`${DEAL_ORDER_STORAGE_KEY}:u:1`, '{"a":1}');
    expect(readDealOrder("u:1")).toEqual([]);
    window.localStorage.setItem(`${DEAL_ORDER_STORAGE_KEY}:u:1`, '["a",3,null,"a","b"]');
    expect(readDealOrder("u:1")).toEqual(["a", "b"]);
  });

  it("blocked storage that THROWS never throws out of the helpers", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    expect(readDealOrder("u:1")).toEqual([]);
    expect(() => writeDealOrder(["a"], "u:1")).not.toThrow();
    expect(readDeviationSet("u:1")).toEqual(new Set());
    expect(() => writeDeviationSet(new Set(["phase:FILMING"]), "u:1")).not.toThrow();
    expect(readShowAllSet("u:1")).toEqual(new Set());
    expect(readViewerCollapsedSet("u:1")).toEqual(new Set());
  });

  it("caps the stored list", () => {
    const many = Array.from({ length: DEAL_ORDER_MAX_KEYS + 50 }, (_, i) => `k${i}`);
    writeDealOrder(many, "u:1");
    expect(readDealOrder("u:1")).toHaveLength(DEAL_ORDER_MAX_KEYS);
  });
});

describe("collapse / show-all scoping and migration", () => {
  it("migrates the legacy browser-wide deviation set into a viewer with none yet", () => {
    window.localStorage.setItem(
      DEVIATIONS_STORAGE_KEY,
      JSON.stringify(["phase:FILMING", "brand:EDITING:b1"]),
    );
    expect(readDeviationSet("u:1")).toEqual(
      new Set(["phase:FILMING", "brand:EDITING:b1"]),
    );
  });

  it("once a viewer has its own value, the legacy one is ignored — and never written", () => {
    window.localStorage.setItem(DEVIATIONS_STORAGE_KEY, JSON.stringify(["phase:FILMING"]));
    writeDeviationSet(new Set([dateSectionKey("posted")]), "u:1");
    expect(readDeviationSet("u:1")).toEqual(new Set(["date:posted"]));
    // An empty scoped set is still the viewer's own choice, not "absent".
    writeDeviationSet(new Set(), "u:1");
    expect(readDeviationSet("u:1")).toEqual(new Set());
    expect(window.localStorage.getItem(DEVIATIONS_STORAGE_KEY)).toBe(
      JSON.stringify(["phase:FILMING"]),
    );
  });

  it("two viewers keep separate collapse sets", () => {
    writeDeviationSet(new Set(["phase:FILMING"]), "u:1");
    writeDeviationSet(new Set(["phase:EDITING"]), "u:2");
    expect(readDeviationSet("u:1")).toEqual(new Set(["phase:FILMING"]));
    expect(readDeviationSet("u:2")).toEqual(new Set(["phase:EDITING"]));
  });

  it("show-all migrates from its legacy key too", () => {
    window.localStorage.setItem(SHOW_ALL_STORAGE_KEY, JSON.stringify(["FILMING:b1"]));
    expect(readShowAllSet("u:1")).toEqual(new Set(["FILMING:b1"]));
    writeShowAllSet(new Set(), "u:1");
    expect(readShowAllSet("u:1")).toEqual(new Set());
  });

  it("corrupt collapse JSON falls back to defaults (empty set)", () => {
    window.localStorage.setItem(`${DEVIATIONS_STORAGE_KEY}:u:1`, "[[[");
    window.localStorage.setItem(DEVIATIONS_STORAGE_KEY, "nope");
    expect(readDeviationSet("u:1")).toEqual(new Set());
  });

  it("no scope still reads the legacy key (pre-scope callers keep working)", () => {
    window.localStorage.setItem(DEVIATIONS_STORAGE_KEY, JSON.stringify(["phase:POSTED"]));
    expect(readDeviationSet()).toEqual(new Set(["phase:POSTED"]));
  });

  it("viewer-board collapsed set is its own per-viewer key", () => {
    writeViewerCollapsedSet(new Set(["phase:POSTED"]), "u:1");
    expect(readViewerCollapsedSet("u:1")).toEqual(new Set(["phase:POSTED"]));
    expect(readViewerCollapsedSet("u:2")).toEqual(new Set());
    expect(window.localStorage.getItem(`${VIEWER_COLLAPSED_STORAGE_KEY}:u:1`)).not.toBeNull();
  });
});
