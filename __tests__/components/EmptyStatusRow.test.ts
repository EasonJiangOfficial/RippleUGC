/**
 * Tests for components/posts/EmptyStatusRow.tsx — the planner's "add a video"
 * affordance (empty-section variant + section-footer variant).
 *
 * The copy assertions are INVERTED rather than dropped each time the label
 * changes, so a revert cannot slip through green. Two dead labels are pinned
 * absent: the post-flavoured copy the owner could not find (pre 2026-08-09),
 * and the "row" copy he rejected on 2026-08-23 ("no one knows what a row is").
 */
import { describe, it, expect } from "vitest";
import {
  emptyStatusRowLabel,
  emptyStatusRowAriaLabel,
} from "@/components/posts/EmptyStatusRow";

describe("emptyStatusRowLabel", () => {
  it("says 'Add video' — the SAME words in both variants", () => {
    // Owner, 2026-08-23: "why are there 2 add video buttons", and
    // "replace 'add first video' with just 'add video'". Two labels for one
    // act is what made a single control read as two.
    for (const variant of ["empty", "footer"] as const) {
      expect(emptyStatusRowLabel("FILMING", variant)).toBe("Add video");
      expect(emptyStatusRowLabel("POSTED", variant)).toBe("Add video");
      expect(emptyStatusRowLabel("NOT_STARTED", variant)).toBe("Add video");
    }
  });
  it("the two labels it replaced are pinned absent", () => {
    expect(emptyStatusRowLabel("FILMING", "empty")).not.toBe(
      "Plan your first video",
    );
    expect(emptyStatusRowLabel("NOT_STARTED", "footer")).not.toBe(
      "Add a video",
    );
  });
  it("no longer uses the old post-flavoured copy the owner could not find", () => {
    expect(emptyStatusRowLabel("NOT_STARTED", "footer")).not.toBe(
      "Add a new post",
    );
    expect(emptyStatusRowLabel("NOT_STARTED", "empty")).not.toBe(
      "Add your first post",
    );
  });
  it("never says 'row' to the creator (owner, 2026-08-23)", () => {
    expect(emptyStatusRowLabel("NOT_STARTED", "footer")).not.toBe("Add row");
    expect(emptyStatusRowLabel("NOT_STARTED", "empty")).not.toBe(
      "Add your first row",
    );
    expect(emptyStatusRowAriaLabel("NOT_STARTED", "Up next")).not.toContain(
      "row",
    );
  });
});

describe("emptyStatusRowAriaLabel", () => {
  it("names the phase section for screen readers", () => {
    expect(emptyStatusRowAriaLabel("FILMING")).toBe(
      "Add a video in Filming section",
    );
    expect(emptyStatusRowAriaLabel("POSTED")).toBe(
      "Add a video in Posted section",
    );
  });

  it("a supplied section label wins — the FLAT view never shows phases", () => {
    // The flat (default) planner groups by date, so naming the button after
    // a creative phase would name something that is not on screen.
    expect(emptyStatusRowAriaLabel("NOT_STARTED", "Up next")).toBe(
      "Add a video in Up next section",
    );
    expect(emptyStatusRowAriaLabel("NOT_STARTED", "This week")).toBe(
      "Add a video in This week section",
    );
  });
});
