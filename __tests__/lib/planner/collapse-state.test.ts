/**
 * Tests for lib/planner/collapse-state.ts — phase-keyed expand/collapse
 * persistence. Storage key bumped to v2 to invalidate legacy
 * PostStatus-based deviation sets.
 */
import { describe, it, expect } from "vitest";
import {
  phaseKey,
  brandKey,
  phaseDefaultExpanded,
  brandDefaultExpanded,
  isPhaseExpanded,
  isBrandExpanded,
  togglePhaseKey,
  toggleBrandKey,
  showAllKey,
  isShowAll,
  toggleShowAll,
  ROW_LIMIT_PER_BRAND,
} from "@/lib/planner/collapse-state";

describe("key builders", () => {
  it("phaseKey", () => {
    expect(phaseKey("FILMING")).toBe("phase:FILMING");
  });
  it("brandKey", () => {
    expect(brandKey("EDITING", "b-1")).toBe("brand:EDITING:b-1");
  });
});

describe("phaseDefaultExpanded", () => {
  it("active phases default expanded", () => {
    expect(phaseDefaultExpanded("NOT_STARTED")).toBe(true);
    expect(phaseDefaultExpanded("FILMING")).toBe(true);
    expect(phaseDefaultExpanded("EDITING")).toBe(true);
    expect(phaseDefaultExpanded("FEEDBACK")).toBe(true);
  });
  it("POSTED defaults collapsed", () => {
    expect(phaseDefaultExpanded("POSTED")).toBe(false);
  });
});

describe("isPhaseExpanded (deviation toggles default)", () => {
  it("FILMING (default expanded) with no deviation -> expanded", () => {
    expect(isPhaseExpanded("FILMING", new Set())).toBe(true);
  });
  it("FILMING (default expanded) with deviation -> collapsed", () => {
    expect(isPhaseExpanded("FILMING", new Set(["phase:FILMING"]))).toBe(false);
  });
  it("POSTED (default collapsed) with no deviation -> collapsed", () => {
    expect(isPhaseExpanded("POSTED", new Set())).toBe(false);
  });
  it("POSTED (default collapsed) with deviation -> expanded", () => {
    expect(isPhaseExpanded("POSTED", new Set(["phase:POSTED"]))).toBe(true);
  });
});

describe("isBrandExpanded", () => {
  it("default expanded", () => {
    expect(brandDefaultExpanded()).toBe(true);
    expect(isBrandExpanded("FILMING", "b-1", new Set())).toBe(true);
  });
  it("deviation collapses", () => {
    expect(
      isBrandExpanded("FILMING", "b-1", new Set(["brand:FILMING:b-1"])),
    ).toBe(false);
  });
});

describe("toggle helpers (immutable)", () => {
  it("togglePhaseKey adds when absent", () => {
    const next = togglePhaseKey("FILMING", new Set());
    expect(next.has("phase:FILMING")).toBe(true);
  });
  it("togglePhaseKey removes when present", () => {
    const next = togglePhaseKey("FILMING", new Set(["phase:FILMING"]));
    expect(next.has("phase:FILMING")).toBe(false);
  });
  it("toggleBrandKey adds when absent", () => {
    const next = toggleBrandKey("FILMING", "b-1", new Set());
    expect(next.has("brand:FILMING:b-1")).toBe(true);
  });
});

// ─── FIX 3 — Show all (per-brand row-limit override) ─────────────────────

describe("ROW_LIMIT_PER_BRAND constant", () => {
  it("is the documented default of 10", () => {
    expect(ROW_LIMIT_PER_BRAND).toBe(10);
  });
});

describe("showAllKey", () => {
  it("uses the (phase, brand) tuple as the storage key", () => {
    expect(showAllKey("FILMING", "b-1")).toBe("FILMING:b-1");
  });
});

describe("isShowAll", () => {
  it("default (empty set) is false — collapsed-to-first-N", () => {
    expect(isShowAll("FILMING", "b-1", new Set())).toBe(false);
  });
  it("membership in the set means expanded", () => {
    expect(
      isShowAll("FILMING", "b-1", new Set([showAllKey("FILMING", "b-1")])),
    ).toBe(true);
  });
  it("entries are scoped per (phase, brand) — different keys don't collide", () => {
    const set = new Set([showAllKey("FILMING", "b-1")]);
    expect(isShowAll("EDITING", "b-1", set)).toBe(false);
    expect(isShowAll("FILMING", "b-2", set)).toBe(false);
  });
});

describe("toggleShowAll (immutable)", () => {
  it("adds when absent", () => {
    const next = toggleShowAll("FILMING", "b-1", new Set());
    expect(next.has("FILMING:b-1")).toBe(true);
  });
  it("removes when present", () => {
    const next = toggleShowAll("FILMING", "b-1", new Set(["FILMING:b-1"]));
    expect(next.has("FILMING:b-1")).toBe(false);
  });
  it("returns a NEW Set (immutability)", () => {
    const original = new Set<string>();
    const next = toggleShowAll("FILMING", "b-1", original);
    expect(next).not.toBe(original);
    expect(original.size).toBe(0);
  });
});
