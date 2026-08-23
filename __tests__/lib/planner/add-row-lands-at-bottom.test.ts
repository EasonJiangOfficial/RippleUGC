/**
 * "Add row" sits at the BOTTOM of the section it adds to, so the row it
 * creates has to appear there too.
 *
 * Owner, 2026-08-20: *"on the post planner when you add row which is at the
 * bottom it adds it to the top of the table, make it add it to the bottom"*
 * (unorganised / flat view).
 *
 * This is an ORDERING test, not a rendering one. It runs the exact pipeline
 * `PostPlannerTable` runs for the flat view — `sortPostsForMode(flat, mode)`
 * then `buildDateSections(..., { preserveOrder: true })` — over the DEFAULT
 * sort mode, and over a slot picked by the real `nextAddRowSlot`. It fails on
 * a newest-first default because the new row carries the newest scheduledAt
 * and therefore leads the section.
 */
import { describe, it, expect } from "vitest";
import { nextAddRowSlot } from "@/lib/planner/add-row-slot";
import { buildDateSections } from "@/lib/planner/date-sections";
import {
  DEFAULT_PLANNER_SORT_MODE,
  sortPostsForMode,
} from "@/lib/planner/post-sort";
import type { PlannerPost } from "@/lib/planner/grouping";

/** Local ISO for `YYYY-MM-DD` at `hour` — the planner schedules in LOCAL time. */
function localIso(date: string, hour: number): string {
  const [y, m, d] = date.split("-").map((n) => parseInt(n, 10));
  return new Date(y, m - 1, d, hour, 0, 0, 0).toISOString();
}

function row(id: string, scheduledAt: string): PlannerPost {
  return {
    id,
    description: "",
    scheduledAt,
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    campaignId: "c1",
    sortOrder: 0,
  } as unknown as PlannerPost;
}

/** The flat view's ordering pipeline, verbatim from PostPlannerTable. */
function flatUpNext(posts: readonly PlannerPost[], now: number) {
  const sections = buildDateSections(
    sortPostsForMode(posts, DEFAULT_PLANNER_SORT_MODE),
    now,
    { preserveOrder: true },
  );
  return sections.find((s) => s.key === "upNext");
}

describe("Add row lands at the BOTTOM of the flat section", () => {
  const today = "2026-08-23";
  const now = new Date(`${today}T12:30:00`).getTime();

  it("appends the new row after every existing row in the section", () => {
    const existing = [
      row("a", localIso(today, 9)),
      row("b", localIso(today, 10)),
      row("c", localIso(today, 11)),
    ];

    const slot = nextAddRowSlot({
      today,
      scheduledAtIsos: existing.map((p) => p.scheduledAt),
    });
    const added = row("new", slot.scheduledAt);

    const section = flatUpNext([...existing, added], now);
    expect(section).toBeDefined();
    const ids = section!.posts.map((p) => p.id);
    expect(ids).toHaveLength(4);
    expect(ids[ids.length - 1]).toBe("new");
  });

  it("stays at the bottom for back-to-back adds", () => {
    let posts: PlannerPost[] = [row("a", localIso(today, 9))];
    for (const id of ["n1", "n2", "n3"]) {
      const slot = nextAddRowSlot({
        today,
        scheduledAtIsos: posts.map((p) => p.scheduledAt),
      });
      posts = [...posts, row(id, slot.scheduledAt)];
    }
    const ids = flatUpNext(posts, now)!.posts.map((p) => p.id);
    expect(ids).toEqual(["a", "n1", "n2", "n3"]);
  });

  it("does not reorder rows that are already overdue below newer ones", () => {
    // Overdue rows lead the section — "Up next" means what to do next.
    const posts = [
      row("newer", localIso(today, 11)),
      row("overdue", new Date(now - 20 * 60 * 60 * 1000).toISOString()),
    ];
    const ids = flatUpNext(posts, now)!.posts.map((p) => p.id);
    expect(ids).toEqual(["overdue", "newer"]);
  });
});
