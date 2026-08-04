/**
 * Regression tests for the finances master (select-all) checkbox.
 *
 * THE BUG THIS PINS: the header checkbox could not clear a selection on any
 * account with more than MAX_BULK_SELECTION visible rows. The handler branched
 * on the DOM's `ev.target.checked`, which is bound to
 * `getMasterCheckboxState(...) === "all"`. Once `visibleIds.length` exceeds the
 * cap, selecting can only ever reach "some" — so the box renders unchecked, the
 * browser flips unchecked → checked on every click, and the handler took the
 * SELECT branch forever. Reported as "when I click it the second time it doesn't
 * deselect."
 *
 * The `> maxSelection` cases below are the ones that fail against the old
 * behaviour; the small-list cases guard against over-correcting and breaking the
 * ordinary path.
 */
import { describe, it, expect } from "vitest";
import {
  nextSelectionForMasterToggle,
  getMasterCheckboxState,
} from "@/lib/finances/selection";

const MAX = 200;

/** Drive a real click sequence through the same state the component derives. */
function click(selected: ReadonlySet<string>, visibleIds: readonly string[]) {
  const state = getMasterCheckboxState(selected, visibleIds);
  return nextSelectionForMasterToggle(state, selected, visibleIds, MAX);
}

const ids = (n: number, prefix = "id") =>
  Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

describe("nextSelectionForMasterToggle — over the cap (the reported bug)", () => {
  const visible = ids(250); // 250 > MAX, so "all" is unreachable

  it("selects up to the cap on the first click", () => {
    const after = click(new Set(), visible);
    expect(after.size).toBe(MAX);
  });

  it("CLEARS on the second click even though the state is still 'some'", () => {
    const first = click(new Set(), visible);
    // The state after a capped select is "some" — this is exactly the input
    // that used to re-enter the select branch forever.
    expect(getMasterCheckboxState(first, visible)).toBe("some");

    const second = click(first, visible);
    expect(second.size).toBe(0);
  });

  it("keeps toggling instead of latching", () => {
    let sel: ReadonlySet<string> = new Set();
    const sizes: number[] = [];
    for (let i = 0; i < 4; i++) {
      sel = click(sel, visible);
      sizes.push(sel.size);
    }
    expect(sizes).toEqual([MAX, 0, MAX, 0]);
  });
});

describe("nextSelectionForMasterToggle — under the cap (must not regress)", () => {
  const visible = ids(5);

  it("selects everything, then clears everything", () => {
    const first = click(new Set(), visible);
    expect(getMasterCheckboxState(first, visible)).toBe("all");
    expect(first.size).toBe(5);

    expect(click(first, visible).size).toBe(0);
  });

  it("clears from a partial selection rather than completing it", () => {
    const partial = new Set(["id-0", "id-1"]);
    expect(getMasterCheckboxState(partial, visible)).toBe("some");
    expect(click(partial, visible).size).toBe(0);
  });
});

describe("nextSelectionForMasterToggle — out-of-view selections", () => {
  it("clears only VISIBLE ids, preserving selections outside the filter", () => {
    const visible = ids(3);
    const selected = new Set([...visible, "offscreen-1", "offscreen-2"]);

    const after = nextSelectionForMasterToggle("all", selected, visible, MAX);
    expect(after).toEqual(new Set(["offscreen-1", "offscreen-2"]));
  });

  it("clamps the MERGED total, not just the visible slice", () => {
    // selectAll preserves out-of-view ids, so a merge can exceed the cap even
    // when the visible slice alone does not.
    const visible = ids(50, "vis");
    const preexisting = new Set(ids(190, "old"));

    const after = nextSelectionForMasterToggle(
      "none",
      preexisting,
      visible,
      MAX,
    );
    expect(after.size).toBe(MAX);
  });
});
