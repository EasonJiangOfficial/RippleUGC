/**
 * Single definition site for the popular-creators view-count qualification
 * bar (owner ruling 2026-07-23): "just add all the creators and then sort by
 * most viral... keep it so the popular creators are any creators that's
 * gotten a video over 10,000 views."
 *
 * Applies to EVERY PublicCreator row regardless of `source` as of 2026-07-26.
 * It used to be consulted only for PLATFORM-sourced rows (auto-created by
 * lib/inspiration/connected-account-popular-sync.ts from a creator's own
 * ConnectedAccount), exempting the admin-curated "External creators" corpus
 * entirely — see `deriveAutoIsPopular` below for why that was ruled a bug.
 *
 * This module also owns the full derivation (not just the bar) so that light
 * consumers — the admin service in ./popular-creators.ts, the DB-only pass in
 * ./auto-popularity-reconcile.ts — can decide popularity without importing
 * lib/popular-creator-sync.ts and dragging its RapidAPI/yt-dlp scrape
 * dependencies into a Next.js route bundle. popular-creator-sync re-exports
 * `deriveAutoIsPopular` for the call sites that already import it from there.
 *
 * Future-tunable: bump this one constant to change the bar site-wide — every
 * write path and every test that pins the qualification matrix imports it
 * from here rather than re-typing a literal.
 */
import type { PublicCreatorSource } from "@prisma/client";
import { isPlaceholderHandle } from "@/lib/inspiration/placeholder-handle";

export const POPULAR_VIEW_THRESHOLD = 10_000;

/** True when a creator's best video clears the popular-creators view bar. */
export function qualifiesAsPopular(maxVideoViews: number): boolean {
  return maxVideoViews >= POPULAR_VIEW_THRESHOLD;
}

/**
 * The inputs `deriveAutoIsPopular` reads. An object rather than positional
 * args on purpose: four of the five fields are booleans, and a positional
 * call site silently means the wrong thing the moment anyone reorders them.
 */
export interface AutoPopularityInputs {
  source: PublicCreatorSource;
  /**
   * The row's stored `PublicCreator.username`. Read ONLY to detect an
   * unresolved `ref:<platform>:<id>` synthetic placeholder (see
   * `isPlaceholderHandle` / lib/posts/reference-from-url.ts) — rung 0 below.
   * Not otherwise part of the popularity decision.
   */
  username: string;
  /** Admin override, POSITIVE arm — beats the view threshold. */
  promotedByAdmin: boolean;
  /** Admin override, NEGATIVE arm — beats the view threshold. */
  excludedByAdmin: boolean;
  /** PLATFORM rows only: is a live ConnectedAccount still backing this row? */
  autoActive: boolean;
  /** Denormalized MAX(PublicCreatorVideo.viewCount). */
  maxVideoViews: number;
}

/**
 * Derive the `isPopular` write for a creator from a (re)computed
 * `maxVideoViews`. This is the single decision function for "should this
 * creator be on the Popular Creators page"; every write path — syncCreator,
 * refreshPublicCreator, the DB-only reconcile pass, and the admin override
 * endpoint's AUTO branch — routes through it, so they cannot disagree.
 *
 * PRECEDENCE, highest first:
 *
 *  0. `isPlaceholderHandle(username)` → ALWAYS false. A `ref:<platform>:<id>`
 *     row (lib/posts/reference-from-url.ts:deriveCreatorUsername) is a
 *     synthetic isolation stub for a pasted reference video — there is no
 *     real, linkable public identity behind it. That is a DATA-INTEGRITY
 *     FACT about the row, not a curation preference, so it outranks even
 *     `promotedByAdmin`: an admin cannot legitimately "promote" a row with no
 *     account to send a viewer to. This rung was added 2026-07-26 alongside
 *     rung 4 going source-agnostic (below) — before that change a `ref:` stub
 *     defaulted to `source: ADMIN` but was invisible to auto-promotion
 *     because ADMIN rows were exempt outright; widening rung 4 to every
 *     source silently made every `ref:` stub with one high-view video
 *     eligible again, which is the bug this rung closes. Enforced
 *     STRUCTURALLY here (not by omission) — see the module doc on
 *     reference-from-url.ts for why omission alone stopped being enough.
 *  1. PLATFORM row with `autoActive: false` → ALWAYS false. The backing
 *     ConnectedAccount was disconnected or its owner deleted, and the
 *     reconciler's churn pass already forced isPopular false
 *     (lib/inspiration/connected-account-popular-sync.ts). That is a
 *     provenance FACT, not a curation preference, so it outranks even a
 *     manual promotion — otherwise the whole-corpus reconcile pass would
 *     resurrect rows for creators who have left the platform. Note this arm
 *     did not previously need to exist here: a churned row drops out of every
 *     scrape-selection predicate, so the derivation never ran on one. The
 *     DB-only pass sweeps EVERY row, so the guard has to be explicit now.
 *     `promotedByAdmin` is not cleared when this fires, so if the creator
 *     reconnects (autoActive back to true) the manual promotion resumes by
 *     itself.
 *  2. `promotedByAdmin` → true. THE MANUAL OVERRIDE (owner ask 2026-07-26:
 *     "allow me to just promote someone to popular creator... overrides the
 *     10k requirement"). Deliberately unconditional on view count — that is
 *     the entire point of the control.
 *  3. `excludedByAdmin` → false. An admin's removal is permanent; the
 *     creator never re-promotes on views alone.
 *  4. Otherwise → the view threshold (>=10k on the best-ever video).
 *
 * SOURCE NO LONGER GATES THIS (2026-07-26, owner ruling). This function used
 * to `return undefined` for every `source !== "PLATFORM"` row, i.e. auto-
 * promotion applied ONLY to creators auto-joined from their own connected
 * account and never to the admin-curated "External creators" corpus. The
 * owner reported the consequence directly — an external creator with a
 * 42,195-view video sitting off the Popular Creators page — and ruled the
 * bail a bug: "The 87 [creators] over should be promoted to popular." A
 * read-only production probe put the true figure at 121; the 87 came from the
 * stale denormalized column (see the drift note on `maxVideoViews` in
 * prisma/schema.prisma). Admin curation is now expressed through the two
 * override flags rather than through `source`, which is what those flags were
 * for in the first place.
 *
 * Returns a definite boolean — never `undefined`. The old tri-state existed
 * only to encode "don't touch ADMIN rows"; with the source gate gone there is
 * nothing left to abstain about, and an always-defined return removes the
 * `...(isPopular !== undefined ? { isPopular } : {})` conditional spread from
 * every call site.
 */
export function deriveAutoIsPopular(inputs: AutoPopularityInputs): boolean {
  if (isPlaceholderHandle(inputs.username)) return false;
  if (inputs.source === "PLATFORM" && !inputs.autoActive) return false;
  if (inputs.promotedByAdmin) return true;
  if (inputs.excludedByAdmin) return false;
  return qualifiesAsPopular(inputs.maxVideoViews);
}
