/**
 * Quick-add slot index for PlannerSlideout drafts (stable so drafts persist
 * across clicks of the same per-section "+ Add" affordance).
 */
export const QUICK_ADD_SLOT = 1000;

export interface AddPostArgs {
  readonly campaignId: string;
  readonly date: string;
  readonly postId: undefined;
  readonly slotIndex: number;
}

export function deriveAddPostArgs(today: string): AddPostArgs {
  return {
    campaignId: "",
    date: today,
    postId: undefined,
    slotIndex: QUICK_ADD_SLOT,
  };
}

/**
 * Render-section builder. Browse mode always renders one section per
 * visible phase (with isEmpty=true for zero-post phases); search mode
 * filters to only sections that contain matches.
 */

import type { BrandGroup, PhaseGroup } from "./grouping";
import type { CreativePhase } from "./creative-phase";
import { phasesForView, type PlannerView } from "./view-state";

export interface RenderSection {
  readonly phase: CreativePhase;
  readonly totalPosts: number;
  readonly brandGroups: ReadonlyArray<BrandGroup>;
  readonly isEmpty: boolean;
}

export function buildSections(
  filtered: ReadonlyArray<PhaseGroup>,
  view: PlannerView,
  query: string,
): RenderSection[] {
  if (query.trim()) {
    return filtered.map((g) => ({
      phase: g.phase,
      totalPosts: g.totalPosts,
      brandGroups: g.brandGroups,
      isEmpty: false,
    }));
  }

  const byPhase = new Map<CreativePhase, PhaseGroup>();
  for (const g of filtered) byPhase.set(g.phase, g);

  return phasesForView(view).map((phase) => {
    const g = byPhase.get(phase);
    if (g) {
      return {
        phase: g.phase,
        totalPosts: g.totalPosts,
        brandGroups: g.brandGroups,
        isEmpty: false,
      };
    }
    return { phase, totalPosts: 0, brandGroups: [], isEmpty: true };
  });
}
