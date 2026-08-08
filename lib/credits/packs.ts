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
 * the same frozen table the LEDGER charges against. Hard-coding 1 and 4 in this
 * file would let the quote and the charge drift the moment a new rate version
 * is appended — the creator would be sold a pack sized against last year's
 * prices. Sizing must read the same table the meter does.
 *
 * ⚠️ WARMUP IS NOT A SEPARATE LINE. rates.ts is explicit: POST covers the post
 * AND its warmup across every platform (spec Q1 folds warmup into the post
 * price). The slider therefore asks for videos and how many need EDITING —
 * asking a third time "and how many warmed up?" would imply a charge that does
 * not exist and quote people high.
 */
import { BILLABLE_ACTIONS, priceCredits } from "@/lib/credits/rates";

/** What a month of work costs, in credits. */
export interface UsageEstimate {
  /** Videos posted (each includes its warmup). */
  videos: number;
  /** How many of those videos are sent to the editor pool. */
  edited: number;
  /** Credits for the posts alone. */
  postCredits: number;
  /** Credits for the edits alone. */
  editCredits: number;
  /** What the month costs in total. */
  totalCredits: number;
}

/**
 * Slider ceiling. 1,000/mo, not 30: agencies and multi-account operators run
 * far past one-a-day, and a ceiling that stops at 30 quietly refuses to quote
 * the customers with the biggest bill. The edited slider is clamped to this
 * one rather than carrying its own maximum, so raising the ceiling raises both.
 *
 * At the top end (1,000 posted, all edited) the month costs 5,000 credits —
 * more than any single pack, which is why `recommendPack` falls back to the
 * largest instead of returning nothing.
 */
export const MAX_VIDEOS_PER_MONTH = 1000;

/**
 * Price a month of intended usage.
 *
 * `edited` is CLAMPED to `videos`: you cannot edit more videos than you post,
 * and letting the two sliders cross would quote a number the creator can never
 * spend. Both are clamped to non-negative integers so a hand-edited URL or a
 * fractional slider step cannot produce a fractional or negative quote.
 */
export function estimateCredits(videos: number, edited: number): UsageEstimate {
  const v = Math.max(0, Math.min(MAX_VIDEOS_PER_MONTH, Math.floor(videos || 0)));
  const e = Math.max(0, Math.min(v, Math.floor(edited || 0)));

  const postCredits = v * priceCredits("POST");
  const editCredits = e * priceCredits("EDIT");

  return {
    videos: v,
    edited: e,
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
 * lib/credits/cash-value.ts). At that value these packs must sell for **$100 /
 * $300 / $750**. That is NOT asserted here and CANNOT be: the amounts live in
 * Stripe, which is the whole point of the paragraph above. Selling a pack below
 * its face value silently erases the 12.5% editing margin the editor pay rate
 * was derived from (lib/editor/earnings.ts, EDITOR_PAY_RATE_CENTS_V3). Flagged
 * for the owner in docs/plans/ripple-v2-spec-decisions.md, Q16.
 */
export interface CreditPack {
  /** Stable token. The topup route maps it to a price from a CLOSED table. */
  id: "starter" | "creator" | "studio";
  name: string;
  credits: number;
  priceEnvVar: string;
  /** One line on what the pack covers, in videos. */
  blurb: string;
}

/**
 * `starter` is the pack that exists today (CREDIT_TOPUP_PACK_CREDITS = 100 and
 * STRIPE_CREDIT_TOPUP_PRICE_ID), so this page can sell something on day one.
 * The larger two are declared but inert until their price ids are created in
 * Stripe — see `sellablePacks`.
 */
export const CREDIT_PACKS: readonly CreditPack[] = Object.freeze([
  {
    id: "starter",
    name: "Starter",
    credits: 100,
    priceEnvVar: "STRIPE_CREDIT_TOPUP_PRICE_ID",
    blurb: "100 posts, or 20 posts with an edit each.",
  },
  {
    id: "creator",
    name: "Creator",
    credits: 300,
    priceEnvVar: "STRIPE_CREDIT_PACK_CREATOR_PRICE_ID",
    blurb: "300 posts, or 60 posts with an edit each.",
  },
  {
    id: "studio",
    name: "Studio",
    credits: 750,
    priceEnvVar: "STRIPE_CREDIT_PACK_STUDIO_PRICE_ID",
    blurb: "750 posts, or 150 posts with an edit each.",
  },
]);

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
export function recommendPack(
  totalCredits: number,
  packs: readonly CreditPack[] = CREDIT_PACKS,
): CreditPack | null {
  if (packs.length === 0) return null;
  const ascending = [...packs].sort((a, b) => a.credits - b.credits);
  return ascending.find((p) => p.credits >= totalCredits) ?? ascending[ascending.length - 1];
}

/** Guard: every billable action must be priced, or a quote silently under-reads. */
export function allActionsPriced(): boolean {
  return BILLABLE_ACTIONS.every((a) => Number.isFinite(priceCredits(a)));
}
