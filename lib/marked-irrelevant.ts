/**
 * "Mark Irrelevant" actor normalization — the ONE place that turns the raw
 * PlatformPost.markedIrrelevantAt/markedIrrelevantBy columns into the actor
 * the UIs reason about.
 *
 * Column semantics (see prisma/schema.prisma):
 *  - markedIrrelevantBy is "BRAND" | "CREATOR" going forward;
 *  - legacy rows may carry the acting brand-side userId, and a null By with a
 *    non-null At is a legacy brand mark — BOTH are treated as BRAND.
 *
 * Money safety hangs off this mapping: a creator may only undo marks whose
 * actor is CREATOR, so anything ambiguous must resolve to BRAND (fail closed —
 * a creator can never un-disown a video the brand disowned).
 */

export const IRRELEVANT_BY_BRAND = "BRAND";
export const IRRELEVANT_BY_CREATOR = "CREATOR";

export type MarkedIrrelevantActor =
  | typeof IRRELEVANT_BY_BRAND
  | typeof IRRELEVANT_BY_CREATOR;

/**
 * The actor behind a post's CURRENT irrelevant mark, or null when the post is
 * not marked. Pure — safe in routes and tests alike.
 */
export function markedIrrelevantActor(post: {
  markedIrrelevantAt: Date | null;
  markedIrrelevantBy: string | null;
}): MarkedIrrelevantActor | null {
  if (post.markedIrrelevantAt == null) return null;
  return post.markedIrrelevantBy === IRRELEVANT_BY_CREATOR
    ? IRRELEVANT_BY_CREATOR
    : IRRELEVANT_BY_BRAND;
}
