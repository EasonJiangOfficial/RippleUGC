/**
 * Manual match selection state machine.
 *
 * The manual-matching panel lets a user build "matches" by clicking video
 * cards across four platform columns (Instagram / TikTok / YouTube /
 * Facebook). Each match becomes ONE UnifiedVideo group holding 2 TO 4 posts
 * — one per platform — never a set of pairwise links.
 *
 * This module is pure (no React, no DOM) so the selection rules can be unit
 * tested directly. The panel renders `MatchSelection` and dispatches clicks
 * through `selectPost`.
 *
 * ── Rules ────────────────────────────────────────────────────────────────
 * • A draft holds at most one post per platform.
 * • Clicking a post whose platform slot is EMPTY adds it to the draft.
 * • Clicking the post that is already in the draft removes it (toggle off).
 * • Clicking a post on a platform ALREADY FILLED in the draft (by a
 *   different post) commits the current draft as a match and starts a fresh
 *   draft with the just-clicked post. The 2→3→4 completion is just "that
 *   platform slot was empty" — it stays in the SAME draft and never bounces.
 * • A draft with ≥2 posts is "complete" and can be committed to one group.
 */

/** The four platforms a unified video can span. */
export type MatchPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";

/** Minimal shape the state machine needs from an unmatched post. */
export interface DraftPost {
  id: string;
  platform: MatchPlatform;
}

/**
 * One committed match — the post ids that will become a single UnifiedVideo
 * group. Always 2 to 4 ids, each from a distinct platform.
 */
export interface CommittedMatch {
  postIds: string[];
}

/**
 * The full selection state: the in-progress draft (a partial map of
 * platform → post id) plus the matches already committed in this session.
 */
export interface MatchSelection {
  /** Platform → post id for the draft currently being built. */
  draft: Partial<Record<MatchPlatform, string>>;
  /** Matches committed so far — each becomes one group on submit. */
  committed: CommittedMatch[];
}

/** A fresh, empty selection. */
export function emptySelection(): MatchSelection {
  return { draft: {}, committed: [] };
}

/** Post ids currently held in the draft, in platform order. */
const PLATFORM_ORDER: readonly MatchPlatform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];

/** Post ids in the draft (platform-ordered). */
export function draftPostIds(draft: MatchSelection["draft"]): string[] {
  return PLATFORM_ORDER.map((p) => draft[p]).filter(
    (id): id is string => id !== undefined,
  );
}

/** A draft is committable once it spans at least two platforms. */
export function isDraftComplete(draft: MatchSelection["draft"]): boolean {
  return draftPostIds(draft).length >= 2;
}

/** Every post id that is locked into an already-committed match. */
export function committedPostIds(committed: CommittedMatch[]): Set<string> {
  return new Set(committed.flatMap((m) => m.postIds));
}

/**
 * Apply a card click to the selection and return a NEW selection
 * (immutable). `post` is the clicked card.
 *
 * - Clicking a post already in a committed match is a no-op.
 * - Clicking the post already in the draft toggles it off.
 * - Clicking a post on an empty draft slot adds it (this is also the
 *   2→3→4 completion path — it never commits, never bounces).
 * - Clicking a post on a filled draft slot commits the draft (if it has
 *   ≥2 posts) and starts a new draft with the clicked post.
 */
export function selectPost(
  state: MatchSelection,
  post: DraftPost,
): MatchSelection {
  // Already locked into a committed match — ignore.
  if (committedPostIds(state.committed).has(post.id)) {
    return state;
  }

  const slot = state.draft[post.platform];

  // Clicking the exact post already in the draft toggles it off.
  if (slot === post.id) {
    const nextDraft = { ...state.draft };
    delete nextDraft[post.platform];
    return { draft: nextDraft, committed: state.committed };
  }

  // The platform slot is empty — add the post to the current draft.
  // Covers the first click, the second platform, AND the 2→3→4 completion:
  // they all just fill an empty slot in the SAME draft.
  if (slot === undefined) {
    return {
      draft: { ...state.draft, [post.platform]: post.id },
      committed: state.committed,
    };
  }

  // The platform slot is filled by a DIFFERENT post — the user has moved
  // on. Commit the current draft (if it spans ≥2 platforms) and start a
  // fresh draft with the just-clicked post. A 1-post draft can't be a
  // match, so it is discarded rather than committed.
  const committed = isDraftComplete(state.draft)
    ? [...state.committed, { postIds: draftPostIds(state.draft) }]
    : state.committed;

  return {
    draft: { [post.platform]: post.id },
    committed,
  };
}

/** Toggle a single post off the draft by its platform (for explicit removal). */
export function removeFromDraft(
  state: MatchSelection,
  platform: MatchPlatform,
): MatchSelection {
  if (state.draft[platform] === undefined) return state;
  const nextDraft = { ...state.draft };
  delete nextDraft[platform];
  return { draft: nextDraft, committed: state.committed };
}

/** Drop a committed match by index. */
export function removeCommitted(
  state: MatchSelection,
  index: number,
): MatchSelection {
  if (index < 0 || index >= state.committed.length) return state;
  return {
    draft: state.draft,
    committed: state.committed.filter((_, i) => i !== index),
  };
}

/**
 * Collapse the selection into the final list of matches to submit: every
 * committed match, plus the current draft if it is complete (≥2 posts).
 * Each entry becomes ONE UnifiedVideo group.
 */
export function finalizeMatches(state: MatchSelection): CommittedMatch[] {
  const matches = [...state.committed];
  if (isDraftComplete(state.draft)) {
    matches.push({ postIds: draftPostIds(state.draft) });
  }
  return matches;
}

/** Total number of matches that would be submitted (committed + ready draft). */
export function pendingMatchCount(state: MatchSelection): number {
  return finalizeMatches(state).length;
}

/**
 * Build a selection whose committed list is exactly `matches` and whose draft
 * is empty. Used to restore the panel after a partial submit so the matches
 * that failed to save stay selected and the user can retry them.
 */
export function selectionFromMatches(
  matches: CommittedMatch[],
): MatchSelection {
  return { draft: {}, committed: matches.map((m) => ({ postIds: m.postIds })) };
}
