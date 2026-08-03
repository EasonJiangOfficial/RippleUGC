/**
 * lib/planner/view-control — the combined "Group & sort" trigger's labels.
 *
 * Pure, no DOM. The component test
 * (components/posts/__tests__/planner-toolbar-view-control.test.tsx) covers
 * the wiring; this covers the label matrix exhaustively, because the compact
 * trigger is now the ONLY place both axes are visible without opening a menu.
 */
import { describe, it, expect } from "vitest";
import {
  PLANNER_GROUP_SHORT_LABELS,
  PLANNER_SORT_SHORT_LABELS,
  plannerViewControlLabel,
  summarizePlannerView,
} from "@/lib/planner/view-control";
import { PLANNER_GROUP_MODES } from "@/lib/planner/group-mode";
import { PLANNER_SORT_MODES } from "@/lib/planner/post-sort";

describe("short labels", () => {
  it("covers every group mode", () => {
    for (const m of PLANNER_GROUP_MODES) {
      expect(PLANNER_GROUP_SHORT_LABELS[m]).toBeTruthy();
    }
  });

  it("covers every sort mode", () => {
    for (const m of PLANNER_SORT_MODES) {
      expect(PLANNER_SORT_SHORT_LABELS[m]).toBeTruthy();
    }
  });

  it("is genuinely SHORTER than the two native selects it replaced", () => {
    // The two selects were capped at max-w-[9.5rem] EACH. If a summary ever
    // grows past ~20 chars the trigger stops being "compact" and starts
    // truncating, which is the failure this asserts against.
    for (const g of PLANNER_GROUP_MODES) {
      for (const s of PLANNER_SORT_MODES) {
        expect(summarizePlannerView(g, s).length).toBeLessThanOrEqual(20);
      }
    }
  });
});

describe("summarizePlannerView", () => {
  it("names BOTH axes, never just the non-default one", () => {
    // Defaults included: a summary that hid "Flat" or "Newest" would make an
    // axis invisible until the menu is opened.
    expect(summarizePlannerView("none", "recent")).toBe("Flat · Newest");
    expect(summarizePlannerView("phase", "custom")).toBe("By phase · Custom");
    expect(summarizePlannerView("none", "earliest")).toBe("Flat · Oldest");
  });

  it("produces a distinct string for every (group, sort) pair", () => {
    const seen = new Set<string>();
    for (const g of PLANNER_GROUP_MODES) {
      for (const s of PLANNER_SORT_MODES) seen.add(summarizePlannerView(g, s));
    }
    expect(seen.size).toBe(
      PLANNER_GROUP_MODES.length * PLANNER_SORT_MODES.length,
    );
  });
});

describe("plannerViewControlLabel", () => {
  it("is an accessible name that states the control AND both current values", () => {
    const label = plannerViewControlLabel("phase", "earliest");
    expect(label).toContain("Group and sort posts");
    expect(label).toContain("By phase");
    expect(label).toContain("Oldest");
  });
});
