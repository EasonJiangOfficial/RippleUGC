/**
 * Tests for components/posts/EmptyStatusRow.tsx — the planner's "Add row"
 * affordance (empty-section variant + section-footer variant).
 *
 * The copy assertions used to pin "Add your first post" / "Add a new post".
 * They are INVERTED here rather than dropped: the owner asked for this
 * control by name ("what happened to add row button"), the label changed to
 * match, and the old strings must now be absent — otherwise a revert of the
 * rename would slip through green.
 */
import { describe, it, expect } from "vitest";
import {
  emptyStatusRowLabel,
  emptyStatusRowAriaLabel,
} from "@/components/posts/EmptyStatusRow";

describe("emptyStatusRowLabel", () => {
  it("empty variant says 'Add your first row'", () => {
    expect(emptyStatusRowLabel("FILMING", "empty")).toBe("Add your first row");
    expect(emptyStatusRowLabel("POSTED", "empty")).toBe("Add your first row");
  });
  it("footer variant says 'Add row'", () => {
    expect(emptyStatusRowLabel("NOT_STARTED", "footer")).toBe("Add row");
    expect(emptyStatusRowLabel("EDITING", "footer")).toBe("Add row");
  });
  it("no longer uses the old post-flavoured copy the owner could not find", () => {
    expect(emptyStatusRowLabel("NOT_STARTED", "footer")).not.toBe(
      "Add a new post",
    );
    expect(emptyStatusRowLabel("NOT_STARTED", "empty")).not.toBe(
      "Add your first post",
    );
  });
});

describe("emptyStatusRowAriaLabel", () => {
  it("names the phase section for screen readers", () => {
    expect(emptyStatusRowAriaLabel("FILMING")).toBe(
      "Add row in Filming section",
    );
    expect(emptyStatusRowAriaLabel("POSTED")).toBe(
      "Add row in Posted section",
    );
  });

  it("a supplied section label wins — the FLAT view never shows phases", () => {
    // The flat (default) planner groups by date, so naming the button after
    // a creative phase would name something that is not on screen.
    expect(emptyStatusRowAriaLabel("NOT_STARTED", "Up next")).toBe(
      "Add row in Up next section",
    );
    expect(emptyStatusRowAriaLabel("NOT_STARTED", "This week")).toBe(
      "Add row in This week section",
    );
  });
});
