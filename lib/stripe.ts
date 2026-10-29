import Stripe from "stripe";
import { legacyLitePriceIds } from "@/lib/stripe/lite-legacy";

let _stripe: Stripe | null = null;

export function getStripe(): Stripe {
  if (!_stripe) {
    if (!process.env.STRIPE_SECRET_KEY) {
      throw new Error("STRIPE_SECRET_KEY is not set");
    }
    _stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
      apiVersion: "2026-02-25.clover",
      // ══════════════════════════════════════════════════════════════════════
      // A BOUNDED WORST CASE, BECAUSE STRIPE IS AWAITED INSIDE REQUESTS THE UI
      // GATES ON.
      //
      // stripe-node's defaults are `timeout: 80_000` and `maxNetworkRetries: 2`
      // — measured on this client, not assumed. That is up to ~240 s of
      // blocking on ONE call, and `GET /api/user/plan` awaits
      // `syncPlanFromStripe` inline before it can answer what is unlocked
      // (observed once: `GET /api/user/plan 200 in 3.8min`). A third-party
      // outage must degrade to the best-known DB plan PROMPTLY; the route
      // already knows how to do that (it catches, alerts PLAN_SYNC_FAILED and
      // returns the DB plan) — it just had no clock on getting there.
      //
      // 20 s × (1 + 1 retry) = ~40 s worst case per call, still generous for a
      // Stripe API call that normally answers in well under a second.
      //
      // ⛳ SET ON THE CLIENT, NOT PER CALL SITE. Every Stripe read in the app
      // routes through this one constructor (`getStripe`, and the `stripe`
      // Proxy that defers to it), so one bound here covers checkout, the
      // webhook's live-subscription reads and the plan sync alike, and a call
      // site added later cannot forget it. The UI-critical read ALSO carries
      // its own, much shorter budget — see app/api/user/plan/route.ts.
      // ══════════════════════════════════════════════════════════════════════
      timeout: 20_000,
      maxNetworkRetries: 1,
    });
  }
  return _stripe;
}

/** @deprecated Use getStripe() instead — kept for backwards compat */
export const stripe = new Proxy({} as Stripe, {
  get(_target, prop) {
    return (getStripe() as unknown as Record<string | symbol, unknown>)[prop];
  },
});

/**
 * Trial duration in milliseconds. It is the SAME constant `isTrialOver`
 * enforces (it lives in `lib/trial-gate.ts`), so the number the gate enforces
 * and the number acceptance stamps into `trialEndsAt` are one number, not two
 * that agree by luck.
 *
 * ⚠️ MOVED TO `lib/trial-duration.ts` ON 2026-08-31 AND RE-EXPORTED HERE, so
 * every module that already reads TRIAL_DURATION_MS off this one keeps working.
 *
 * ⚠️ THE SENTENCE ABOVE USED TO SPELL THAT IMPORT OUT, AND THAT ALONE WAS A
 * FAILING TEST. `components/inspiration/__tests__/no-import-cycles.test.ts`
 * scans source with a regex and does NOT strip comments, so an `import ... from
 * "@/lib/stripe"` written inside this file's own docblock read as this module
 * importing itself — a one-node cycle, reported against a money path. Describe
 * imports in prose here; never write one out.
 * It moved because this module constructs the Stripe SDK, and a client
 * component that renders "3 days left in your trial" must not drag that into
 * the browser bundle to learn the number 7.
 *
 * ⚠️ AND IT IS A DEADLINE AGAIN. Owner, 2026-08-31, overriding his own
 * 2026-08-15 ruling: *"When I said there was no clock, I didn't think about the
 * system enough back then. Override that and implement the seven-day trial
 * thing again"*. The 08-15 text that stood here — "THIS IS NO LONGER A
 * DEADLINE ... changing the number changes nothing a user can see" — is
 * superseded: changing it now changes when every trial ends.
 *
 * ⚠️ APP-SIDE ONLY (kept from `main` at the v2 merge, 2026-08-31). Nothing here
 * reaches Stripe — we never pass `trial_period_days` on a subscription. This
 * constant's job is to set `User.trialEndsAt` on explicit Decide acceptance
 * (`app/api/pricing/decision/trial/route.ts`), on a creator-trial grant
 * (`lib/plan/creator-trial-grant.ts`) and on trial restore
 * (`lib/connected-account/trial-restore.ts`), which is precisely the column
 * `isTrialOver` compares to `now`. So there is no Stripe-side trial window that
 * could disagree with the app-side clock.
 */
export { TRIAL_DURATION_MS } from "@/lib/trial-duration";

/**
 * Stripe price IDs come from env ONLY (no hardcoded IDs). Required in every
 * runtime that runs checkout / the webhook / Stripe reconcile:
 *   STRIPE_PRICE_MONTHLY, STRIPE_PRICE_YEARLY            (Pro)
 *   STRIPE_PRICE_MAX_MONTHLY, STRIPE_PRICE_MAX_YEARLY    (Max)
 *   STRIPE_LITE_PRICE_MONTHLY, STRIPE_LITE_PRICE_YEARLY  (Lite)
 * Empty-string fallback keeps types as string and avoids an import-time
 * crash; checkout/webhook surface a clear error if a price id is missing.
 *
 * ═══ THE 2026-10-21 PRICE RESTORE (owner: "Old plans exactly") ═══════════
 * At deploy the four sold vars hold the RESTORED pre-V2 prices:
 *   STRIPE_PRICE_MONTHLY      Pro  $69 / month
 *   STRIPE_PRICE_YEARLY       Pro  $588 / year
 *   STRIPE_PRICE_MAX_MONTHLY  Max  $99 / month
 *   STRIPE_PRICE_MAX_YEARLY   Max  $948 / year
 * and the RETIRED V2 Pro/Max ids ($149, $1,428, $349, $3,108) move into
 * `STRIPE_PRICE_LEGACY_PRO` / `STRIPE_PRICE_LEGACY_MAX`, so `planForPriceId`
 * keeps mapping a not-yet-swapped subscriber to the right tier until
 * lib/stripe/subscription-price-restore.ts moves them at their next renewal.
 *
 * LITE IS SOLD AGAIN, AT A NEW PRICE (owner, 2026-10-23: "there should be a
 * lite plan for $29"). Checkout, /api/pricing/decision/lite and the live plan
 * change all sell it through STRIPE_LITE_PRICE_MONTHLY / _YEARLY, which hold
 * the NEW $29 / month and $288 / year prices. The OLD $49 / $528 Lite prices
 * that the existing Lite subscribers keep paying (owner, "1. A") go in
 * STRIPE_PRICE_LEGACY_LITE_MONTHLY / _YEARLY, so their renewals still map to
 * LITE (see LEGACY_LITE_IDS below).
 *
 * ⚠️ The Pro env vars are UNPREFIXED (`STRIPE_PRICE_MONTHLY`) for historical
 * reasons — Pro was the only paid tier when they were introduced. Lite follows
 * Max's prefixed convention. Do NOT rename the Pro vars to match: they are set
 * in Vercel, Railway and Stripe webhooks today, and a rename silently empties
 * them, which `planForPriceId` would then read as "unmapped price id" for every
 * existing Pro subscriber.
 */
export const PLANS = {
  LITE: {
    name: "Lite",
    maxPosts: Infinity,
    maxCampaigns: Infinity,
    monthlyPriceId: process.env.STRIPE_LITE_PRICE_MONTHLY ?? "",
    yearlyPriceId: process.env.STRIPE_LITE_PRICE_YEARLY ?? "",
  },
  PRO: {
    name: "Pro",
    maxPosts: Infinity,
    maxCampaigns: Infinity,
    monthlyPriceId: process.env.STRIPE_PRICE_MONTHLY ?? "",
    yearlyPriceId: process.env.STRIPE_PRICE_YEARLY ?? "",
  },
  MAX: {
    name: "Max",
    maxPosts: Infinity,
    maxCampaigns: Infinity,
    monthlyPriceId: process.env.STRIPE_PRICE_MAX_MONTHLY ?? "",
    yearlyPriceId: process.env.STRIPE_PRICE_MAX_YEARLY ?? "",
  },
} as const;

/**
 * ⚠️ THIS UNION HAD SILENTLY DRIFTED. Until the V2 tier restructure it was a
 * hand-written copy missing `LITE`, which had already been added to
 * schema.prisma and to the three OTHER hand-written copies of this union.
 * `tsc --noEmit` stayed green for one reason only: this export has ZERO
 * importers, so nothing ever tried to assign Prisma's `Plan` to it. "Nobody
 * uses it" is not a drift guard, and it is exactly why the union is now
 * defined once, in lib/plan-tiers.ts, with a compile-time equivalence
 * assertion against Prisma in both directions. Do NOT re-inline the literals.
 *
 * NOTE: this is the union of PLAN TIERS, which is a different thing from the
 * tiers Stripe can SELL. `planForPriceId` returns {@link SellablePlan} | null —
 * LITE, PRO and MAX. FREE and ADMIN are in the union but are never sellable.
 */
export type Plan = import("@/lib/plan-tiers").PlanTier;

/**
 * The tiers Stripe can actually SELL — the possible non-null results of
 * {@link planForPriceId}. FREE is absent because it is a computed terminal
 * state, not a product (spec Q17); ADMIN because it is operator-granted.
 */
export type SellablePlan = "LITE" | "PRO" | "MAX";

/**
 * LEGACY price ids — when prices rotate (the 2026-07 raise, the 2026-07-31 V2
 * restructure, and the 2026-10-21 restore of the pre-V2 prices — see
 * MONTHLY_LIST_PRICE in lib/pricing-display.ts), existing subscribers keep
 * renewing on the OLD Stripe prices until they are moved. Move the retired ids
 * into these comma-separated env vars so webhooks/plan-sync keep mapping those
 * renewals to the right tier instead of alerting "unmapped price id".
 *
 * ⚠️ THIS IS THE MECHANISM THAT PROTECTS EXISTING SUBSCRIBERS ACROSS A PRICE
 * CHANGE. A creator still renewing on a retired Pro or Max price MUST keep
 * resolving to PRO / MAX. Two independent things make that true, and both are
 * tested in lib/__tests__/stripe-legacy-price-ids.test.ts:
 *   1. the retired ids listed in STRIPE_PRICE_LEGACY_PRO / _MAX still match
 *      here, and
 *   2. `planForPriceId` checks PRO and MAX **before** LITE, so introducing a
 *      LITE price cannot capture an id that belongs to another tier.
 * Adding a new tier is exactly when this silently breaks, so it is asserted
 * rather than assumed.
 */
function parseLegacyIds(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
/**
 * THE OLD LITE PRICES ($49 / month, $528 / year), which the Lite subscribers
 * from before 2026-10-23 keep paying. `STRIPE_PRICE_LEGACY_LITE` (CSV) is the
 * older name and still counts.
 *
 * ⚠️ UNSET IS SAFE FOR THE PLAN, NOT FOR THE BILLING FIELDS. If
 * STRIPE_LITE_PRICE_MONTHLY / _YEARLY are repointed to the new prices and these
 * stay empty, an old Lite id maps to `null`. The webhook (`activatePro`) and
 * `syncPlanFromStripe` then record STRIPE_UNMAPPED_PRICE_ID and return BEFORE
 * any write, so the plan, the legacy flag and the subscription id stay as they
 * are and nobody is demoted. But the same early return also skips
 * `planExpiresAt` (a cancellation scheduled in the portal is not recorded until
 * `customer.subscription.deleted`), `stripePriceAmountCents` and
 * `stripePriceInterval`, and the referral reward falls back to the generic
 * `referrerRewardCents`. The reconciler treats the id as no expected plan and
 * the price restore skips it. So these vars are REQUIRED in production:
 * docs/V2-DEPLOY-RUNBOOK.md §4 sets them, and the older CSV name, BEFORE the
 * sold Lite vars are repointed.
 */
const LEGACY_LITE_IDS = legacyLitePriceIds();
const LEGACY_PRO_IDS = parseLegacyIds(process.env.STRIPE_PRICE_LEGACY_PRO);
const LEGACY_MAX_IDS = parseLegacyIds(process.env.STRIPE_PRICE_LEGACY_MAX);

/*
 * TOMBSTONE (2026-08-26): `WARMUP_ADDON` (STRIPE_WARMUP_PRICE_ID /
 * STRIPE_WARMUP_YEARLY_PRICE_ID / STRIPE_WARMUP_PRICE_LEGACY) and
 * `isWarmupPriceId` stood here. They priced the VA-warmup PAID ADD-ON — a
 * separate Stripe subscription bought per-org, gating `WarmupEntitlement`,
 * sold from `/api/stripe/warmup-checkout` and routed by the webhook to
 * activate/deactivate handlers. The whole add-on went with the in-app warmup
 * product (0 active subscriptions, 0 rows, 0 revenue when it was deleted).
 * The webhook branch that called `isWarmupPriceId` was already gone — see the
 * `subscriptionPriceId` tombstone in app/api/stripe/webhook/route.ts — which
 * left these exports with NO production caller at all.
 *
 * ⚠️ Several webhook tests still pass `isWarmupPriceId: () => false` in their
 * `vi.mock("@/lib/stripe")` factories. That is inert (a factory may name keys
 * the real module lacks) and is left alone deliberately: those tests are about
 * plan-price routing, not warmup, and rewriting eight mock factories to prove
 * a deleted symbol stays deleted is the guard's job, not theirs.
 *
 * There is no warmup product left; credits are for editing only.
 */

/**
 * Explicit allowlist: is this Stripe price id a self-serve LITE, PRO or MAX
 * PLAN price — current OR retired (see LEGACY_*_IDS)? It resolves through
 * `planForPriceId`, so it returns:
 *   - true  for any live/legacy LITE, PRO or MAX price id;
 *   - false for the VA-warmup ADD-ON price ids, any unmapped id, and an
 *            empty/unset env id.
 */
export function isLegacyPlanPriceId(
  priceId: string | null | undefined,
): boolean {
  if (!priceId) return false;
  return planForPriceId(priceId) !== null;
}

export function planForPriceId(priceId: string): SellablePlan | null {
  // Empty env → empty id; never match a real Stripe price against "".
  if (!priceId) return null;
  // ⚠️ ORDER IS LOAD-BEARING: PRO and MAX are resolved BEFORE LITE.
  // Every id belongs to exactly one tier, so order cannot matter for correctly
  // configured env — but a MISCONFIGURATION (the same id pasted into
  // STRIPE_LITE_PRICE_MONTHLY and STRIPE_PRICE_MONTHLY, a copy-paste when the
  // V2 prices were created in the Stripe dashboard) resolves to the HIGHER
  // tier. That fails toward honouring what an existing subscriber already pays
  // for rather than silently demoting them to Lite. Do not reorder.
  if (
    priceId === PLANS.PRO.monthlyPriceId ||
    priceId === PLANS.PRO.yearlyPriceId ||
    LEGACY_PRO_IDS.includes(priceId)
  ) {
    return "PRO";
  }
  if (
    priceId === PLANS.MAX.monthlyPriceId ||
    priceId === PLANS.MAX.yearlyPriceId ||
    LEGACY_MAX_IDS.includes(priceId)
  ) {
    return "MAX";
  }
  if (
    priceId === PLANS.LITE.monthlyPriceId ||
    priceId === PLANS.LITE.yearlyPriceId ||
    LEGACY_LITE_IDS.includes(priceId)
  ) {
    return "LITE";
  }
  // The legacy Ultra price ids (STRIPE_ULTRA_PRICE_ID /
  // STRIPE_ULTRA_YEARLY_PRICE_ID) used to map here. Spec Q17 deleted the tier,
  // so an unrecognised price id now falls through to `null` — which every caller
  // already handles as "not one of our plans". Those env vars are unset in every
  // environment and their Stripe prices were never self-serve (Ultra was
  // apply-approved), so nothing that could reach this function loses a mapping.
  return null;
}
