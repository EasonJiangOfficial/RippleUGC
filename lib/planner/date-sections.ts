/**
 * Flat, date-driven planner sections — the DEFAULT planner shape.
 *
 * ```
 * UP NEXT
 * ⠿ ▸ GRWM hook test        Not started    Today 6:00pm
 * THIS WEEK
 * ⠿ ▸ storytime draft       Not started    Thu 12:00pm
 * ▸ POSTED (139)                                 ▾ expand
 * ```
 *
 * Why this exists alongside `sections.ts`'s `buildSections`:
 *
 *   - `buildSections` renders one section PER CREATIVE PHASE and hands back
 *     `PhaseGroup`s (phase → brand → posts). That is the `phase` grouping
 *     mode, and it is unchanged.
 *   - This builds sections by WHEN, over a flat post list, with no nesting at
 *     all. It is a sibling rather than a parameter on `buildSections` so that
 *     function's `PhaseGroup` contract — and every assertion already written
 *     against it — stays untouched.
 *
 * Status is conveyed BY SECTION rather than by a column (§8.3), and `POSTED`
 * is collapsed behind a count so the working list is ~15 rows instead of 147
 * (§9 Q31). Nothing is ever dropped: a post too far out for "this week" lands
 * in `LATER`, because a planner that silently hides rows reads as data loss.
 *
 * Pure and DOM-free.
 */

import { coerceCreativePhase } from "./creative-phase";
import type { PlannerPost } from "./grouping";

export type PlannerDateSectionKey = "upNext" | "thisWeek" | "later" | "posted";

export interface PlannerDateSection {
  readonly key: PlannerDateSectionKey;
  readonly label: string;
  readonly posts: ReadonlyArray<PlannerPost>;
  readonly totalPosts: number;
  /**
   * Collapsed on first paint. True only for `posted` — the 139-row archive
   * the owner wants "collapsed behind a count".
   */
  readonly defaultCollapsed: boolean;
}

const SECTION_ORDER: ReadonlyArray<PlannerDateSectionKey> = [
  "upNext",
  "thisWeek",
  "later",
  "posted",
];

export const PLANNER_DATE_SECTION_LABELS: Record<
  PlannerDateSectionKey,
  string
> = {
  upNext: "Up next",
  thisWeek: "This week",
  later: "Later",
  posted: "Posted",
};

/** "Up next" is anything already due or landing within this window. */
const UP_NEXT_WINDOW_MS = 48 * 60 * 60 * 1000;
/** "This week" reaches a further seven days past the Up-next window. */
const THIS_WEEK_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The phase decides. Owner, 2026-10-17: "Once a post has gone up move the post
 * to posted status but dont force to be there, if the user tries to move it
 * out that should be allowed". Every publish path moves the phase to POSTED on
 * the transition (lib/planner/publish-creative-phase.ts), so a PUBLISHED row
 * whose phase is not POSTED is one the creator moved out, and it must leave
 * this section. Forcing it here by status was the "force".
 *
 * A partial publish is the one exception: its auto-assigned phase is ERROR
 * (571 rows on production, 2026-10-17), and those stay in Posted as before.
 * A creator move to any other phase takes it out too.
 */
function isPosted(post: PlannerPost): boolean {
  const phase = coerceCreativePhase(post.creativePhase);
  if (phase === "POSTED") return true;
  return post.status === "PARTIALLY_PUBLISHED" && phase === "ERROR";
}

export function sectionKeyForPost(
  post: PlannerPost,
  now: number,
): PlannerDateSectionKey {
  if (isPosted(post)) return "posted";
  const at = Date.parse(post.scheduledAt);
  // An unparseable/absent date can't be placed on a timeline, and burying it
  // in "Later" is how a broken row goes unnoticed. Surface it at the top.
  if (Number.isNaN(at)) return "upNext";
  if (at <= now + UP_NEXT_WINDOW_MS) return "upNext";
  if (at <= now + UP_NEXT_WINDOW_MS + THIS_WEEK_WINDOW_MS) return "thisWeek";
  return "later";
}

export interface BuildDateSectionsOptions {
  /**
   * Keep the INCOMING order of `posts` within each section instead of
   * re-sorting by `scheduledAt`.
   *
   * WHICH SECTION a post lands in is always a function of its date — that is
   * what these sections mean. But the order WITHIN a section is the user's to
   * choose, and this flag is how the caller says "I already ordered these."
   *
   * Why it exists: the flat view is the DEFAULT planner shape, and it fed this
   * function a list that `PostPlannerTable` had already ordered by the chosen
   * sort mode (and, in custom mode, by the drag-and-drop `sortOrder`). Re-
   * sorting every bucket by `scheduledAt` here threw both away, so in the view
   * every user actually sees, the "Sort posts" control did nothing and a
   * drag-to-reorder PATCHed a new `sortOrder` the render path never read — the
   * row snapped back to its chronological slot. Both controls were inert.
   */
  readonly preserveOrder?: boolean;
}

/**
 * Group a flat post list into date sections, soonest first inside each.
 *
 * Empty sections are omitted — except `posted`, which is omitted only when
 * there is genuinely nothing posted (its collapsed header IS the affordance,
 * so rendering it at zero would be a dead control).
 *
 * Pass `preserveOrder` when the caller has already applied a user-chosen
 * order; see `BuildDateSectionsOptions`.
 */
export function buildDateSections(
  posts: ReadonlyArray<PlannerPost>,
  now: number = Date.now(),
  options: BuildDateSectionsOptions = {},
): PlannerDateSection[] {
  const buckets = new Map<PlannerDateSectionKey, PlannerPost[]>();
  for (const key of SECTION_ORDER) buckets.set(key, []);

  for (const post of posts) {
    buckets.get(sectionKeyForPost(post, now))!.push(post);
  }

  const out: PlannerDateSection[] = [];
  for (const key of SECTION_ORDER) {
    const bucket = buckets.get(key)!;
    if (bucket.length === 0) continue;
    // The caller already ordered these (sort mode / drag-and-drop) — bucketing
    // by date must not silently override a choice the user made.
    if (options.preserveOrder) {
      out.push({
        key,
        label: PLANNER_DATE_SECTION_LABELS[key],
        posts: bucket,
        totalPosts: bucket.length,
        defaultCollapsed: key === "posted",
      });
      continue;
    }
    // Posted reads newest-first (what did I just ship?); everything else is
    // soonest-first (what do I do next?). Ties break on id so a poll can't
    // shuffle rows under the cursor.
    const sorted = [...bucket].sort((a, b) => {
      const ta = Date.parse(a.scheduledAt);
      const tb = Date.parse(b.scheduledAt);
      const va = Number.isNaN(ta) ? (key === "posted" ? -Infinity : -Infinity) : ta;
      const vb = Number.isNaN(tb) ? (key === "posted" ? -Infinity : -Infinity) : tb;
      if (va !== vb) return key === "posted" ? vb - va : va - vb;
      return a.id.localeCompare(b.id);
    });
    out.push({
      key,
      label: PLANNER_DATE_SECTION_LABELS[key],
      posts: sorted,
      totalPosts: sorted.length,
      defaultCollapsed: key === "posted",
    });
  }
  return out;
}
