/**
 * The popular-creators view bar — and, since 2026-07-26, the single place
 * that says what the bar is now FOR.
 *
 * ─── The correction ────────────────────────────────────────────────────────
 *
 * Until 2026-07-26 this module decided popularity: any creator whose best
 * video cleared 10,000 views was written `isPopular = true` automatically, on
 * every sync and on the whole-corpus reconcile pass. The owner reversed that
 * ruling the same day, in these words:
 *
 *   "for popular creators I made a mistake, dont auto put creators with over
 *    10k views per vid as a popular creator, notify me in admin page and I
 *    manually get to reject or approve them to be a popular creator"
 *
 * So the bar no longer PROMOTES anybody. It is now a REVIEW TRIGGER: clearing
 * it puts a creator in front of an admin (see
 * lib/inspiration/popular-review-queue.ts), and nothing else. The only thing
 * that makes a creator popular is `promotedByAdmin` — an explicit human
 * decision. This is a forward-only rule; creators promoted under the old rule
 * were grandfathered into `promotedByAdmin` by
 * prisma/migrations/20260726150000_grandfather_popular_creators, in the same
 * deploy as this change, precisely so no reconcile could empty the page in
 * between ("for the creators already promoted keep them").
 *
 * ─── Why the derivation still lives here ───────────────────────────────────
 *
 * Unchanged from before: light consumers — the admin service in
 * ./popular-creators.ts, the DB-only pass in ./auto-popularity-reconcile.ts —
 * need to decide popularity without importing lib/popular-creator-sync.ts and
 * dragging its RapidAPI/yt-dlp scrape dependencies into a Next.js route
 * bundle. popular-creator-sync re-exports `deriveAutoIsPopular` for the call
 * sites that already import it from there.
 */
import type { PublicCreatorSource } from "@prisma/client";

/**
 * The view bar. NO LONGER a promotion rule — see this module's header. It is
 * the threshold at which a creator becomes worth an admin's attention, i.e.
 * the predicate behind the admin review queue.
 *
 * Future-tunable: bump this one constant to change the bar site-wide — every
 * read path and every test that pins it imports it from here rather than
 * re-typing a literal.
 */
export const POPULAR_VIEW_THRESHOLD = 10_000;

/**
 * True when a creator's best video clears the review bar, i.e. the creator is
 * a CANDIDATE an admin should look at.
 *
 * Deliberately NOT named `qualifiesAsPopular` any more (it was, until
 * 2026-07-26): nothing qualifies as popular on views alone, and a function
 * called `qualifiesAsPopular` is exactly the thing a future change would wire
 * back into a write path by accident.
 */
export function meetsPopularReviewBar(maxVideoViews: number): boolean {
  return maxVideoViews >= POPULAR_VIEW_THRESHOLD;
}

/**
 * The inputs `deriveAutoIsPopular` reads. An object rather than positional
 * args on purpose: four of the five fields are booleans, and a positional
 * call site silently means the wrong thing the moment anyone reorders them.
 */
export interface AutoPopularityInputs {
  source: PublicCreatorSource;
  /** Admin override, POSITIVE arm — the ONLY thing that makes a row popular. */
  promotedByAdmin: boolean;
  /** Admin override, NEGATIVE arm — a permanent rejection. */
  excludedByAdmin: boolean;
  /** PLATFORM rows only: is a live ConnectedAccount still backing this row? */
  autoActive: boolean;
  /**
   * Denormalized MAX(PublicCreatorVideo.viewCount). Still carried on this
   * shape because every caller has it and the reconcile pass writes it — but
   * READ BY NOTHING HERE any more, on purpose. See the header: views do not
   * promote. It stays on the interface so the review-queue predicate and the
   * derivation keep one vocabulary, and so removing it doesn't churn six call
   * sites for no behavioural gain.
   */
  maxVideoViews: number;
}

/**
 * Derive the `isPopular` write for a creator. This is the single decision
 * function for "should this creator be on the Popular Creators page"; every
 * write path — syncCreator, refreshPublicCreator, the DB-only reconcile pass,
 * and the admin override endpoint — routes through it, so they cannot
 * disagree.
 *
 * PRECEDENCE, highest first:
 *
 *  1. PLATFORM row with `autoActive: false` → ALWAYS false. The backing
 *     ConnectedAccount was disconnected or its owner deleted, and the
 *     reconciler's churn pass already forced isPopular false
 *     (lib/inspiration/connected-account-popular-sync.ts). That is a
 *     provenance FACT, not a curation preference, so it outranks even a
 *     manual promotion — otherwise the whole-corpus reconcile pass would
 *     resurrect rows for creators who have left the platform.
 *     `promotedByAdmin` is not cleared when this fires, so if the creator
 *     reconnects (autoActive back to true) the promotion resumes by itself.
 *  2. `excludedByAdmin` → false. An admin's REMOVE is permanent. Checked
 *     before `promotedByAdmin` purely as belt-and-braces: every write path
 *     keeps the two flags mutually exclusive, so this can only fire on a row
 *     corrupted by a direct SQL edit — and if it ever does, the safe answer
 *     is "stay off the public page".
 *  3. `promotedByAdmin` → true. The admin said yes. That is the whole rule.
 *  4. Otherwise → FALSE.
 *
 * THE VIEW COUNT IS NOT CONSULTED (owner ruling 2026-07-26). Arm 4 used to
 * read `maxVideoViews >= POPULAR_VIEW_THRESHOLD`, which is what auto-promoted
 * 149 creators into the corpus without anyone approving them. If you are
 * reading this because you want a creator to promote automatically: that is
 * the behaviour the owner explicitly removed. Route them through the review
 * queue (lib/inspiration/popular-review-queue.ts) instead.
 */
export function deriveAutoIsPopular(inputs: AutoPopularityInputs): boolean {
  if (inputs.source === "PLATFORM" && !inputs.autoActive) return false;
  if (inputs.excludedByAdmin) return false;
  return inputs.promotedByAdmin;
}
