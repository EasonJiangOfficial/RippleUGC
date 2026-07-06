/**
 * Tests for lib/planner/sections.ts — the render-section builder.
 *
 * The legacy Active/All view toggle was removed (2026-05-26) — every
 * phase, including POSTED, is now always rendered.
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
    const sections = buildSections(filtered, "search");
    expect(sections).toHaveLength(1);
    expect(sections[0].phase).toBe("FILMING");
    expect(sections[0].isEmpty).toBe(false);
  });

  it("browse mode: always renders all phase sections, even when empty", () => {
    const sections = buildSections([], "");
    expect(sections.map((s) => s.phase)).toEqual([
      "NOT_STARTED",
      "FILMING",
      "EDITING",
      "FEEDBACK",
      "ERROR",
      "POSTED",
    ]);
    for (const s of sections) {
      expect(s.isEmpty).toBe(true);
      expect(s.totalPosts).toBe(0);
    }
  });

  it("browse mode marks populated sections as isEmpty=false", () => {
    const filtered: PhaseGroup[] = [
      { phase: "FILMING", totalPosts: 3, brandGroups: emptyBrandGroups },
    ];
    const sections = buildSections(filtered, "");
    const filming = sections.find((s) => s.phase === "FILMING")!;
    expect(filming.isEmpty).toBe(false);
    expect(filming.totalPosts).toBe(3);

    // The other 5 are empty placeholders.
    const others = sections.filter((s) => s.phase !== "FILMING");
    expect(others).toHaveLength(5);
    expect(others.every((s) => s.isEmpty)).toBe(true);
  });

  it("whitespace-only query is treated as browse mode", () => {
    const sections = buildSections([], "   ");
    expect(sections).toHaveLength(6);
  });

  it("populated POSTED section is rendered like any other phase (regression)", () => {
    // Previously, the Active view hid POSTED. We now always render it.
    const filtered: PhaseGroup[] = [
      { phase: "POSTED", totalPosts: 1, brandGroups: emptyBrandGroups },
    ];
    const sections = buildSections(filtered, "");
    expect(sections).toHaveLength(6);
    const posted = sections.find((s) => s.phase === "POSTED")!;
    expect(posted).toBeDefined();
    expect(posted.isEmpty).toBe(false);
    expect(posted.totalPosts).toBe(1);
  });
});
