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

  it("routes a PUBLISHED status to Posted even when the phase lags behind", () => {
    // The two are independent: the worker publishes, the phase is a creator
    // label. A published row must not sit in "Up next" because nobody dragged
    // its phase across.
    expect(
      sectionKeyForPost(
        post({ id: "a", status: "PUBLISHED", creativePhase: "EDITING" }),
        NOW,
      ),
    ).toBe("posted");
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
