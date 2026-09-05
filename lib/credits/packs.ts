/**
 * Credit packs and the "how many credits do I actually need?" sizing maths.
 *
 * The owner's ask: *"a page that has the different credit packages and then a
 * slider for usability. The person should choose a package based on how many
 * videos they need edited and auto-posted and auto-warmed up."* So the input is
 * VIDEOS, not credits — a creator knows how many videos a month they publish,
 * and has no intuition for what a credit buys.
 *
 * ═══ THE RATES ARE NOT RE-STATED HERE ══════════════════════════════════════
 * `estimateCredits` prices through `priceCredits()` from lib/credits/rates.ts,
 * the same frozen table the LEDGER charges against. Hard-coding 2 and 4 in this
 * file would let the quote and the charge drift the moment a new rate version
 * is appended — the creator would be sold a pack sized against last year's
 * prices. Sizing must read the same table the meter does.
 *
 * ⚠️ THE SLIDER SIZES THE **PREMIUM** RAIL, AND ONLY THAT (2026-08-08).
 * API posting — Post-for-Me, every plan, bounded by `PLAN_LIMITS.postsPerDay` —
 * costs NO credits at all, so a creator who never uses the partner rail needs
 * NO pack. The owner framed the slider as *"how many videos they need edited and
 * auto-posted and auto-warmed up"*, and "auto-warmed up" is precisely the
 * premium rail: it is `PREMIUM_POST` that this quotes, not posting in general.
 * Quoting free API posts as if they cost credits would sell people a pack they
 * do not need, which is the most expensive kind of wrong number.
 *
 * ⚠️ WARMUP IS STILL NOT A SEPARATE LINE — for a stronger reason than before.
 * `PREMIUM_POST` is ONE coupled action ("posting + autowarmup … cost 0.5
 * credits PER PLATFORM", rate table v3, 2026-08-12), so asking a third time
 * "and how many warmed up?" would imply a charge that does not exist and quote
 * people high.
 *
 * ⚠️ THE ESTIMATE IS PLATFORM-AWARE, DEFAULTED TO THE MEASURED MEDIAN
 * (2026-08-13). It used to hard-code `unitCount = 1` (one platform per
 * premium post) with no way to say otherwise — since v3 prices PER platform
 * target, that quoted as little as a quarter of what a multi-platform creator
 * actually gets charged. Production fan-out over 2,757 posts: mean 2.65,
 * median 3, p90 4, max 4 (there are only 4 platforms —
 * `SUPPORTED_PLATFORMS`/prisma `enum Platform`: Instagram, TikTok, YouTube,
 * Facebook). `estimateCredits` now takes an explicit `platforms` argument,
 * DEFAULT_PLATFORM_COUNT (4 since the owner’s 2026-09-05 ruling; it was the
 * measured median 3 before that) when the caller has no better number,
 * clamped to [1, MAX_PLATFORMS_PER_POST]. The result carries
 * `platforms` back so the UI can LABEL the assumption instead of silently
 * baking it in — an unlabelled number that assumes 1 platform is the actual
 * defect this replaces. `lib/scheduling/hooks.ts` still charges the real
 * per-post target count at schedule time regardless of what this page
 * estimated; this is a planning quote, not the charge.
 */
import { CURRENT_BILLABLE_ACTIONS, priceCredits } from "@/lib/credits/rates";

/** What a month of work costs, in credits. */
export interface UsageEstimate {
  /** Videos posted ON THE PREMIUM RAIL (each includes its warmup). */
  videos: number;
  /** How many of those videos are sent to the editor pool. */
  edited: number;
  /**
   * Platforms assumed PER premium post, clamped to
   * [1, MAX_PLATFORMS_PER_POST]. Echoed back so the UI can label the
   * assumption instead of silently baking a platform count into the total.
   */
  platforms: number;
  /** Credits for the premium posts alone. */
  postCredits: number;
  /** Credits for the edits alone. */
  editCredits: number;
  /** What the month costs in total. */
  totalCredits: number;
}

/**
 * Default platform fan-out assumed per premium post, when the caller doesn't
 * pass a better number.
 *
 * ⛳ FOUR SINCE 2026-09-05, BY OWNER RULING, NOT BY MEASUREMENT. Owner, of the
 * credits page: *"on the credits page for calculating how many credits a person
 * needs for 4 platforms instead of 3"*. It was 3 — the measured MEDIAN of
 * production fan-out over 2,757 posts on 2026-08-13 (mean 2.65, median 3, p90 4,
 * max 4). That measurement is not wrong and is kept in the module header; the
 * owner is choosing a different default, and the reason is that this is a
 * PLANNING QUOTE. Quoting the median leaves the p90 creator short mid-month,
 * which is the failure that costs them posts; quoting all four leaves a
 * three-platform creator with credits in hand, which costs them nothing.
 *
 * 4 is also the CEILING (`MAX_PLATFORMS_PER_POST`) — there are only four
 * platforms in `enum Platform` — so this default can never over-quote.
 *
 * ⚠️ Still only a quote. `lib/scheduling/hooks.ts` charges the REAL per-post
 * target count at schedule time, whatever this page estimated.
 */
export const DEFAULT_PLATFORM_COUNT = 4;

/**
 * There are only 4 platforms — `enum Platform` in prisma/schema.prisma
 * (Instagram, TikTok, YouTube, Facebook) — so a per-post platform count can
 * never exceed this.
 */
export const MAX_PLATFORMS_PER_POST = 4;

/**
 * Slider ceiling. Agencies and multi-account operators run far past one-a-day,
 * and a ceiling that stops low quietly refuses to quote the customers with the
 * biggest bill. The edited slider is clamped to this one rather than carrying
 * its own maximum, so raising the ceiling raises both.
 *
 * ⚠️ IT MUST STAY ABOVE WHAT THE LARGEST PACK BUYS — 1,000 WAS NOT, AND THAT
 * HUNG THE SUITE (2026-09-01). The Agency pack (1,750 credits) buys 1,166
 * premium posts at the default fan-out, which a 1,000 ceiling cannot express:
 * `estimateCredits` saturates, so
 * `while (estimateCredits(n + 1, 0).totalCredits <= pack.credits) n++` in the
 * blurb-vs-estimator test never terminated. It did not fail, it SPUN — a
 * vitest file that produced no output at all. Raised to 2,000, which covers
 * the top pack with room, and pinned by a guard in this module's own test so
 * the next pack cannot re-arm it.
 *
 * At the top end (2,000 premium-posted, all edited) the month costs 11,000
 * credits — more than any single pack, which is why `recommendPack` falls back
 * to the largest instead of returning nothing.
 */
export const MAX_VIDEOS_PER_MONTH = 2000;

/**
 * Price a month of intended usage.
 *
 * `edited` is CLAMPED to `videos`: you cannot edit more videos than you post,
 * and letting the two sliders cross would quote a number the creator can never
 * spend. Both are clamped to non-negative integers so a hand-edited URL or a
 * fractional slider step cannot produce a fractional or negative quote.
 *
 * `platforms` defaults to `DEFAULT_PLATFORM_COUNT` (the measured median) and
 * is clamped to `[1, MAX_PLATFORMS_PER_POST]` — an invalid, missing, or
 * non-positive value falls back to the default rather than silently pricing
 * a nonsensical platform count.
 */
export function estimateCredits(
  videos: number,
  edited: number,
  platforms: number = DEFAULT_PLATFORM_COUNT,
): UsageEstimate {
  const v = Math.max(0, Math.min(MAX_VIDEOS_PER_MONTH, Math.floor(videos || 0)));
  // The /credits slider's own rule: you cannot edit more videos than you post.
  return estimateCreditsFor({ premiumPosts: v, edits: Math.min(v, edited), platforms });
}

/** The two metered volumes, stated INDEPENDENTLY. See {@link estimateCreditsFor}. */
export interface UsageVolumes {
  /** Videos going out on the PREMIUM rail (each carrying its own warm-up). */
  premiumPosts: number;
  /** Videos handed to the editor pool. NOT bounded by `premiumPosts`. */
  edits: number;
  /** Platforms per premium post. Defaults to {@link DEFAULT_PLATFORM_COUNT}. */
  platforms?: number;
}

/**
 * The arithmetic {@link estimateCredits} is built on, with the two volumes
 * UNCOUPLED.
 *
 * ⬅️ EXTRACTED 2026-09-03, not duplicated: `estimateCredits` now delegates
 * here, so there is still exactly one place a credit price is applied to a
 * month of work.
 *
 * ⚠️ WHY THE UNCOUPLING IS NEEDED. `estimateCredits` clamps `edited` to
 * `videos`, and on /credits that is right — its two sliders are "premium
 * posts" and "how many of those are edited". The plan recommender
 * (components/pricing/flow/recommend.ts) asks a DIFFERENT pair: total videos
 * posted (mostly on the FREE API rail) and how many are edited. There, edits
 * legitimately exceed premium posts — somebody can have every video edited and
 * none boosted — and the old clamp silently quoted them ZERO editing credits.
 * Both callers price through the same rate table either way.
 */
export function estimateCreditsFor({
  premiumPosts,
  edits,
  platforms = DEFAULT_PLATFORM_COUNT,
}: UsageVolumes): UsageEstimate {
  const v = Math.max(0, Math.min(MAX_VIDEOS_PER_MONTH, Math.floor(premiumPosts || 0)));
  const e = Math.max(0, Math.min(MAX_VIDEOS_PER_MONTH, Math.floor(edits || 0)));
  const rawPlatforms = Math.floor(platforms || 0);
  const p =
    rawPlatforms > 0 ? Math.min(MAX_PLATFORMS_PER_POST, rawPlatforms) : DEFAULT_PLATFORM_COUNT;

  const postCredits = v * priceCredits("PREMIUM_POST", p);
  const editCredits = e * priceCredits("EDIT");

  return {
    videos: v,
    edited: e,
    platforms: p,
    postCredits,
    editCredits,
    totalCredits: postCredits + editCredits,
  };
}

/**
 * A buyable pack.
 *
 * `priceEnvVar` names the Stripe price rather than carrying an amount: the
 * money lives in Stripe, and a dollar figure duplicated here would be a second
 * source of truth that silently goes stale after a price change. A pack whose
 * env var is unset is NOT sellable in this runtime and the page says so instead
 * of opening a checkout that 503s.
 *
 * ⚠️ A CREDIT NOW HAS A CASH VALUE, AND THESE PACKS IMPLY PRICES.
 * Owner, 2026-08-08: "One credit is $1 USD" (`CREDIT_CENTS`,
 * lib/credits/cash-value.ts). At that value these packs must sell for **$25 /
 * $100 / $300 / $750**. That is NOT asserted here and CANNOT be: the amounts
 * live in Stripe, which is the whole point of the paragraph above. Selling a
 * pack below its face value silently erases the 12.5% editing margin the editor
 * pay rate was derived from (lib/editor/earnings.ts, EDITOR_PAY_RATE_CENTS_V3).
 * Flagged for the owner in docs/plans/ripple-v2-spec-decisions.md, Q16.
 */
export interface CreditPack {
  /** Stable token. The topup route maps it to a price from a CLOSED table. */
  id: "refill" | "starter" | "creator" | "studio" | "agency";
  name: string;
  credits: number;
  priceEnvVar: string;
  /** One line on what the pack covers, in videos. */
  blurb: string;
}

/**
 * The pack shape a BROWSER is allowed to see.
 *
 * `priceEnvVar` is deliberately absent. It is the name of a server env var, and
 * `GET /api/credits/packs` ships this type instead of `CreditPack` so the wire
 * cannot carry either the variable's NAME or (by a later careless edit) its
 * value. The client sends back only `id`; the server re-resolves the price.
 */
export type PublicCreditPack = Omit<CreditPack, "priceEnvVar"> & {
  /**
   * What Stripe charges for this pack, in cents — read from the live Price at
   * request time, never stored here. OPTIONAL because it can genuinely be
   * unknown: a runtime with no `STRIPE_SECRET_KEY`, or a Stripe call that
   * failed, must still sell the pack. Everything derived from it degrades to
   * "no discount shown" rather than to a wrong number.
   *
   * ⚠️ IT IS NOT IN `CreditPack`. There is deliberately NO price literal in
   * this table (lib/credits/__tests__/cash-value.test.ts asserts the absence):
   * Stripe is the one place a price lives, and a second copy here could drift
   * from what the creator is actually charged.
   */
  priceCents?: number;
};

/**
 * Strip the server-only field. The one place the wire shape is produced.
 * `priceCents` is attached ONLY when the caller resolved a real amount — see
 * lib/stripe/pack-prices.ts, which is the server-side half (it lives there, not
 * here, because this closure is worker-safe and Prisma-only: see that file).
 */
export function toPublicPack(
  pack: CreditPack,
  priceCents?: number | null,
): PublicCreditPack {
  const { priceEnvVar: _priceEnvVar, ...rest } = pack;
  return typeof priceCents === "number" && Number.isFinite(priceCents) && priceCents > 0
    ? { ...rest, priceCents }
    : rest;
}

/**
 * ═══ THE VOLUME DISCOUNT IS DERIVED, NEVER TYPED ═══════════════════════════
 * Owner, 2026-09-01: *"As the credit packages increase add some discounts"*.
 * The obvious implementation — a `discountPercent: 20` beside each pack — is
 * the one thing that must not be built. Stripe is where a price actually
 * lives; a percentage written here would be a THIRD copy of a number (Stripe's
 * amount, the pack size, the claim) and the first two can move without the
 * third. At the time of writing only some of the discounted Stripe prices
 * exist, so a hardcoded ladder would already be advertising a discount this
 * runtime does not charge.
 *
 * So: the per-credit rate comes from the price Stripe reports, and the saving
 * is measured against the CHEAPEST-BY-SIZE pack that has one. The moment the
 * remaining prices are created the badges become correct on their own, and if
 * the owner picks different numbers than planned, nothing here disagrees with
 * the checkout.
 */
export interface PricedLike {
  credits: number;
  priceCents?: number;
}

/** Cents per credit, or `null` when this runtime does not know the price. */
export function centsPerCredit(pack: PricedLike): number | null {
  if (typeof pack.priceCents !== "number" || !Number.isFinite(pack.priceCents)) {
    return null;
  }
  if (!Number.isFinite(pack.credits) || pack.credits <= 0) return null;
  return pack.priceCents / pack.credits;
}

/**
 * The baseline every saving is quoted against: the SMALLEST pack that has a
 * known price. Smallest, not "the most expensive per credit" — the ladder is
 * meant to get cheaper as it grows, and measuring against the entry rung is
 * what makes "20% off" mean the thing a buyer thinks it means. Returns `null`
 * when no pack has a price, which is a real state (no Stripe key configured).
 */
function baselineCentsPerCredit(packs: readonly PricedLike[]): number | null {
  const priced = packs
    .filter((p) => centsPerCredit(p) !== null)
    .sort((a, b) => a.credits - b.credits);
  return priced.length ? centsPerCredit(priced[0]) : null;
}

/**
 * Whole percent off the baseline per-credit rate. **0 means "show nothing"**:
 * the baseline pack itself, a flat ladder where every pack costs the same per
 * credit, and an unknown price all return 0, so a "0% off" badge can never be
 * rendered. Rounded DOWN, so the badge never claims a bigger saving than the
 * checkout gives.
 */
export function packSavingPercent(
  pack: PricedLike,
  packs: readonly PricedLike[],
): number {
  const rate = centsPerCredit(pack);
  const base = baselineCentsPerCredit(packs);
  if (rate === null || base === null || base <= 0 || rate >= base) return 0;
  return Math.floor(((base - rate) / base) * 100);
}

/**
 * `starter` is the pack that exists today (CREDIT_TOPUP_PACK_CREDITS = 100 and
 * STRIPE_CREDIT_TOPUP_PRICE_ID), so this page can sell something on day one.
 * The other three are declared but inert until their price ids are created in
 * Stripe — see `sellablePacks`.
 *
 * ═══ WHY THERE IS A 25-CREDIT PACK BELOW THE STARTER (2026-08-08) ══════════
 * The ladder had a $100 floor. The commonest top-up moment in this product is
 * NOT "I am planning next month" — it is "I am 2 credits short of the edit I am
 * looking at right now" (`PostEditRequestPanel`'s INSUFFICIENT_CREDITS branch,
 * where the shortfall is usually a single-digit number). Charging $100 to
 * unblock a $4 action is the kind of price wall people abandon rather than pay,
 * and the whole model depends on top-ups being easy because the monthly
 * allotment is deliberately a SAMPLE (PRO 90 / MAX 190), not full coverage.
 *
 * 25 rather than 10: at 1 credit = $1 (lib/credits/cash-value.ts) a 10-credit
 * pack is a $10 card transaction, where the processing fee is a real fraction
 * of the sale. 25 covers 50 single-platform premium posts or several edited
 * videos — an unblocking purchase with a little runway left over, which is
 * the point.
 *
 * ═══ THE BLURB IS COMPUTED, NOT TYPED (2026-08-13) ══════════════════════════
 * These used to be hand-written strings ("200 premium posts" for the 100-
 * credit Starter pack) that hard-coded the OLD flat, 1-platform PREMIUM_POST
 * price. v3 prices per platform target, so a hand-written "200" quietly
 * assumed every post went to exactly one platform — up to 4x what the pack
 * actually buys at the measured fan-out. `packBlurb` below prices through
 * the SAME rate table and the SAME `DEFAULT_PLATFORM_COUNT` the slider next
 * to these cards uses, so the two numbers cannot drift apart the way the
 * typed string did.
 */
function packBlurb(creditsAmount: number): string {
  const postCost = priceCredits("PREMIUM_POST", DEFAULT_PLATFORM_COUNT);
  const comboCost = postCost + priceCredits("EDIT");
  const posts = Math.floor(creditsAmount / postCost);
  const combos = Math.floor(creditsAmount / comboCost);
  // ⛳ "like the estimate above" WAS A DANGLING DIRECTION (fixed 2026-08-31).
  // The 2026-08-31 /credits redesign moved the packs ABOVE the estimator, so
  // the parenthetical pointed at a card that is now below it. Copy that names
  // its own neighbour breaks the moment the neighbour moves; this states the
  // assumption instead, which is true wherever the blurb is rendered.
  return (
    `${posts} premium posts, or ${combos} with an edit each, ` +
    `at ${DEFAULT_PLATFORM_COUNT} platforms per post.`
  );
}

const RAW_CREDIT_PACKS: readonly Omit<CreditPack, "blurb">[] = [
  {
    id: "refill",
    name: "Refill",
    credits: 25,
    priceEnvVar: "STRIPE_CREDIT_PACK_REFILL_PRICE_ID",
  },
  {
    id: "starter",
    name: "Starter",
    credits: 100,
    priceEnvVar: "STRIPE_CREDIT_TOPUP_PRICE_ID",
  },
  {
    id: "creator",
    name: "Creator",
    credits: 300,
    priceEnvVar: "STRIPE_CREDIT_PACK_CREATOR_PRICE_ID",
  },
  {
    id: "studio",
    name: "Studio",
    credits: 750,
    priceEnvVar: "STRIPE_CREDIT_PACK_STUDIO_PRICE_ID",
  },
  // ═══ THE TOP RUNG IS SIZED FROM THE OWNER'S OWN SCALE (2026-09-01) ══════
  // Owner: *"I don't think you understand the scale of how many videos UGC
  // creators post. Some posts like 300 videos a month. There's no credit
  // package that will suit that right now."* He is right and it is not close:
  // 300 videos posted AND edited is
  // 300 * (PREMIUM_POST * DEFAULT_PLATFORM_COUNT + EDIT) credits under rate
  // table v3, while the old top rung (Studio, 750) covered under half of it. A
  // ladder whose largest pack cannot cover its heaviest real customer makes the
  // estimator's "covers your month" badge unreachable for exactly the creator
  // spending the most.
  //
  // ⛳ 1800 SINCE 2026-09-05, AND THE NUMBER IS DERIVED, NOT PICKED. It was
  // 1750, sized against a fan-out of 3 (300 * (0.5*3 + 4) = 1650, cleared with
  // margin). The owner then moved DEFAULT_PLATFORM_COUNT to 4, which re-priced
  // that same month at 300 * (0.5*4 + 4) = 1800 — so the top pack no longer
  // covered the scale it is named for, and Agency's blurb honestly dropped to
  // 291 videos. Owner: *"agency package should be 1800 then"*.
  //
  // ⚠️ 1800 lands EXACTLY on that month rather than clearing it, so the old
  // "310 videos should not fall off the ladder" margin is gone. That is the
  // owner's call and it is recorded here rather than silently padded, because
  // padding a price is not a decision a test or an agent gets to make.
  //
  // ⚠️ ITS STRIPE PRICE DOES NOT EXIST YET, AND THAT IS SAFE. `sellablePacks`
  // filters on the price env var being set and `GET /api/credits/packs` is
  // what /credits renders from, so this pack is INERT — never shown, never
  // buyable — until a one-time price exists and
  // STRIPE_CREDIT_PACK_AGENCY_PRICE_ID is set. Every pack below it shipped
  // the same way.
  {
    id: "agency",
    name: "Agency",
    credits: 1800,
    priceEnvVar: "STRIPE_CREDIT_PACK_AGENCY_PRICE_ID",
  },
];

export const CREDIT_PACKS: readonly CreditPack[] = Object.freeze(
  RAW_CREDIT_PACKS.map((p) => Object.freeze({ ...p, blurb: packBlurb(p.credits) })),
);

/** Packs this runtime can actually charge for (their Stripe price is set). */
export function sellablePacks(
  env: Record<string, string | undefined> = process.env,
): readonly CreditPack[] {
  return CREDIT_PACKS.filter((p) => Boolean(env[p.priceEnvVar]?.trim()));
}

/**
 * The smallest pack that covers the estimate, or the largest when nothing does.
 *
 * Recommending the largest on overflow — rather than nothing — is deliberate:
 * a creator planning 30 edited videos a month needs 150 credits, and an empty
 * recommendation reads as "we can't help you". Packs stack, so the biggest one
 * plus a repeat purchase is the honest answer. Returns null only when there is
 * genuinely nothing to sell.
 */
export function recommendPack<T extends { credits: number }>(
  totalCredits: number,
  packs: readonly T[],
): T | null;
export function recommendPack(totalCredits: number): CreditPack | null;
/**
 * GENERIC over the pack shape so /credits can recommend from the PUBLIC packs
 * the server said are sellable. It reads `credits` and nothing else; requiring
 * a full `CreditPack` would have forced the page to keep a client-side copy of
 * the table — the exact drift `sellablePacks` exists to prevent.
 */
export function recommendPack<T extends { credits: number }>(
  totalCredits: number,
  packs: readonly T[] = CREDIT_PACKS as unknown as readonly T[],
): T | null {
  if (packs.length === 0) return null;
  const ascending = [...packs].sort((a, b) => a.credits - b.credits);
  return ascending.find((p) => p.credits >= totalCredits) ?? ascending[ascending.length - 1];
}

/**
 * Guard: every action the CURRENT rate table prices must actually price, or a
 * quote silently under-reads.
 *
 * ⬅️ NARROWED (not deleted) on 2026-08-08 from `BILLABLE_ACTIONS` to
 * `CURRENT_BILLABLE_ACTIONS`. The old form asserted that EVERY action ever
 * published is priceable today, which is now false BY DESIGN: `POST` is a v1
 * action the v2 table deliberately does not price, because the API rail is not
 * credit-metered. Left as it was, this guard would throw rather than fail —
 * `priceCredits("POST")` raises `InvalidCreditEntryError` — so it would have
 * been "fixed" by deleting it. Narrowed instead, it still catches the thing it
 * was written for: an action added to the current table with a missing or
 * non-positive price.
 */
export function allActionsPriced(): boolean {
  return CURRENT_BILLABLE_ACTIONS.every((a) => Number.isFinite(priceCredits(a)));
}
