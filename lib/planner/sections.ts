/**
 * Stable quick-add slot index passed to PlannerSlideout.
 *
 * PlannerSlideout auto-saves drafts under
 *   planner-draft:{campaignId}:{date}:{slotIndex}
 * and removes the draft on successful submit. A `Date.now()`-based index
 * would orphan a draft on every click — a stable constant means a user can
 * click "Add a post" → type a draft → close → click again and continue
 * editing the same draft. The constant lives here so both the per-brand
 * "+ New page" CTA and the per-section EmptyStatusRow handler share the
 * same value. Codex-review-2 contract: slotIndex < 1000 is treated as a
 * template slot, >= 1000 as a quick-add draft.
 */
export const QUICK_ADD_SLOT = 1000;

/**
 * Args passed to the parent's `onRowClick` (the existing PlannerSlideout
 * signature) when a per-section EmptyStatusRow is activated.
 *
 * Status prefill is intentionally NOT plumbed through — the slideout
 * doesn't yet accept one. The pure shape keeps wiring easy to test
 * without a DOM.
 */
export interface AddPostArgs {
  readonly campaignId: string;
  readonly date: string;
  readonly postId: undefined;
  readonly slotIndex: number;
}

/**
 * Derive the slideout-open args for the per-section "Add a post" click.
 *
 * The slideout opens with NO campaign pre-seeded (forces the user to pick
 * one), today's date, and the stable QUICK_ADD_SLOT so draft auto-save
 * keys are deterministic.
 */
export function deriveAddPostArgs(today: string): AddPostArgs {
  return {
    campaignId: "",
    date: today,
    postId: undefined,
    slotIndex: QUICK_ADD_SLOT,
  };
}

/**
 * Render-section builder for the post planner.
 *
 * Bridges the (filtered) StatusGroup output of `groupPosts` and the planner
 * table's render loop. Its responsibility: decide which status sections to
 * render at all, and tag each one as empty or populated.
 *
 *   browse mode (no search query):
 *     ALWAYS render one section per status in the current view, even when
 *     zero posts match. Empty sections get `isEmpty: true` so the renderer
 *     shows a single "Add a post to {status}" placeholder row instead of
 *     any brand sub-groups.
 *
 *   search mode (query is non-empty):
 *     Render only sections that contain matching posts — never inject empty
 *     placeholders since those would crowd out the real matches.
 *
 * Extracted from PostPlannerTable so the section construction logic is
 * unit-testable without rendering React.
 */

import type {
  BrandGroup,
  PostStatus,
  StatusGroup,
} from "./grouping";
import { statusesForView, type PlannerView } from "./view-state";

export interface RenderSection {
  readonly status: PostStatus;
  readonly totalPosts: number;
  readonly brandGroups: ReadonlyArray<BrandGroup>;
  /** True when the section has zero posts and should render a placeholder. */
  readonly isEmpty: boolean;
}

/**
 * Build the planner's render-section list.
 *
 * @param filtered     Post-search-filter StatusGroup array (output of
 *                     `groupPosts` followed by the table's search reducer).
 * @param view         The current view tab ("active" | "all").
 * @param query        The current search query — empty / whitespace string
 *                     means "browse mode", which triggers the always-render
 *                     per-status behavior.
 */
export function buildSections(
  filtered: ReadonlyArray<StatusGroup>,
  view: PlannerView,
  query: string,
): RenderSection[] {
  // Search mode: respect the filtered result exactly.
  if (query.trim()) {
    return filtered.map((g) => ({
      status: g.status,
      totalPosts: g.totalPosts,
      brandGroups: g.brandGroups,
      isEmpty: false,
    }));
  }

  // Browse mode: always render one section per view-status.
  const byStatus = new Map<PostStatus, StatusGroup>();
  for (const g of filtered) byStatus.set(g.status, g);

  return statusesForView(view).map((status) => {
    const g = byStatus.get(status);
    if (g) {
      return {
        status: g.status,
        totalPosts: g.totalPosts,
        brandGroups: g.brandGroups,
        isEmpty: false,
      };
    }
    return {
      status,
      totalPosts: 0,
      brandGroups: [],
      isEmpty: true,
    };
  });
}
