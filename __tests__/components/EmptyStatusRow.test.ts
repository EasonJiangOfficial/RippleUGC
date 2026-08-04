/**
 * Tests for components/posts/EmptyStatusRow.tsx — phase-keyed empty
 * placeholder + footer affordance.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  emptyStatusRowLabel,
  emptyStatusRowAriaLabel,
} from "@/components/posts/EmptyStatusRow";

describe("emptyStatusRowLabel", () => {
  it("empty variant says 'Add your first post'", () => {
    expect(emptyStatusRowLabel("FILMING", "empty")).toBe("Add your first post");
    expect(emptyStatusRowLabel("POSTED", "empty")).toBe("Add your first post");
  });
  it("footer variant says 'Add a new post'", () => {
    expect(emptyStatusRowLabel("NOT_STARTED", "footer")).toBe("Add a new post");
    expect(emptyStatusRowLabel("EDITING", "footer")).toBe("Add a new post");
  });
});

describe("emptyStatusRowAriaLabel", () => {
  it("names the phase section for screen readers", () => {
    expect(emptyStatusRowAriaLabel("FILMING")).toBe(
      "Add new post in Filming section",
    );
    expect(emptyStatusRowAriaLabel("POSTED")).toBe(
      "Add new post in Posted section",
    );
  });
});

describe("date-section naming (FLAT planner)", () => {
  it("names the DATE section when one is supplied, not the phase", () => {
    // The flat planner groups by date and never shows a creative phase, so
    // "Add new post in Not started section" would name something the user
    // cannot see. The row still lands in NOT_STARTED — only the label changes.
    expect(emptyStatusRowAriaLabel("NOT_STARTED", "Up next")).toBe(
      "Add new post in Up next section",
    );
    expect(emptyStatusRowAriaLabel("NOT_STARTED", "This week")).toBe(
      "Add new post in This week section",
    );
  });

  it("falls back to the phase label when no section is supplied", () => {
    // The phase-grouped view passes no section and must be unchanged.
    expect(emptyStatusRowAriaLabel("FILMING")).toBe(
      "Add new post in Filming section",
    );
    expect(emptyStatusRowAriaLabel("FILMING", undefined)).toBe(
      "Add new post in Filming section",
    );
  });
});

describe("THE FLAT PLANNER RENDERS A QUICK-ADD AT ALL", () => {
  /**
   * ⚠️ THE REGRESSION THIS PINS. `handleAddToPhase` -> POST /api/posts/draft
   * was fully wired, and `EmptyStatusRow` was fully built — but the only place
   * either was RENDERED was the `groupMode === "phase"` branch. `"none"` (flat)
   * is the DEFAULT, so a creator who never touched the grouping menu had no way
   * to add a planner row at all. Owner: "in the planner section allow the user
   * to add rows and make videos too, like the old implementation."
   *
   * A source guard rather than a render test: PostPlannerTable pulls in dnd-kit,
   * framer-motion and a live fetch, and the repo already uses this convention
   * for heavy client components (app/__tests__/landing-*.test.ts).
   */
  const src = readFileSync(
    new URL("../../components/posts/PostPlannerTable.tsx", import.meta.url),
    "utf8",
  );

  const flatBranch = src.slice(
    src.indexOf('{/* ── FLAT (default)'),
    src.indexOf('{/* ── PHASE grouping (opt-in)'),
  );

  it("extracted a non-trivial flat branch (guards the slice itself)", () => {
    expect(flatBranch.length).toBeGreaterThan(500);
    expect(flatBranch).toContain("DateSection");
  });

  it("renders a quick-add UNDER EACH DATE SECTION, not just on the empty state", () => {
    // ⚠️ Asserted via the per-section `section={{ key: section.key ... }}`
    // binding, NOT a bare "EmptyStatusRow" substring. The flat branch also
    // contains the empty-planner card, which renders its own EmptyStatusRow —
    // so a bare substring check stays green even if every section footer is
    // deleted, which is exactly the regression being pinned. Verified by
    // mutation: removing the section footer turns THIS red.
    expect(flatBranch).toContain("section={{ key: section.key");
    expect(flatBranch).toContain("handleAddToPhase");
    // Two distinct sites: the per-section footer and the empty-planner card.
    expect(flatBranch.match(/EmptyStatusRow/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  it("offers a way out of an EMPTY planner too", () => {
    // With no sections there is no section footer to hang the quick-add on, so
    // the empty planner was a dead end: nothing to click, nothing to add.
    const emptyCard = src.slice(
      src.indexOf("Nothing planned yet"),
      src.indexOf('{/* ── PHASE grouping (opt-in)'),
    );
    expect(emptyCard).toContain("EmptyStatusRow");
    expect(emptyCard).toContain("handleAddToPhase");
  });

  it("does NOT offer a quick-add under the posted archive", () => {
    // Scheduling into the published past is meaningless, and the new row would
    // immediately jump to another section anyway (sections derive from
    // scheduledAt). Deliberate, so its absence is not read as an oversight.
    expect(flatBranch).toContain('section.key !== "posted"');
  });
});
