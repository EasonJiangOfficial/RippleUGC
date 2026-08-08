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

  /**
   * Comments are NOT code. PostPlannerTable is heavily annotated, and its
   * comments routinely quote the very identifiers these guards look for — a
   * `not.toContain("animate-spin")` assertion caught the sentence "`animate-spin`
   * is banned repo-wide" and failed on prose that proves the opposite of a
   * violation. Slice boundaries still use the RAW source (some anchors are
   * deliberately comment markers); only the assertions run on stripped text.
   *
   * Same shape as __tests__/design/no-animate-spin.ts and
   * __tests__/architecture-invariants.ts, which strip for the same reason.
   */
  const stripComments = (s: string): string =>
    s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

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
    //
    // RE-ANCHORED 2026-08: this used to slice from the literal "Nothing planned
    // yet", the headline of the ui/EmptyState plate. The owner had that plate
    // removed — "for nothing scheduled yet i dont want a placeholder i just
    // want the people to see the post planner empty and ready to add more
    // rows" — so the slice starts at the branch that replaced it. The contract
    // being pinned is unchanged and is the important half: an empty planner
    // still has a working quick-add.
    const emptyStart = src.indexOf('data-testid="planner-empty-grid"');
    expect(emptyStart).toBeGreaterThan(-1);
    const emptyCard = src.slice(
      emptyStart,
      src.indexOf('{/* ── PHASE grouping (opt-in)'),
    );
    expect(emptyCard).toContain("EmptyStatusRow");
    expect(emptyCard).toContain("handleAddToPhase");
  });

  /* ---------------------------------------------------------------- *
   * NEW 2026-08 — the empty planner is the PLANNER, not a poster.
   *
   * Owner, verbatim: "for nothing scheduled yet i dont want a placeholder i
   * just want the people to see the post planner empty and ready to add more
   * rows." The branch used to render `ui/EmptyState` — icon, headline, body
   * copy, display surface — which is a plate IN FRONT OF the planner rather
   * than the planner itself. These pin the replacement so it cannot silently
   * regress to a placeholder.
   * ---------------------------------------------------------------- */
  describe("the EMPTY planner renders the planner's own chrome", () => {
    const emptyStart = src.indexOf('data-testid="planner-empty-grid"');
    // Boundaries from RAW source (the end anchor is itself a comment); the
    // assertions below run on the comment-stripped body — see `stripComments`.
    const emptyBranch = stripComments(
      src.slice(emptyStart, src.indexOf('{/* ── PHASE grouping (opt-in)')),
    );

    it("extracted a real branch (guards this slice too)", () => {
      expect(emptyStart).toBeGreaterThan(-1);
      expect(emptyBranch.length).toBeGreaterThan(300);
    });

    it("shows the REAL column headers, not a display plate", () => {
      // The same component BrandTable renders over populated rows. Asserted by
      // the shared component name: an inline copy would drift.
      expect(emptyBranch).toContain("<PlannerColumnHeaders />");
    });

    it("renders NO ui/EmptyState placeholder in the empty branch", () => {
      // ⚠️ THE OWNER'S ACTUAL COMPLAINT. Verified by mutation: putting an
      // <EmptyState .../> back into this branch turns this red.
      expect(emptyBranch).not.toContain("<EmptyState");
    });

    it("labels the section from the shared source, not a re-typed string", () => {
      // "Up next" is where the row this button creates actually lands. Reading
      // it from PLANNER_DATE_SECTION_LABELS means a rename of the section can
      // never leave the empty planner labelling a section that no longer
      // exists.
      expect(emptyBranch).toContain("PLANNER_DATE_SECTION_LABELS.upNext");
      expect(emptyBranch).not.toMatch(/"Up next"/);
    });

    it("keeps the quick-add as a BUTTON that creates a row, not a link away", () => {
      // The owner removed the PLACEHOLDER, not the entry point. `handleAddToPhase`
      // POSTs /api/posts/draft; an <a href> would create nothing.
      expect(emptyBranch).toContain("handleAddToPhase");
      expect(emptyBranch).not.toContain("href=");
    });
  });

  describe("the LOADING state does not flash a plate before the grid", () => {
    it("renders the same column headers while loading", () => {
      // Otherwise the sequence is: tall centred loader plate, then a grid —
      // the placeholder-then-planner flash the owner objected to, arriving one
      // paint earlier.
      const loading = stripComments(
        src.slice(
          src.indexOf("if (isLoading) {"),
          src.indexOf("<PlannerDragEnabledContext.Provider"),
        ),
      );
      expect(loading.length).toBeGreaterThan(100);
      expect(loading).toContain("<PlannerColumnHeaders />");
      // Still the shared ripple loader — never a second spinner.
      expect(loading).toContain("RippleLoader");
      expect(loading).not.toContain("animate-spin");
    });
  });

  it("does NOT offer a quick-add under the posted archive", () => {
    // Scheduling into the published past is meaningless, and the new row would
    // immediately jump to another section anyway (sections derive from
    // scheduledAt). Deliberate, so its absence is not read as an oversight.
    expect(flatBranch).toContain('section.key !== "posted"');
  });
});
