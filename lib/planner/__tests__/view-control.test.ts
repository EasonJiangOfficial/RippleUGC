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
  PLANNER_ORGANIZE_LABEL,
  PLANNER_SORT_SHORT_LABELS,
  PLANNER_VIEWS,
  parsePlannerView,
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

/**
 * MOVED TO THE NEW RULING (owner, 2026-11-14): *"The calendar and the board
 * view should show up in this navbar. It shouldn't be hidden Then remove it
 * from the organizing orgnaize button"*. The views are page TABS now, so the
 * menu-label suites (`PLANNER_VIEW_LABELS`, `plannerControlLabel`,
 * `plannerViewOnlyLabel`) are gone with the View section they labelled. What
 * is left of the view axis is the set of views and the URL parse.
 */
describe("PLANNER_VIEWS", () => {
  it("is List, Board and Calendar, in tab order", () => {
    expect(PLANNER_VIEWS).toEqual(["list", "board", "calendar"]);
  });
});

describe("parsePlannerView (the page's ?view= param)", () => {
  it("reads every known view", () => {
    for (const v of PLANNER_VIEWS) expect(parsePlannerView(v)).toBe(v);
  });

  it("falls back to List when the param is missing or invalid", () => {
    expect(parsePlannerView(null)).toBe("list");
    expect(parsePlannerView(undefined)).toBe("list");
    expect(parsePlannerView("")).toBe("list");
    expect(parsePlannerView("kanban")).toBe("list");
    expect(parsePlannerView("Board")).toBe("list");
  });
});

describe("PLANNER_ORGANIZE_LABEL", () => {
  // REPLACES the old `summarizePlannerControl` suite (owner instruction,
  // 2026-08-10: "dont show the options just lable the button Organize").
  // That function rendered the live three-axis state as the button's visible
  // label and had exactly one caller, so it was deleted rather than left dead.
  it("is the static word the trigger shows", () => {
    expect(PLANNER_ORGANIZE_LABEL).toBe("Organize");
  });

  it("does not vary with state — that is the whole point", () => {
    // A constant cannot vary, so what is actually worth pinning is that no
    // axis value leaked into it. If someone reintroduces a summary here, this
    // fails.
    for (const g of PLANNER_GROUP_MODES) {
      for (const s of PLANNER_SORT_MODES) {
        expect(PLANNER_ORGANIZE_LABEL).not.toContain(summarizePlannerView(g, s));
      }
    }
  });

  it("the Group & Sort state still reaches assistive tech through plannerViewControlLabel", () => {
    // The state did not disappear, it moved. This is the guard that keeps the
    // label change from silently costing a11y.
    expect(plannerViewControlLabel("none", "recent")).toContain("Group and sort posts");
    expect(plannerViewControlLabel("phase", "custom")).toContain("By phase");
  });
});
