/**
 * Tests for lib/planner/sections.ts — the render-section builder.
 */
import { describe, it, expect } from "vitest";
import {
  QUICK_ADD_SLOT,
  deriveAddPostArgs,
  buildSections,
} from "@/lib/planner/sections";
import type { PhaseGroup } from "@/lib/planner/grouping";

const emptyBrandGroups: PhaseGroup["brandGroups"] = [];

describe("QUICK_ADD_SLOT", () => {
  it("is the stable per-phase quick-add slot index", () => {
    expect(QUICK_ADD_SLOT).toBe(1000);
  });
});

describe("deriveAddPostArgs", () => {
  it("returns empty campaignId + today + QUICK_ADD_SLOT", () => {
    expect(deriveAddPostArgs("2026-05-23")).toEqual({
      campaignId: "",
      date: "2026-05-23",
      postId: undefined,
      slotIndex: QUICK_ADD_SLOT,
    });
  });
});

describe("buildSections", () => {
  it("search mode (non-empty query) respects filtered exactly", () => {
    const filtered: PhaseGroup[] = [
      { phase: "FILMING", totalPosts: 1, brandGroups: emptyBrandGroups },
    ];
    const sections = buildSections(filtered, "active", "search");
    expect(sections).toHaveLength(1);
    expect(sections[0].phase).toBe("FILMING");
    expect(sections[0].isEmpty).toBe(false);
  });

  it("browse mode + active view: renders 4 sections, POSTED hidden", () => {
    const sections = buildSections([], "active", "");
    expect(sections.map((s) => s.phase)).toEqual([
      "NOT_STARTED",
      "FILMING",
      "EDITING",
      "FEEDBACK",
    ]);
    for (const s of sections) {
      expect(s.isEmpty).toBe(true);
      expect(s.totalPosts).toBe(0);
    }
  });

  it("browse mode + all view: renders all 5 sections", () => {
    const sections = buildSections([], "all", "");
    expect(sections.map((s) => s.phase)).toEqual([
      "NOT_STARTED",
      "FILMING",
      "EDITING",
      "FEEDBACK",
      "POSTED",
    ]);
  });

  it("browse mode marks populated sections as isEmpty=false", () => {
    const filtered: PhaseGroup[] = [
      { phase: "FILMING", totalPosts: 3, brandGroups: emptyBrandGroups },
    ];
    const sections = buildSections(filtered, "active", "");
    const filming = sections.find((s) => s.phase === "FILMING")!;
    expect(filming.isEmpty).toBe(false);
    expect(filming.totalPosts).toBe(3);

    // The other 3 are empty placeholders.
    const others = sections.filter((s) => s.phase !== "FILMING");
    expect(others.every((s) => s.isEmpty)).toBe(true);
  });

  it("whitespace-only query is treated as browse mode", () => {
    const sections = buildSections([], "active", "   ");
    expect(sections).toHaveLength(4);
  });
});
