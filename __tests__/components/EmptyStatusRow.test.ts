/**
 * Tests for components/posts/EmptyStatusRow.tsx — the per-status quick-add
 * affordance used by PostPlannerTable for both:
 *   - empty-state placeholder rows (variant="empty")
 *   - footer rows below a populated section (variant="footer")
 *
 * The vitest env runs in node (no DOM), so we exercise the pure
 * label-builders directly. The rest of the component is structural — a
 * <button> with onClick / aria-label / data-testid wired through.
 */
import { describe, it, expect } from "vitest";
import {
  emptyStatusRowAriaLabel,
  emptyStatusRowLabel,
} from "@/components/posts/EmptyStatusRow";
import { STATUS_PILL_STYLES } from "@/lib/planner/grouping";

// ─── Visible label (varies by variant) ─────────────────────────────────────

describe("emptyStatusRowLabel", () => {
  it("empty variant invites the user to create their first post", () => {
    // Visible copy is deliberately generic — the slideout doesn't prefill
    // status, so labels like "Add a post to Failed" would lie about what
    // pressing the button does. See EmptyStatusRow.tsx for context.
    expect(emptyStatusRowLabel("PENDING_APPROVAL", "empty")).toBe(
      "Add your first post",
    );
    expect(emptyStatusRowLabel("SCHEDULED", "empty")).toBe("Add your first post");
    expect(emptyStatusRowLabel("PUBLISHING", "empty")).toBe(
      "Add your first post",
    );
  });

  it("footer variant reads 'Add a new post' (generic for populated sections)", () => {
    expect(emptyStatusRowLabel("SCHEDULED", "footer")).toBe("Add a new post");
    expect(emptyStatusRowLabel("PUBLISHED", "footer")).toBe("Add a new post");
  });

  it("returns the same generic copy for every status (no prefill promise)", () => {
    for (const status of Object.keys(STATUS_PILL_STYLES) as Array<
      keyof typeof STATUS_PILL_STYLES
    >) {
      expect(emptyStatusRowLabel(status, "empty")).toBe("Add your first post");
      expect(emptyStatusRowLabel(status, "footer")).toBe("Add a new post");
    }
  });
});

// ─── Aria label (always carries status context) ────────────────────────────

describe("emptyStatusRowAriaLabel", () => {
  it("names the section so screen-reader users keep context", () => {
    expect(emptyStatusRowAriaLabel("PENDING_APPROVAL")).toBe(
      "Add new post in In review section",
    );
    expect(emptyStatusRowAriaLabel("PUBLISHED")).toBe(
      "Add new post in Published section",
    );
  });

  it("is the same string for both 'empty' and 'footer' variants", () => {
    // Reason: SR users need section context regardless of visual variant.
    // emptyStatusRowAriaLabel takes no variant arg, which encodes that
    // contract.
    const arg = emptyStatusRowAriaLabel("SCHEDULED");
    expect(arg).toBe("Add new post in Scheduled section");
  });
});

// ─── Pill-label consistency ────────────────────────────────────────────────
//
// Guards against the planner copy drifting out of sync with the status
// chip labels elsewhere in the planner (e.g. status header pills).

describe("EmptyStatusRow — copy/chip consistency", () => {
  it("every PostStatus has a corresponding pill label (no undefined chips)", () => {
    for (const status of Object.keys(STATUS_PILL_STYLES) as Array<
      keyof typeof STATUS_PILL_STYLES
    >) {
      expect(typeof STATUS_PILL_STYLES[status].label).toBe("string");
      expect(STATUS_PILL_STYLES[status].label.length).toBeGreaterThan(0);
    }
  });
});
