/**
 * Pure helpers for the planner's Ultra viral-script "format context" —
 * P3 (creator surface) of the plan. When the daily script-drop engine's
 * pick matched a currently-published `TrendingFormat`, the row carries
 * `ScheduledPost.trendingFormatId` (see lib/ultra/script-drop.ts P1). This
 * module derives the small "format name + why this works" pairing the
 * planner row and slideout surface for that row — never touching drop
 * logic, ranking, dedupe, or LLM generation (those stay exactly as they
 * were before P3).
 *
 * Kept out of PostPlannerTable/PlannerSlideout so production code and tests
 * call the SAME logic — the established lib/planner pattern (drive-fill.ts,
 * ultra-script.ts).
 *
 * CLIENT-SAFE: this module is imported by PlannerSlideout/PostPlannerTable,
 * which render in the browser bundle. It must import ONLY dependency-free
 * leaves — `extractHook` comes from `lib/inspiration/extract-hook.ts`
 * (never `lib/inspiration/enrich.ts`, whose graph pulls in Prisma, OpenAI,
 * and redis-pubsub via lib/capacity/instrument and breaks the client build).
 */
import { extractHook } from "@/lib/inspiration/extract-hook";

/** Minimal post shape the helper needs (subset of the planner's ApiPost /
 *  the slideout's ExistingPost). */
export interface FormatContextPostLike {
  readonly trendingFormatId?: string | null;
  /** Joined server-side (GET /api/posts + GET /api/posts/[id]) from the
   *  TrendingFormat row `trendingFormatId` points at. Null/absent when the
   *  format was deleted/unpublished after the row was created, or on every
   *  pre-P1 / tier-1/tier-2 row. */
  readonly trendingFormat?: { readonly name: string; readonly description: string } | null;
  /** Fallback source for the "why this works" line when the format's own
   *  description is blank — the row's own (possibly LLM-personalized)
   *  script/caption, run through the same hook heuristic the drop's LLM
   *  step already uses (lib/inspiration/extract-hook.ts extractHook). We
   *  can't re-derive from the ORIGINAL reference video's transcript here —
   *  only its display snapshot (title/thumbnail) survives onto the planner
   *  row, not its transcript. */
  readonly script?: string | null;
  readonly description?: string | null;
}

export interface FormatContext {
  readonly name: string;
  /** One-line "why this works" — null only if the format's description AND
   *  the row's own script/caption are both empty (should not happen for a
   *  genuine script-drop row; script-drop.ts skips any slot with neither). */
  readonly whyThisWorks: string | null;
}

/**
 * Derives the format-context pairing for a planner row, or null when the
 * row has no format (no trendingFormatId, or the joined format is missing —
 * e.g. deleted/unpublished since the drop). Rows with no format render
 * byte-identical to today — this is the ONLY gate callers need.
 */
export function formatContextFor(post: FormatContextPostLike): FormatContext | null {
  if (!post.trendingFormatId || !post.trendingFormat) return null;
  const description = post.trendingFormat.description.trim();
  const whyThisWorks = description.length > 0
    ? description
    : extractHook(post.script ?? null, post.description ?? null);
  return { name: post.trendingFormat.name, whyThisWorks };
}
