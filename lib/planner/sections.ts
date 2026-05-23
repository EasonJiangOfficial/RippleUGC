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

  // Browse mode: always render one section per view-phase, PLUS any
  // populated phase that leaked through the row-level view-filter (e.g.
  // a POSTED-phase post whose publish status is still SCHEDULED —
  // visiblePostsForView keeps it, so the POSTED section must also be
  // rendered or the row would silently disappear).
  // Codex review pass-3 P1: my pass-2 fix only patched the row filter;
  // this completes the fix at the section-list builder.
  const byPhase = new Map<CreativePhase, PhaseGroup>();
  for (const g of filtered) byPhase.set(g.phase, g);

  const baseSections: RenderSection[] = phasesForView(view).map((phase) => {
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

  // Append any populated phase NOT already in baseSections (terminal
  // phases that the view filter let through due to the dual-axis check).
  const baseSet = new Set(baseSections.map((s) => s.phase));
  const extras: RenderSection[] = [];
  for (const g of filtered) {
    if (baseSet.has(g.phase)) continue;
    if (g.totalPosts === 0) continue;
    extras.push({
      phase: g.phase,
      totalPosts: g.totalPosts,
      brandGroups: g.brandGroups,
      isEmpty: false,
    });
  }
  return [...baseSections, ...extras];
}
