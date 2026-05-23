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
