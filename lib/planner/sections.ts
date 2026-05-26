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
 * planner phase (with isEmpty=true for zero-post phases); search mode
 * filters to only sections that contain matches.
 *
 * The legacy Active/All view toggle was removed (2026-05-26) — every
 * phase, including POSTED, is now always rendered.
 */

import type { BrandGroup, PhaseGroup } from "./grouping";
import type { CreativePhase } from "./creative-phase";
import { phasesForView } from "./view-state";

export interface RenderSection {
  readonly phase: CreativePhase;
  readonly totalPosts: number;
  readonly brandGroups: ReadonlyArray<BrandGroup>;
  readonly isEmpty: boolean;
}

export function buildSections(
  filtered: ReadonlyArray<PhaseGroup>,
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

  // Browse mode: always render one section per phase (all 5 phases,
  // including POSTED). Populated phases override the empty placeholder.
  const byPhase = new Map<CreativePhase, PhaseGroup>();
  for (const g of filtered) byPhase.set(g.phase, g);

  return phasesForView().map((phase) => {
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
