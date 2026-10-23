// @vitest-environment jsdom
/**
 * Tabs (plan unit 0.5) — the primitive that replaced CommunityMemberTabs' and
 * WorkspacePeriodTabs' two hand-rolled bars. Both call sites now render this,
 * so this file owns the bar's contract and their own suites keep owning their
 * logic (deep-link gating / the period list).
 *
 * `tabClass` is exported and tested pure because the active/inactive split is
 * the whole of the visual contract: exactly one tab may claim the Klein
 * accent, and it must be the selected one.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Tabs, tabClass, type TabItem } from "@/components/ui/Tabs";

afterEach(cleanup);

const ITEMS: readonly TabItem<"a" | "b">[] = [
  { id: "a", label: "Members" },
  { id: "b", label: "Course" },
];

describe("tabClass", () => {
  it("underline: only the active tab takes the Klein rule", () => {
    expect(tabClass("underline", true)).toContain("border-[var(--color-primary)]");
    expect(tabClass("underline", false)).toContain("border-transparent");
    expect(tabClass("underline", false)).not.toContain("--color-primary");
  });

  it("underline: control size too — a tab never sits at a CONTENT step", () => {
    // Was `text-body-sm` (13px). body-sm is the smallest CONTENT step, so an
    // underline tab bar rendered level with the copy it switches. The scale
    // is body-sm 13 > control 12; a control takes the control step, and both
    // variants of this primitive now agree on that.
    for (const active of [true, false] as const) {
      expect(tabClass("underline", active)).toContain("text-control");
      expect(tabClass("underline", active)).not.toContain("text-body-sm");
      expect(tabClass("underline", active)).not.toContain("uppercase");
    }
  });

  it("segmented: sentence case at control size — a filter is not a heading", () => {
    // "ALL | UNREAD" rendered in caps read as a page heading and out-ranked
    // the real one. Caps belong to quiet, non-interactive labels; a tab is a
    // control, and a control sits BELOW the content it acts on.
    for (const active of [true, false] as const) {
      expect(tabClass("segmented", active)).not.toContain("uppercase");
      expect(tabClass("segmented", active)).toContain("text-control");
      expect(tabClass("segmented", active)).not.toContain("text-micro");
    }
  });

  it("segmented: only the active tab takes the raised plate, and it is never the Klein fill", () => {
    // 2026-08-26 — the visual contract MOVED, it did not relax. This used to
    // pin `bg-[var(--accent-fill)]` + `text-[var(--accent-fill-label)]`: a
    // saturated Klein cell on a radius-0 `--border-strong` frame. That is the
    // first-draft V2.1 look, and this file is V2-only so it never got
    // production's redesign. Production's two segmented controls both render a
    // quiet raised plate instead — `SegmentedTabs` in
    // components/dashboard/RangeControls.tsx (#1460, what /dashboard shows)
    // and `AdminSegmented` in app/admin/components/AdminPrimitives.tsx (#1437).
    // A filter is not the one chromatic action on a view, so the accent is
    // spent elsewhere; selection is carried by elevation.
    const active = tabClass("segmented", true);
    expect(active).toContain("bg-[var(--surface)]");
    expect(active).toContain("text-themed");
    expect(active).not.toContain("accent-fill");
    const idle = tabClass("segmented", false);
    expect(idle).toContain("text-themed-muted");
    expect(idle).not.toContain("bg-[var(--surface)]");
    expect(idle).not.toContain("accent-fill");
  });

  it("segmented: the cell takes the control radius, never a square corner", () => {
    // The owner's report was two of these strips butted together on
    // /campaigns/[id] reading as one six-cell control. The radius vocabulary
    // (tailwind.config.ts) has no 0 entry for a button: `rounded-md` is the
    // 8px control radius, and the track carries the same.
    for (const active of [true, false] as const) {
      expect(tabClass("segmented", active)).toContain("rounded-md");
    }
  });

  it("both variants animate at the state duration, never longer", () => {
    for (const v of ["underline", "segmented"] as const) {
      expect(tabClass(v, true)).toContain("duration-state");
      expect(tabClass(v, false)).toContain("duration-state");
    }
  });
});

describe("Tabs", () => {
  it("exposes the tablist/tab/aria-selected contract", () => {
    render(<Tabs items={ITEMS} value="a" onChange={() => {}} label="Community sections" />);
    expect(screen.getByRole("tablist", { name: "Community sections" })).toBeTruthy();
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(tabs[1].getAttribute("aria-selected")).toBe("false");
  });

  it("is controlled — clicking reports the id and changes nothing on its own", () => {
    const onChange = vi.fn();
    render(<Tabs items={ITEMS} value="a" onChange={onChange} />);
    fireEvent.click(screen.getByRole("tab", { name: "Course" }));
    expect(onChange).toHaveBeenCalledWith("b");
    expect(screen.getByRole("tab", { name: "Members" }).getAttribute("aria-selected")).toBe("true");
  });

  it("underline renders item icons; segmented does not (labels only in the micro voice)", () => {
    const Icon = () => <svg data-testid="icon" />;
    const withIcons: readonly TabItem<"a" | "b">[] = [
      { id: "a", label: "Members", icon: Icon },
      { id: "b", label: "Course", icon: Icon },
    ];
    const { rerender } = render(<Tabs items={withIcons} value="a" onChange={() => {}} />);
    expect(screen.getAllByTestId("icon")).toHaveLength(2);
    rerender(<Tabs items={withIcons} value="a" onChange={() => {}} variant="segmented" />);
    expect(screen.queryAllByTestId("icon")).toHaveLength(0);
  });

  it("the underline bar scrolls inside itself so a narrow page never scrolls sideways", () => {
    const { container } = render(<Tabs items={ITEMS} value="a" onChange={() => {}} />);
    expect(container.firstElementChild!.className).toContain("overflow-x-auto");
  });
});
