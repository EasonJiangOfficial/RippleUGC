/**
 * lib/planner/date-sections.ts — the DEFAULT planner shape.
 *
 * D7: flat, soonest first, light section headers, `Posted` collapsed behind a
 * count. These are the rules that make the working list ~15 rows instead of
 * 147 (§9 Q31), so they are pinned here rather than left to the component.
 */
import { describe, it, expect } from "vitest";
import {
  buildDateSections,
  sectionKeyForPost,
  PLANNER_DATE_SECTION_LABELS,
} from "@/lib/planner/date-sections";
import type { PlannerPost } from "@/lib/planner/grouping";

const NOW = Date.parse("2026-08-02T12:00:00.000Z");

function post(over: Partial<PlannerPost> & { id: string }): PlannerPost {
  return {
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description: null,
    scheduledAt: new Date(NOW).toISOString(),
    campaignId: null,
    ...over,
  };
}

const hours = (n: number) => new Date(NOW + n * 3_600_000).toISOString();

describe("sectionKeyForPost", () => {
  it("puts an overdue row in Up next, not out of sight", () => {
    expect(sectionKeyForPost(post({ id: "a", scheduledAt: hours(-72) }), NOW)).toBe(
      "upNext",
    );
  });

  it("puts anything inside 48h in Up next", () => {
    expect(sectionKeyForPost(post({ id: "a", scheduledAt: hours(1) }), NOW)).toBe("upNext");
    expect(sectionKeyForPost(post({ id: "b", scheduledAt: hours(47) }), NOW)).toBe("upNext");
  });

  it("puts the following week in This week", () => {
    expect(sectionKeyForPost(post({ id: "a", scheduledAt: hours(72) }), NOW)).toBe(
      "thisWeek",
    );
  });

  it("puts anything beyond in Later — nothing is dropped", () => {
    expect(sectionKeyForPost(post({ id: "a", scheduledAt: hours(24 * 30) }), NOW)).toBe(
      "later",
    );
  });

  it("routes a POSTED phase to Posted regardless of its date", () => {
    expect(
      sectionKeyForPost(
        post({ id: "a", creativePhase: "POSTED", scheduledAt: hours(1) }),
        NOW,
      ),
    ).toBe("posted");
  });

  it("lets a creator move a PUBLISHED row out of Posted", () => {
    // Owner, 2026-10-17: "dont force to be there". Publishing moves the phase
    // to POSTED once; a PUBLISHED row with another phase was moved out by the
    // creator and goes back to its date section.
    expect(
      sectionKeyForPost(
        post({ id: "a", status: "PUBLISHED", creativePhase: "FEEDBACK", scheduledAt: hours(-24) }),
        NOW,
      ),
    ).toBe("upNext");
    expect(
      sectionKeyForPost(
        post({ id: "b", status: "PUBLISHED", creativePhase: "EDITING", scheduledAt: hours(72) }),
        NOW,
      ),
    ).toBe("thisWeek");
  });

  it("keeps a partial publish (auto ERROR) in Posted, and lets the creator move it out", () => {
    expect(
      sectionKeyForPost(
        post({ id: "a", status: "PARTIALLY_PUBLISHED", creativePhase: "ERROR", scheduledAt: hours(-24) }),
        NOW,
      ),
    ).toBe("posted");
    expect(
      sectionKeyForPost(
        post({ id: "b", status: "PARTIALLY_PUBLISHED", creativePhase: "FILMING", scheduledAt: hours(-24) }),
        NOW,
      ),
    ).toBe("upNext");
  });

  it("surfaces an unparseable date at the TOP rather than burying it", () => {
    expect(sectionKeyForPost(post({ id: "a", scheduledAt: "not-a-date" }), NOW)).toBe(
      "upNext",
    );
  });
});

describe("buildDateSections", () => {
  it("orders sections Up next → This week → Later → Posted", () => {
    const sections = buildDateSections(
      [
        post({ id: "later", scheduledAt: hours(24 * 30) }),
        post({ id: "posted", creativePhase: "POSTED" }),
        post({ id: "week", scheduledAt: hours(72) }),
        post({ id: "next", scheduledAt: hours(2) }),
      ],
      NOW,
    );
    expect(sections.map((s) => s.key)).toEqual([
      "upNext",
      "thisWeek",
      "later",
      "posted",
    ]);
  });

  it("omits empty sections entirely", () => {
    const sections = buildDateSections([post({ id: "a", scheduledAt: hours(2) })], NOW);
    expect(sections.map((s) => s.key)).toEqual(["upNext"]);
  });

  it("returns nothing at all for an empty planner", () => {
    expect(buildDateSections([], NOW)).toEqual([]);
  });

  it("collapses ONLY Posted by default", () => {
    const sections = buildDateSections(
      [
        post({ id: "next", scheduledAt: hours(2) }),
        post({ id: "posted", creativePhase: "POSTED" }),
      ],
      NOW,
    );
    const byKey = Object.fromEntries(sections.map((s) => [s.key, s.defaultCollapsed]));
    expect(byKey.upNext).toBe(false);
    expect(byKey.posted).toBe(true);
  });

  it("sorts upcoming rows SOONEST first", () => {
    const sections = buildDateSections(
      [
        post({ id: "c", scheduledAt: hours(10) }),
        post({ id: "a", scheduledAt: hours(1) }),
        post({ id: "b", scheduledAt: hours(5) }),
      ],
      NOW,
    );
    expect(sections[0].posts.map((p) => p.id)).toEqual(["a", "b", "c"]);
  });

  it("sorts Posted NEWEST first — what did I just ship?", () => {
    const sections = buildDateSections(
      [
        post({ id: "old", creativePhase: "POSTED", scheduledAt: hours(-100) }),
        post({ id: "new", creativePhase: "POSTED", scheduledAt: hours(-1) }),
      ],
      NOW,
    );
    expect(sections[0].posts.map((p) => p.id)).toEqual(["new", "old"]);
  });

  it("breaks a full tie on id so a 15s poll can't shuffle rows under the cursor", () => {
    const at = hours(3);
    const sections = buildDateSections(
      [
        post({ id: "zzz", scheduledAt: at }),
        post({ id: "aaa", scheduledAt: at }),
      ],
      NOW,
    );
    expect(sections[0].posts.map((p) => p.id)).toEqual(["aaa", "zzz"]);
  });

  it("carries a count and a human label on every section", () => {
    const sections = buildDateSections(
      [
        post({ id: "a", scheduledAt: hours(1) }),
        post({ id: "b", scheduledAt: hours(2) }),
      ],
      NOW,
    );
    expect(sections[0].totalPosts).toBe(2);
    expect(sections[0].label).toBe(PLANNER_DATE_SECTION_LABELS.upNext);
  });

  it("never mutates the input array", () => {
    const input = [
      post({ id: "b", scheduledAt: hours(9) }),
      post({ id: "a", scheduledAt: hours(1) }),
    ];
    const before = input.map((p) => p.id);
    buildDateSections(input, NOW);
    expect(input.map((p) => p.id)).toEqual(before);
  });
});

/* ------------------------------------------------------------------ *
 * preserveOrder — the caller's order is the USER's order.
 *
 * Sectioning is by date; ORDER WITHIN a section belongs to whoever chose it.
 * The flat view (the default for every user) hands this function a list it has
 * already ordered by the chosen sort mode — and, in custom mode, by the
 * drag-and-drop `sortOrder`. Re-sorting each bucket by `scheduledAt` threw
 * both away, which is why the "Sort posts" control and drag-to-reorder were
 * BOTH inert in the shipped default view.
 * ------------------------------------------------------------------ */
describe("buildDateSections — preserveOrder", () => {
  it("keeps the caller's order inside a section instead of re-sorting by date", () => {
    // Deliberately NOT chronological: this is what a "Most recent" sort or a
    // drag-to-reorder hands in.
    const input = [
      post({ id: "late", scheduledAt: hours(40) }),
      post({ id: "soon", scheduledAt: hours(1) }),
      post({ id: "mid", scheduledAt: hours(20) }),
    ];
    const sections = buildDateSections(input, NOW, { preserveOrder: true });
    expect(sections[0].key).toBe("upNext");
    expect(sections[0].posts.map((p) => p.id)).toEqual(["late", "soon", "mid"]);
  });

  it("still routes rows to sections BY DATE — order is preserved, bucketing is not overridden", () => {
    const sections = buildDateSections(
      [
        post({ id: "later1", scheduledAt: hours(24 * 30) }),
        post({ id: "next1", scheduledAt: hours(2) }),
        post({ id: "week1", scheduledAt: hours(72) }),
        post({ id: "next2", scheduledAt: hours(1) }),
      ],
      NOW,
      { preserveOrder: true },
    );
    expect(sections.map((s) => s.key)).toEqual(["upNext", "thisWeek", "later"]);
    // Within Up next the CALLER's relative order survives (next1 before next2)
    // even though next2 is sooner.
    expect(sections[0].posts.map((p) => p.id)).toEqual(["next1", "next2"]);
    expect(sections[1].posts.map((p) => p.id)).toEqual(["week1"]);
    expect(sections[2].posts.map((p) => p.id)).toEqual(["later1"]);
  });

  it("preserves order in Posted too — it does not force newest-first", () => {
    const sections = buildDateSections(
      [
        post({ id: "old", creativePhase: "POSTED", scheduledAt: hours(-100) }),
        post({ id: "new", creativePhase: "POSTED", scheduledAt: hours(-1) }),
      ],
      NOW,
      { preserveOrder: true },
    );
    expect(sections[0].key).toBe("posted");
    expect(sections[0].posts.map((p) => p.id)).toEqual(["old", "new"]);
  });

  it("still reports counts, labels and the collapsed Posted default", () => {
    const sections = buildDateSections(
      [
        post({ id: "a", scheduledAt: hours(2) }),
        post({ id: "b", scheduledAt: hours(1) }),
        post({ id: "p", creativePhase: "POSTED", scheduledAt: hours(-5) }),
      ],
      NOW,
      { preserveOrder: true },
    );
    expect(sections[0].totalPosts).toBe(2);
    expect(sections[0].label).toBe(PLANNER_DATE_SECTION_LABELS.upNext);
    expect(sections[0].defaultCollapsed).toBe(false);
    const posted = sections.find((s) => s.key === "posted")!;
    expect(posted.defaultCollapsed).toBe(true);
  });

  it("defaults to the date sort when the option is absent (existing callers unchanged)", () => {
    const input = [
      post({ id: "late", scheduledAt: hours(40) }),
      post({ id: "soon", scheduledAt: hours(1) }),
    ];
    expect(
      buildDateSections(input, NOW).map((s) => s.posts.map((p) => p.id)),
    ).toEqual([["soon", "late"]]);
  });

  it("does not mutate the input array under preserveOrder either", () => {
    const input = [
      post({ id: "b", scheduledAt: hours(9) }),
      post({ id: "a", scheduledAt: hours(1) }),
    ];
    const before = input.map((p) => p.id);
    buildDateSections(input, NOW, { preserveOrder: true });
    expect(input.map((p) => p.id)).toEqual(before);
  });
});
