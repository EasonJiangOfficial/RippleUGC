/**
 * WHAT A PLAN'S CREDITS ACTUALLY BUY, IN VIDEOS.
 *
 * ⛔ EDITING ONLY SINCE 2026-10-21. Owner: *"disable the credits system except
 * for editing"* / *"boosted posting no longer exists"*. Credits buy edits and
 * nothing else; posting is free on every plan. So every boosted figure below
 * is 0, a "full" video is one edit, and `boostOnlyVideos` is 0. The exports
 * keep their names so the pricing surfaces keep compiling while they drop
 * their boosted rows. The notes further down describe the boosted era.
 *
 * Owner, 2026-09-04: *"next to the credits have an i that breaks down how many
 * videos those credits will get you in terms of videos fully edited and posted
 * to 3 platforms and warmed up and only warmup and posting to 3 platforms, also
 * mention how you can buy more credits at a discount"* · *"and how you can post
 * normally to all platforms without warmup and editing for free up to posting
 * limit"* · *"and it doesn't cost any credits"*.
 *
 * ═══ EVERY NUMBER IS PRICED THROUGH THE LEDGER'S OWN TABLE ═════════════════
 * Nothing here re-types 4, 0.5 or 3. `priceCredits()` (lib/credits/rates.ts) is
 * the same function the DEBIT goes through, so a rate table v4 moves the
 * tooltip and the charge together or moves neither. The allotments come from
 * `MONTHLY_CREDIT_ALLOTMENT` and the free daily ceiling from `PLAN_LIMITS`,
 * which are the records the grant and the publisher enforce.
 *
 * ═══ THE TWO RAILS, RESTATED BECAUSE THIS TOOLTIP IS WHERE THEY MEET ═══════
 *   API RAIL      Post-for-Me. Every sold plan. Bounded ONLY by
 *                 `PLAN_LIMITS[plan].postsPerDay`, and priced at NOTHING —
 *                 the current rate table does not price `POST` at all
 *                 (lib/credits/rates.ts, "THE TWO FULFILMENT RAILS"). That is
 *                 the owner's *"it doesn't cost any credits"*, and it is why
 *                 {@link CreditBreakdown.freePostsPerDay} is a plain plan limit
 *                 with no credit figure beside it.
 *   PREMIUM RAIL  the partner's phones: warm the account up, then post.
 *                 `PREMIUM_POST`, priced PER PLATFORM TARGET since rate v3.
 *
 * And `EDIT` is a third, per-VIDEO charge that does NOT multiply by platform —
 * one edit is one unit of human work on one video however many platforms it
 * later lands on. So a "fully done" video is one EDIT plus N platform targets,
 * and a "boosted only" video is just the N targets.
 *
 * ⛔ WHAT IS DELIBERATELY ABSENT: A DISCOUNT PERCENT. The owner also asked to
 * *"mention how you can buy more credits at a discount"*. The pack SIZES are in
 * this repo (`CREDIT_PACKS`, lib/credits/packs.ts) but the PRICES are not and
 * cannot be — they live in Stripe and are read per request by
 * lib/stripe/pack-prices.ts, behind `GET /api/credits/packs`, which requires an
 * authenticated credit-metered creator. A landing visitor is anonymous, so no
 * percent is derivable for them, and `packSavingPercent` on unpriced packs
 * correctly returns 0. The copy therefore states the SHAPE of the ladder
 * ("cheaper per credit the bigger the pack") and quotes no figure. ⛔ Do not
 * "fix" this by typing $25 / $100 / $300 / $750 in here: that is the exact
 * second-source-of-truth lib/credits/packs.ts refuses to create.
 *
 * This module is PURE: no React, no I/O, no Prisma.
 */
import { MONTHLY_CREDIT_ALLOTMENT, type CreditMeteredPlan } from "@/lib/credits/plans";
import { MAX_PLATFORMS_PER_POST } from "@/lib/credits/packs";
import { priceCredits } from "@/lib/credits/rates";
import { PLAN_LIMITS } from "@/lib/plan-features";

/**
 * ⛳ HOW MANY PLATFORMS A BOOSTED VIDEO GOES TO — THE PRICING SURFACE'S ONE
 * SOURCE (2026-09-04).
 *
 * Owner, on the boosted diagram, which drew Instagram, TikTok and YouTube and
 * priced a video across three: *"have facebook on there an include it in
 * calculations"*.
 *
 * Ripple boosts to FOUR platforms, and every card already says so:
 * `lib/pricing-display.ts` ("Auto-post to Instagram, TikTok, YouTube &
 * Facebook"), `lib/plan-features.ts` and the Lite card's own
 * `plan.line.lite.2`. So the diagram, the tooltip, the credit bar and the
 * recommender all read THIS, and a fifth platform moves them together.
 *
 * ⚠️ IT IS `MAX_PLATFORMS_PER_POST`, NOT A TYPED 4. That constant is the count
 * of platforms one post may fan out to at all (lib/credits/packs.ts) — i.e.
 * the platforms this product HAS — which is exactly what "boost it everywhere"
 * means. Typing 4 here would be a second platform list that goes stale the day
 * a fifth network ships.
 *
 * ⛔ IT IS NOT `DEFAULT_PLATFORM_COUNT`, AND THE DIFFERENCE IS THE POINT.
 * That one is the measured MEDIAN fan-out (3) — the right assumption for
 * /credits, where a signed-in creator is estimating a bill against their own
 * mixed history. This surface is not an estimate of past behaviour; it is the
 * quote for the thing being sold, and the thing being sold posts to all four.
 */
export const BOOSTED_PLATFORMS = MAX_PLATFORMS_PER_POST;

/**
 * The platform count the tooltip quotes. One alias, kept because the tooltip
 * is a different reader's question ("what do MY credits buy") than the
 * diagram's ("where does a boosted video go") even though the answer is now
 * the same number.
 */
export const BREAKDOWN_PLATFORMS = BOOSTED_PLATFORMS;

/** Clamp to the range `priceCredits` will accept: a whole 1..4 platforms. */
function platformsOrDefault(platforms: number): number {
  const p = Math.floor(platforms);
  return p > 0 ? Math.min(MAX_PLATFORMS_PER_POST, p) : BOOSTED_PLATFORMS;
}

/**
 * Warm-up + posting on the partner's phones, across `platforms` platforms.
 * NOT editing. This is the owner's second case: *"only warmup and posting to
 * 3 platforms"*.
 */
export function creditsPerBoostedVideo(
  platforms: number = BOOSTED_PLATFORMS,
): number {
  void platforms;
  // Boosted posting has ended (2026-10-21); posting costs no credits.
  return 0;
}

/**
 * The whole job on one video: edited, warmed up, posted across `platforms`.
 *
 * ⚠️ THE EDIT IS ADDED ONCE, NOT PER PLATFORM. `EDIT` does not multiply by
 * fan-out (lib/credits/rates.ts, "FAN-OUT: WHICH ACTIONS MULTIPLY"), so
 * multiplying it here would over-quote a 3-platform video by 8 credits and
 * understate what a plan covers by a factor of nearly three.
 */
export function creditsPerFullVideo(
  platforms: number = BOOSTED_PLATFORMS,
): number {
  // Editing only (2026-10-21): the edit is the whole charge.
  return priceCredits("EDIT") + creditsPerBoostedVideo(platforms);
}

/**
 * One EDIT, in credits. The per-VIDEO human-work charge; it does NOT multiply
 * by platform (lib/credits/rates.ts, "FAN-OUT: WHICH ACTIONS MULTIPLY").
 */
export function creditsPerEdit(): number {
  return priceCredits("EDIT");
}

/**
 * One boosted post on ONE platform. The unit the ledger actually charges since
 * rate v3, and the number the result chapter has to say out loud before
 * "{n} credits a video" can mean anything to a reader.
 */
export function creditsPerBoostedPlatform(): number {
  // Boosted posting has ended (2026-10-21).
  return 0;
}

/**
 * A credit amount as the UI says it: `4`, `1.5`, `0.5`. Never `4.0`.
 *
 * ⚠️ THE RATE TABLE PRICES IN HALVES since v3 (`PREMIUM_POST` is 0.5 credits
 * per platform target, lib/credits/rates.ts), so a graphic that prints a
 * boosted post's price with `String(n)` is fine and one that rounds it says
 * "0" or "1" for a real charge of 0.5. `Number.toLocaleString` with a
 * `maximumFractionDigits` of 1 keeps the half and drops a trailing zero from
 * the whole numbers beside it, so a tile row reads "4" and "0.5" rather than
 * "4.0" and "0.5".
 *
 * ⛔ `en-US` IS PINNED, deliberately. This is a NUMBER inside an English
 * sentence template the catalogues interpolate; formatting it to the visitor's
 * locale would put a comma decimal inside a sentence whose other figures come
 * from `toLocaleString("en-US")` two lines away.
 */
export function formatCredits(credits: number): string {
  return credits.toLocaleString("en-US", { maximumFractionDigits: 1 });
}

export interface CreditBreakdown {
  plan: CreditMeteredPlan;
  /** The plan's monthly allotment. */
  credits: number;
  /** Platforms each premium post fans out to. */
  platforms: number;
  /** Videos edited AND warmed up AND posted, if every credit went there. */
  fullVideos: number;
  /** Videos warmed up and posted, no editing, if every credit went there. */
  boostOnlyVideos: number;
  /**
   * Videos EDITED and nothing else, if every credit went there.
   *
   * ⚠️ THE THIRD ALTERNATIVE, ADDED 2026-09-04. The result chapter says what a
   * month of credits buys as "about {n} boosted videos, or about {m} edits, or
   * a mix", because editing and boosting are the only two things credits pay
   * for and a reader who only wants editing has no figure otherwise.
   */
  editOnlyVideos: number;
  /** One edit, in credits. See {@link creditsPerEdit}. */
  perEdit: number;
  /** One boosted post on one platform. See {@link creditsPerBoostedPlatform}. */
  perBoostedPlatform: number;
  /** One boosted video across {@link CreditBreakdown.platforms} platforms. */
  perBoostedVideo: number;
  /** API posts a day — free, credit-free, and the ceiling on that rail. */
  freePostsPerDay: number;
}

/**
 * A plan's credits, said in videos.
 *
 * ⚠️ FLOORED, NEVER ROUNDED. "About 17 videos" on a budget that pays for 16.36
 * of them is a number the customer cannot reach; flooring makes every figure
 * one the allotment genuinely covers. The copy says "about" because the two
 * counts are alternatives, not a plan a creator has to pick between.
 */
export function creditBreakdown(
  plan: CreditMeteredPlan,
  platforms: number = BOOSTED_PLATFORMS,
): CreditBreakdown {
  const p = platformsOrDefault(platforms);
  const credits = MONTHLY_CREDIT_ALLOTMENT[plan];
  return {
    plan,
    credits,
    platforms: p,
    fullVideos: Math.floor(credits / creditsPerFullVideo(p)),
    // Boosted posting has ended (2026-10-21): credits buy no posting.
    boostOnlyVideos: 0,
    editOnlyVideos: Math.floor(credits / creditsPerEdit()),
    perEdit: creditsPerEdit(),
    perBoostedPlatform: creditsPerBoostedPlatform(),
    perBoostedVideo: creditsPerBoostedVideo(p),
    // ⚠️ LOWER-CASED because `PLAN_LIMITS` is keyed by the lower-case tier name
    // while the credit records are keyed by the upper-case `Plan`. One record
    // per domain, and this is the one place the two meet.
    freePostsPerDay:
      PLAN_LIMITS[plan.toLowerCase() as "pro" | "max"].postsPerDay,
  };
}
