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
  PLANNER_VIEW_LABELS,
  PLANNER_VIEWS,
  plannerControlLabel,
  plannerViewControlLabel,
  plannerViewOnlyLabel,
  summarizePlannerControl,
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

/**
 * D13 (2026-08-03) — owner: *"can you combine the views into the sort button
 * as another section in it"*. These cover the THIRD axis this same menu now
 * carries, folded in from the deleted standalone List/Calendar control.
 */
describe("PLANNER_VIEW_LABELS", () => {
  it("covers every view", () => {
    for (const v of PLANNER_VIEWS) {
      expect(PLANNER_VIEW_LABELS[v]).toBeTruthy();
    }
  });

  it("has exactly the two views the old segmented control offered", () => {
    expect(PLANNER_VIEWS).toEqual(["list", "calendar"]);
    expect(PLANNER_VIEW_LABELS.list).toBe("List");
    expect(PLANNER_VIEW_LABELS.calendar).toBe("Calendar");
  });
});

describe("summarizePlannerControl", () => {
  it("names all THREE axes, not just Group/Sort", () => {
    expect(summarizePlannerControl("none", "recent", "list")).toBe(
      "Flat · Newest · List",
    );
    expect(summarizePlannerControl("phase", "custom", "calendar")).toBe(
      "By phase · Custom · Calendar",
    );
  });

  it("is summarizePlannerView plus the view, not a re-derivation", () => {
    for (const g of PLANNER_GROUP_MODES) {
      for (const s of PLANNER_SORT_MODES) {
        for (const v of PLANNER_VIEWS) {
          expect(summarizePlannerControl(g, s, v)).toBe(
            `${summarizePlannerView(g, s)} · ${PLANNER_VIEW_LABELS[v]}`,
          );
        }
      }
    }
  });
});

describe("plannerControlLabel", () => {
  it("states all three current values", () => {
    const label = plannerControlLabel("phase", "earliest", "calendar");
    expect(label).toContain("By phase");
    expect(label).toContain("Oldest");
    expect(label).toContain("Calendar");
  });
});

describe("plannerViewOnlyLabel", () => {
  it("names the view with no Group/Sort claim — the reduced Calendar-mode trigger", () => {
    expect(plannerViewOnlyLabel("calendar")).toContain("Calendar");
    expect(plannerViewOnlyLabel("list")).toContain("List");
    expect(plannerViewOnlyLabel("list")).not.toContain("Group");
  });
});
