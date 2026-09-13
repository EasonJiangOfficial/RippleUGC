/**
 * Shared plan comparison contract — THE SINGLE SOURCE OF TRUTH for plan limits.
 *
 * `PLAN_LIMITS` here (lower-case keys, frontend-friendly) is canonical. The
 * backend enforcement module (lib/plan.ts) re-exports these same numbers under
 * upper-case plan keys via `PLAN_LIMITS_BY_PLAN`, so the marketed limits and the
 * enforced limits can NEVER drift again (a test in lib/__tests__ asserts the two
 * modules agree).
 *
 * The numbers below are the values MARKETED to users on:
 *   - the landing pricing cards (app/page.tsx)
 *   - the post-trial decision page (app/pricing/decide)
 *   - the competitor comparison table (components/CompetitorComparisonTable.tsx)
 *   - docs/maps/plan-gating.md
 * i.e. Lite 40 posts/day, Pro 60, Max 100, and UNLIMITED normal campaigns on
 * every sold tier (all owner numbers, 2026-08-08). We deliver exactly what we
 * promise — never silently over- or under-deliver vs. the pricing page.
 *
 * ⚠️ THE SOLD TIERS ARE LITE / PRO / MAX (owner, 2026-07-31). FREE keeps a row
 * in `PLAN_LIMITS` because it is a real INTERNAL state — spec Q17: a "computed
 * terminal state (lapsed trial / coaching / Stripe lapse), NOT a purchasable
 * tier" — and `canCreatePost`/`canCreateCampaign` must still resolve limits for
 * it. It is deliberately absent from `PLAN_FEATURES` and from every record in
 * lib/pricing-display.ts, which are the MARKETED surfaces. Do not re-add it
 * there; `SoldTier` exists to make that a compile error.
 */

// Aliased to the ONE canonical union (lib/plan-tiers.ts) — this used to be a
// fourth hand-written copy of the Prisma enum. `import type` only, so nothing
// from @prisma/client reaches the client bundles that import this module.
import {
  BOOSTED_BENEFIT_HEADLINE,
  BOOSTED_CAMPAIGN_CEILING,
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  INCLUDED_BOOSTED_CAMPAIGNS,
  isUnlimitedIncluded,
} from "@/lib/plan/boosted-campaigns";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import {
  PLANNER_RUNWAY_ROWS_MAX,
  PREMIUM_POST_CREDITS,
} from "@/lib/plan/max-benefits";
import type { PlanTier } from "@/lib/plan-tiers";

export type { PlanTier } from "@/lib/plan-tiers";
export type Plan = import("@/lib/plan-tiers").PlanTier;

/**
 * One row of the MARKETED comparison table.
 *
 * The `free` column was REMOVED on 2026-07-31 and replaced by `lite`. FREE is
 * no longer sold (see the module header), so a Free column advertised a tier
 * nobody can buy; LITE is the entry tier that took its slot on the pricing
 * surfaces. Every key here is a {@link import("./pricing-display").SoldTier}.
 */
export interface PlanFeature {
  feature: string;
  /** Back-compat alias for existing pricing surfaces. */
  name: string;
  lite: string | boolean;
  pro: string | boolean;
  max: string | boolean;
}

/**
 * ⚠️ `warmupsPerDay` WAS THE FOURTH FIELD HERE AND IS GONE (2026-08-08).
 *
 * TOMBSTONE. It was the daily cap on the IN-APP WARMUP product — the headless
 * browser bot that liked / followed / scrolled around each publish. Its only
 * reader was `canCreateWarmupSession` (lib/plan.ts), whose only caller was
 * `POST /api/accounts/[id]/auto-warmup`; the bot ENGINE went 2026-07-12 and the
 * route, the counter, the `warmup-session` queue, the `EngagementSession`
 * rows behind it and the `WARMUP_FEATURE_ENABLED` flag all went with the
 * product on 2026-08-08 (see the tombstones in lib/plan.ts,
 * lib/feature-flags.ts and lib/posts/warmup-gate.ts). The field then sat here
 * with ZERO consumers, kept only because a concurrent lane owned this file.
 *
 * "Warmup" now means the PARTNER'S PHONE FARM, which is billed per post on the
 * premium credit rail (`PREMIUM_POST`, lib/credits/rates.ts) and bundled per
 * BOOSTED CAMPAIGN (lib/plan/boosted-campaigns.ts). Neither is a per-day
 * counter, so do NOT re-add a `warmupsPerDay` to represent it — it would be a
 * limit nothing enforces, advertised beside three that are.
 */
export interface PlanLimit {
  campaigns: number;
  postsPerDay: number;
  refreshesPerDay: number;
}

export const PLAN_LIMITS = {
  free: {
    campaigns: 1,
    postsPerDay: 3,
    // Daily view-refresh is a PAID feature: both refresh entry points
    // (app/api/dashboard/route.ts and app/api/campaigns/[id]/refresh-views)
    // hardcode a cap of 0 for FREE so the button grays out and the POST 429s.
    // This marketed number MUST mirror that enforced 0 — the pricing table
    // renders "Daily view refreshes" as ✗ for free (see PLAN_FEATURES below).
    refreshesPerDay: 0,
  },
  /**
   * ═══ LITE'S CAPS ARE NOW AN OWNER DECISION (2026-08-08) ═══════════════════
   * Verbatim: *"for lite keep it at 40 posts a day on api posting for pro do 60
   * and for max do 100"*, and *"lite is only limited to api posting without
   * auto warmup or editing"*.
   *
   * `LITE_LIMITS_ARE_PROVISIONAL` (below) is therefore now **false**. What the
   * owner supplied is `postsPerDay` — read the per-field notes: one of the
   * three fields on this row is STILL not owner-set and says so.
   *
   * ⚠️ LITE'S `postsPerDay` IS THE ENTIRE METERING SURFACE FOR THE TIER, and
   * that is now a deliberate design rather than an accident. LITE holds ZERO
   * credits and is outside the credit system (lib/credits/plans.ts), and the
   * API posting rail costs no credits on ANY plan (lib/credits/rates.ts v2), so
   * this daily cap is the only bound that exists on what a LITE customer
   * consumes. 40/day at $49/mo is the owner's call, and it is cheap to serve:
   * the API rail is Post-for-Me, not the partner's phone farm.
   *
   * Per-field reasoning:
   *   campaigns Infinity — OWNER, 2026-08-08. A NORMAL campaign is API posting
   *                       only and costs Ripple $0, so there is nothing to
   *                       ration; the cost that DOES exist is a BOOSTED
   *                       campaign ($25/month), which is a separate axis
   *                       entirely — a $49/month add-on LITE cannot buy at all
   *                       (lib/plan/boosted-campaigns.ts). An INCREASE from 1.
   *   postsPerDay    40 — OWNER, 2026-08-08. An INCREASE from the 3 that stood
   *                       here as a fail-closed floor, so no existing user
   *                       loses capacity. Production's heaviest single day
   *                       across 90 days and 44 paying users was 39 posts.
   *   refreshesPerDay 1 — ⬅️ WAS 0, RAISED 2026-08-15. Still not a number the
   *                       owner typed; what he DID rule is the category —
   *                       *"give LITE everything except boosted"*, and
   *                       separately that credit-metered things stay PRO+. View
   *                       refresh is neither boosted nor credit-metered, so a
   *                       hard 0 was the one remaining place LITE was denied a
   *                       plain software feature. The old note here predicted
   *                       exactly this ("the most likely of the three to be
   *                       wrong: the codebase repeatedly calls refresh 'a paid
   *                       feature' and LITE is a paid tier"), and it was right.
   *
   *                       WHY 1 AND NOT 3. Refresh is the ONE unlocked feature
   *                       with a real per-use provider cost: it burns metered
   *                       RapidAPI budget (lib/scrape/*-budget.ts) and those
   *                       guards FAIL OPEN, so the entry tier gets the smallest
   *                       non-zero step rather than parity. 1 / 3 / 5 also keeps
   *                       the ladder intact — this row must not equal PRO's, or
   *                       a numeric row that was a genuine reason to upgrade
   *                       stops being one. Raising it later is cheap; it is a
   *                       single number with one enforcement point per entry.
   *
   *                       ⚠️ ENFORCED FROM THIS CONSTANT, NOT FROM SiteSettings.
   *                       PRO/MAX read `maxProRefreshes`/`maxMaxRefreshes` off
   *                       the settings row so an operator can tune them live.
   *                       There is no `maxLiteRefreshes` column and adding one
   *                       is a schema change this unit was not authorised to
   *                       make, so the three refresh entry points read
   *                       `PLAN_LIMITS.LITE.refreshesPerDay` directly. If LITE's
   *                       cap ever needs to be operator-tunable, that is the
   *                       migration to write — until then this constant IS the
   *                       enforced number, which is why it may not drift.
   *
   * (A fourth field, `warmupsPerDay: 0`, stood here and was CONFIRMED by the
   * same quote — LITE is "without auto warmup". It went with the field itself
   * on 2026-08-08; see the tombstone on {@link PlanLimit}. The owner's "without
   * auto warmup" is still true of LITE and is still ENFORCED, just not by a
   * counter: the partner's warmup rides on `PREMIUM_POST` credits and bundled
   * boosted campaigns, and LITE can reach neither — it is outside the credit
   * system (lib/credits/plans.ts) and off the premium rail
   * (lib/plan/publish-routing.ts).)
   */
  lite: {
    /**
     * ⛳⛳ 3 — OWNER, 2026-09-02, verbatim: *"limit the pro UGC deals to Just
     * Five total, boosted or normal. Also for the light plan, limited to
     * three"*. A DECREASE from `Infinity`, and the first cap this row has
     * carried since 2026-08-08.
     *
     * ⛔ IT COUNTS **TOTAL** UGC DEALS, BOOSTED **OR** NORMAL — one counter,
     * not two. The boosted numbers (`INCLUDED_BOOSTED_CAMPAIGNS`,
     * `BOOSTED_CAMPAIGN_CEILING`, lib/plan/boosted-campaigns.ts) are a SUBSET
     * of this figure, never an addition to it: a tier's boosted ceiling may
     * never exceed its `campaigns` cap, and
     * lib/__tests__/deal-cap-subsets-boosted.test.ts fails if it does. LITE's
     * boosted ceiling is 0, so all 3 of its deals are normal.
     *
     * ⚠️ THE PREVIOUS `Infinity` HAD A REAL ARGUMENT BEHIND IT and the owner
     * overruled it, so record both. The argument: a NORMAL deal is automatic
     * posting only, which costs Ripple $0, so there was nothing to ration.
     * The owner's call is a PACKAGING decision rather than a cost one — the
     * deal count is what a buyer compares across the three cards, and with
     * every tier unlimited that row said nothing.
     *
     * ⛔ NOBODY LOSES A DEAL OVER THIS. A creator already above the new cap is
     * NOT truncated: `lib/campaign-archive.ts` (which reads THIS number) routes
     * them to the /reconcile chooser, where they pick which deals to keep and
     * the rest are soft-ARCHIVED with all their posts, videos, accounts and
     * earnings intact — and auto-restored if they upgrade again.
     */
    campaigns: 3,
    postsPerDay: 40,
    refreshesPerDay: 1,
  },
  /**
   * `postsPerDay` 60 — OWNER, 2026-08-08: *"for pro do 60"* (his first message
   * said 70; he corrected it in the same conversation, and also confirmed
   * *"70/100 is per day"*, i.e. these are DAILY caps, not monthly). An INCREASE
   * from 10.
   *
   * ⚠️ THIS COUNTS API POSTS ONLY, AND IT IS NOT A CREDIT BUDGET. PRO's 90
   * monthly credits (lib/credits/plans.ts) buy PREMIUM posts, edits and extra
   * boosted campaigns; they place no bound at all on API posting. The two must not
   * be reconciled with each other — that arithmetic ("100 credits ≈ 3.3
   * posts/day, so LITE must stay near that") is what held the LITE row at 3,
   * and it was reasoning about the wrong rail.
   *
   * `campaigns` is `Infinity` — see the LITE row: normal campaigns cost Ripple
   * nothing, so every sold tier gets unlimited ones. `refreshesPerDay` is
   * UNCHANGED; the owner gave posts/day and campaigns.
   */
  pro: {
    /**
     * ⛳⛳ 5 — OWNER, 2026-09-02: *"limit the pro UGC deals to Just Five total,
     * boosted or normal"*. Read the LITE row's note above: same decision, same
     * single counter, same no-truncation guarantee.
     *
     * ⛔ 5 TOTAL, OF WHICH UP TO 3 MAY BE BOOSTED (1 of those included in the
     * price). The two boosted constants keep working exactly as they did —
     * they slice this 5, they do not extend it. So a PRO creator may hold 5
     * normal deals, or 2 normal + 3 boosted, but never 5 + 3.
     */
    campaigns: 5,
    postsPerDay: 60,
    refreshesPerDay: 3,
  },
  /**
   * `postsPerDay` 100 — OWNER, 2026-08-08: *"for max do 100"*, *"70/100 is per
   * day"*. An INCREASE from 40. Same note as PRO: this is the API rail, and
   * MAX's 190 monthly credits are a separate budget for the PREMIUM rail.
   */
  max: {
    campaigns: Infinity,
    postsPerDay: 100,
    refreshesPerDay: 5,
  },
} as const satisfies Record<"free" | "lite" | "pro" | "max", PlanLimit>;

/**
 * ✅ RESOLVED 2026-08-08 — `false`. `PLAN_LIMITS.lite.postsPerDay` is now the
 * owner's number, not a fail-closed floor: *"for lite keep it at 40 posts a day
 * on api posting"*.
 *
 * KEPT, NOT DELETED, and kept as `false` rather than removed, for two reasons:
 * the flag is what the marketing surfaces in lib/pricing-display.ts point at
 * when they explain where LITE's bullets come from, and flipping it back to
 * `true` is the correct move if a future tier is ever introduced on a floor
 * again. Nothing branches on it; it is documentation with a type.
 *
 * ⚠️ IT SAYS THE **METERING SURFACE** IS DECIDED — NOT EVERY FIELD ON THE ROW.
 * `postsPerDay` (40) and `campaigns` (unlimited) are both the owner's, and
 * together they are the whole bound on the tier: LITE is outside the credit
 * system, so nothing else limits it. `refreshesPerDay` (0) is STILL
 * agent-chosen and still flagged individually in the per-field notes above —
 * it is a provider-cost decision, not a metering one.
 */
export const LITE_LIMITS_ARE_PROVISIONAL = false;

/**
 * LITE REPLACED FREE in `PLAN_FEATURES` below (2026-07-31).
 *
 * `PLAN_FEATURES` is the MARKETED comparison table rendered on the landing
 * pricing cards, the post-trial decide page, and the in-app pricing page. It
 * shows exactly the tiers on sale, so the columns are now LITE / PRO / MAX.
 *
 * ═══ ⚠️ THE `lite:` COLUMN WAS REWRITTEN ON 2026-08-15 (OWNER) ═════════════
 * This header used to read: *"EVERY `lite:` VALUE BELOW IS `false` OR THE
 * FLOOR, AND THAT IS DELIBERATE"*, on the reasoning that LITE sits outside the
 * credit system (spec Q8) and outside `PRO_TIER_PLANS`. The owner has now drawn
 * the line somewhere else entirely:
 *
 *   *"make sure the lite plan has the inspiration library and basically all the
 *    features unlocked except the boosted campaigns and posting"*
 *   — asked whether that included the AI features that cost real money per use:
 *   *"Yes — give LITE everything except boosted."*
 *   — asked whether LITE may request an edit, given editing costs 4 credits and
 *     LITE can never hold credits: *"No — credit-metered things stay PRO+."*
 *
 * SO THE LINE IS: **software features on every sold tier; credit-metered
 * services and human fulfilment are not.** The old reasoning conflated the two
 * — "LITE has no credits" is a true statement about editing and premium
 * posting, and simply not an argument about the inspiration scraper, which
 * costs a provider call and no credits on any tier.
 *
 * The entitlement side moved WITH this table, in the same commit, and it moved
 * by ADDING A PREDICATE rather than by widening `PRO_TIER_PLANS`:
 * `SOFTWARE_FEATURE_PLANS` / `isSoftwareFeatureEligible` /
 * `requireSoftwareFeatureUser` (lib/plan-entitlement.ts, lib/plan.ts) admit
 * LITE; `PRO_TIER_PLANS` was left alone because the VA seats still key off it
 * and widening it would have handed LITE a human being's working hours.
 *
 * WHAT IS STILL `false` FOR LITE, AND WHY IT IS NOT NEGOTIABLE:
 *   · Boosted campaigns — the owner's explicit exclusion and the paid
 *     differentiator. A person warms the accounts up and posts by hand.
 *   · The credits row — LITE is OUTSIDE the credit system, not on a zero
 *     balance (lib/credits/plans.ts, and `lite-not-metered.test.ts` pins it).
 *     Editing (4 credits) and premium posting (0.5/platform) are unreachable in
 *     consequence, not by a separate gate.
 *   · Planner runway — additive MAX-only, never existed for any other tier.
 *
 * The rule that governs this table is UNCHANGED and now cuts both ways: a row
 * must never claim more than the gate allows, and never less. Before flipping a
 * `lite:` cell, check the route actually admits `SOFTWARE_FEATURE_PLANS` — a
 * source-scan guard (lib/__tests__/lite-matrix-matches-gates.test.ts) fails the
 * build when a row says `true` and its gate still says `requireProUser`.
 *
 * ⚠️ PRO vs MAX: spec Q17 says the two are "differentiated by credit volume
 * only, not by feature access". As of 2026-08 that is TRUE of the FEATURE rows
 * below — the owner directed it explicitly ("make sure the pro and max plans
 * have access to the same things now — insp section, auto editing, auto
 * posting, all the features"), on the finding that every current PRO and MAX
 * subscriber is on the SAME legacy $49/mo plan. The research agent, AI Video
 * Feedback and Discord/Slack auto-feedback gates were widened to PRO-or-above
 * in the same commit that flipped their `pro:` columns here.
 *
 * ONE ROW IS STILL NOT FLAT, AND IT IS DELIBERATE:
 *   · The NUMERIC rows (campaigns, posts/day, view refreshes) still differ.
 *     Those are QUOTA, not feature access, and they mirror `PLAN_LIMITS` which
 *     the enforcement side still applies. "Same features" ≠ "same quota" — the
 *     credit allotment (PRO 90 / MAX 190, lib/credits/plans.ts) is the same
 *     axis. As of 2026-08-08 BOTH are owner numbers: posts/day 60 vs 100, and
 *     the allotments re-derived from the partner's and the editor's real costs.
 *     A THIRD numeric axis joined them — bundled boosted campaigns, PRO 1 vs
 *     MAX 3 (lib/plan/boosted-campaigns.ts) — which is where campaign volume
 *     went when the free kind became unlimited.
 *
 * "Creator portfolio website" WAS the second one — a "$50 one-time" string for
 * Lite/Pro against "Included free" for Max, held open as spec Q17 item 3. The
 * owner closed it on 2026-08-08: "For the free portfolio just include that in
 * the plans. It shouldn't cost anything. Remove the $50 or payment thing." It
 * is now a flat boolean `true` on every tier, and the $50 charge behind it has
 * been removed from the tree entirely (lib/portfolio/entitlement.ts).
 *
 * A row here must never claim MORE than the gate allows, and must never claim
 * LESS either — a PRO customer reading `false` beside a feature their plan now
 * unlocks is a page that lies in the other direction.
 */

/**
 * Render the campaigns cell. `Infinity` is a real, deliberate value in
 * `PLAN_LIMITS` (normal campaigns cost Ripple nothing), and `${Infinity}` in a
 * template literal prints the word "Infinity" — so the formatting lives in one
 * function rather than being a bug waiting at three call sites.
 */
function campaignsCell(count: number): string {
  if (count === Infinity) return "Unlimited";
  // ⛳ BARE NUMBER (2026-09-02). This cell used to say "3 campaigns", which was
  // the wrong noun; the obvious repair — "3 UGC Deals" — is worse on the SECOND
  // surface that renders it. `/pricing` composes its card bullets as
  // `${row.name}: ${cell}` (app/pricing/page.tsx), so the row headed "UGC Deals"
  // read "UGC Deals: 3 UGC Deals". The wide comparison table supplies the noun
  // in its row header too, so neither surface needs it here.
  return String(count);
}

/**
 * "1 included, then 30 credits/mo each up to 3" — every half DERIVED, never re-typed.
 * The inclusion is the owner's bundling decision (and real money: $25/month of
 * partner cost per bundled campaign) and the price is the rate table.
 *
 * Returns `false` — the table's "not available" value — for a tier that includes
 * none, because on those tiers it is not "0 included" but genuinely unreachable:
 * LITE/FREE/ADMIN have no premium rail at all
 * (`boostedCampaignEntitlement` returns 0 for them however many add-ons they
 * hold), so a cell reading "0 included, then 30 credits/mo each" would advertise
 * a purchase that cannot be made.
 */
function boostedCampaignsCell(tier: PlanTier): string | boolean {
  const included = INCLUDED_BOOSTED_CAMPAIGNS[tier];
  if (included === 0) return false;
  // ⛔ An UNLIMITED INCLUSION must never reach a cell as the word "Infinity".
  // Only ADMIN is shaped this way now — MAX's inclusion became a plain 3 on
  // 2026-08-31 — but the branch stays because the record allows it.
  if (isUnlimitedIncluded(included)) return "Unlimited";
  const ceiling = BOOSTED_CAMPAIGN_CEILING[tier];
  // ⛳ BOTH NUMBERS, because there are two (owner, 2026-08-31: *"no for pro
  // it's 1 boosted campaign included, with a ceiling of 3"*). The inclusion is
  // free; the band above it is sold at the rate table's price.
  //
  // ⛔ THE CEILING IS THE HALF THAT CAN BE `Infinity` — MAX is 3 included with
  // NO cap (*"theres no cap of how many they can pay for"*). Interpolating it
  // would print "each up to Infinity" in the comparison table, so an unbounded
  // ceiling is said in WORDS. `isUnlimitedIncluded` is the shared predicate for
  // "not a finite allowance"; it reads either number.
  const band = isUnlimitedIncluded(ceiling)
    ? "each, no cap"
    : `each up to ${ceiling}`;
  return (
    `${included} included, then ${BOOSTED_CAMPAIGN_CREDITS_PER_MONTH} credits/mo ` +
    band
  );
}

/**
 * Render the monthly credit allotment cell.
 *
 * `false` for LITE is NOT "0 credits" — it is the one thing this codebase most
 * insists on (lib/credits/plans.ts): LITE is OUTSIDE the credit system
 * entirely, so `MONTHLY_CREDIT_ALLOTMENT` has deliberately no LITE key at all
 * and a cell reading "0 credits" would model it as an empty balance, which is
 * exactly the misreading that would block every LITE user with
 * INSUFFICIENT_CREDITS the day the credit gate goes live.
 *
 * DERIVED from the allotment record, so the owner's 90/190 can never be
 * re-typed here and drift from what the ledger actually grants.
 */
function creditsCell(tier: "LITE" | "PRO" | "MAX"): string | boolean {
  const allotment = MONTHLY_CREDIT_ALLOTMENT[tier as "PRO" | "MAX"];
  if (allotment === undefined) return false;
  return `${allotment} credits / month`;
}

/**
 * ═══ THE TWO RAILS, IN ONE SENTENCE, FOR EVERY PRICING SURFACE ═════════════
 *
 * The single most important thing a buyer must understand about V2 pricing, and
 * the thing every surface omitted until 2026-08-08: **there are two fulfilment
 * rails and only one of them costs credits.**
 *
 *   API RAIL      Post-for-Me. Scheduling and auto-posting to every platform.
 *                 On EVERY plan including LITE, bounded only by
 *                 `PLAN_LIMITS[plan].postsPerDay`, and priced at ZERO credits —
 *                 `POST` was REMOVED from the rate table in v2, not zeroed
 *                 (lib/credits/rates.ts), so there is no price to charge.
 *   PREMIUM RAIL  The partner's phone farm: the account is warmed up and the
 *                 post is placed by hand. OPT-IN, per post, PRO/MAX only
 *                 (lib/plan/publish-routing.ts), and the ONLY posting that
 *                 spends credits.
 *
 * Credits therefore buy exactly two things — the premium rail and editing — and
 * a customer who never opts in never spends one. A pricing page that presents
 * credits as "your posting budget" is describing a product we do not sell.
 *
 * ═══ ⛳ IT IS WRITTEN IN CUSTOMER LANGUAGE, NOT SUPPLIER LANGUAGE ═══════════
 * Through 2026-08-15 this sentence told a paying customer their credits were
 * "only for the phone-farm rail (warm up + post by hand)". "Phone farm" is how
 * we describe our own SUPPLY — the docblock above still uses it, correctly,
 * because a docblock is read by us. The STRING is read by a buyer on
 * app/page.tsx, /pricing, /pricing/decide and the campaign wizard, and what a
 * buyer needs to know is what they GET, not how we source it.
 *
 * The replacement is not a new phrasing: the benefit half is `BOOSTED_BENEFIT_
 * HEADLINE` itself (lib/plan/boosted-campaigns.ts), IMPORTED rather than
 * re-typed, so this surface and the campaign wizard make the customer the
 * identical promise and cannot drift apart later. Pinned by
 * lib/__tests__/pricing-two-rails-honesty.test.ts, which fails both on supplier
 * vocabulary reappearing AND on the benefit sentence being replaced by a
 * private wording of the same promise.
 */
/**
 * ⛳ 2026-09-01 — "API" IS GONE FROM THIS SENTENCE, AND ONE MORE FACT IS IN IT.
 * Owner: *"no one knows what an api is, make sure its clear that normal auto
 * posting is free, but posting and warming up from real phones is only on
 * boosted, also that normal posting only works on an account thats already
 * warmed up, it doesnt warm it up before posting, only the phones do that"*.
 *
 * Four facts, in the order a creator needs them: it is FREE; it needs an
 * account that is ALREADY warmed up; it does NOT warm one up; and the thing
 * that does is boosted. The last is `BOOSTED_BENEFIT_HEADLINE` imported
 * verbatim, never re-typed, so this surface and the wizard make the identical
 * promise (pinned by lib/__tests__/pricing-two-rails-honesty.test.ts).
 *
 * ⛔ "Auto-posting through the API" was the old opening. It named our
 * TRANSPORT to an audience of UGC creators, and it was the only place that
 * explained what the free rail is, so the word could not simply be deleted:
 * the sentence had to say what the rail DOES instead of how it is plumbed.
 */
/**
 * ⛳ SPEC Q8 — THE CREDIT SENTENCE IS SPLIT OFF, NOT REWRITTEN. A creator
 * outside the credit system (LITE) must never be shown credit copy, and the
 * UGC deal wizard's Step 1 renders this summary to everybody. So the three
 * facts that are true for every creator live here, and the credit sentence is
 * appended below. `PLAN_RAILS_SUMMARY` is byte-identical to what it always
 * was, so every surface that renders the whole thing is untouched.
 */
export const PLAN_RAILS_SUMMARY_NO_CREDITS =
  "Non-phone posting is free on every plan, and it needs an account that is " +
  "already warmed up, because it does not warm one up for you. " +
  BOOSTED_BENEFIT_HEADLINE;

export const PLAN_RAILS_SUMMARY = `${PLAN_RAILS_SUMMARY_NO_CREDITS} Credits are only for hands-on posting and for editing.`;

/** Hover copy on the `i` next to the rails sentence / non-phone posting row. */
export const PLAN_RAILS_TIP =
  "Non-phone posting goes out without a real phone. It only works if the account is already warmed up, and results are lower than phone posting and warmup. Phone posting and warmup is done on real phones by the Ripple team.";

export const NON_PHONE_POSTING_FEATURE = "Non-phone posting: no credits, ever";

export const PLAN_FEATURES: readonly PlanFeature[] = [
  {
    feature: "Schedule & auto-post to Instagram, TikTok, YouTube & Facebook",
    name: "Schedule & auto-post to Instagram, TikTok, YouTube & Facebook",
    lite: true,
    pro: true,
    max: true,
  },
  {
    // ⬅️ 2026-08-08: no longer a per-tier NUMBER. A normal campaign is API
    // posting only and costs Ripple $0, so all three tiers are `Infinity` in
    // PLAN_LIMITS and rendering `${Infinity} campaigns` would literally print
    // "Infinity campaigns". Still DERIVED from the table rather than a flat
    // string, so re-capping a tier shows up here automatically.
    // ⬅️ RENAMED "Campaigns" → "UGC Deals" on production (2026-08). Product-wide
    // rename; the surfaces (app/posts/create, app/admin) all say UGC Deals now.
    feature: "UGC Deals",
    name: "UGC Deals",
    lite: campaignsCell(PLAN_LIMITS.lite.campaigns),
    pro: campaignsCell(PLAN_LIMITS.pro.campaigns),
    max: campaignsCell(PLAN_LIMITS.max.campaigns),
  },
  {
    // The one campaign axis that DOES cost money — the partner's phone farm
    // warms the accounts up and posts by hand, at $25/month of real cost to
    // Ripple. PRO bundles ONE and allows up to THREE; MAX bundles THREE and
    // allows UNLIMITED, sold at the same price past the third (owner,
    // 2026-08-31: *"no for pro it's 1 boosted campaign included, with a
    // ceiling of 3"* and *"3 boosted ugc deals are included in the
    // subscription … theres no cap of how many they can pay for"*). LITE is
    // `false` — not unavailable, because LITE has no premium rail at all
    // (lib/plan/publish-routing.ts).
    //
    // The number is DERIVED from INCLUDED_BOOSTED_CAMPAIGNS, so this row
    // cannot drift from the margin arithmetic in lib/credits/plans.ts, which
    // subtracts the INCLUDED campaigns (never the ceiling) before the credits.
    // ⚠️ MAX carries 3 x $25 of BUNDLED partner cost; everything past the third
    // is sold, so the unbounded half is revenue rather than unbudgeted cost.
    // ⛳ "Boosted UGC Deals", not "Boosted campaigns" (2026-09-02). This row sits
    // DIRECTLY under the "UGC Deals" row and the two describe one counter — the
    // boosted allowance is a SUBSET of the total above it — so they may not call
    // the same object by two names. Owner, reading the Pro card: *"it says
    // 'unlimited UGC deals' and then it says 'three UGC deals'"*.
    feature: "Boosted UGC Deals (warmed up & posted for you)",
    name: "Boosted UGC Deals (warmed up & posted for you)",
    lite: false,
    pro: boostedCampaignsCell("PRO"),
    max: boostedCampaignsCell("MAX"),
  },
  {
    // ⬅️ ADDED 2026-09-04. Editing was only ever IMPLIED by the credits row
    // below ("Credits for premium posting & editing"), so a buyer had to infer
    // that Lite has no editing from Lite having no credits. Owner: *"Editing
    // is also not included in the Lite plan. Editing is only included in the
    // Pro and Max plans. If that's not reflected in the gating, the interface,
    // and the pricing cards and stuff, make sure it's changed."*
    //
    // The cell is the plan fact, not a credit fact: PRO/MAX may hand a video
    // to the editors (`isEditRequestEligiblePlan`, lib/editor/requests.ts) and
    // LITE may not — `POST /api/editing/requests` answers it 403. It is NOT a
    // boosted-deal perk either (owner, 2026-08-27: *"the auto editing isnt
    // restricted to boosted campaigns … its restricted to plan tier"*).
    feature: "Video editing done for you (auto-editing and editor requests)",
    name: "Video editing done for you (auto-editing and editor requests)",
    lite: false,
    pro: true,
    max: true,
  },
  {
    // ⬅️ RENAMED 2026-08-08. It read "Posts per day", which is the one thing it
    // is NOT: it counts the API rail only. A buyer comparing this row against
    // the credits row below has to be told which rail each one governs, or the
    // obvious (wrong) reading is "credits are my posting budget" — and on that
    // reading MAX's 190 credits look like the whole difference between the
    // tiers, which is precisely the arithmetic that made MAX look unbuyable.
    //
    // ⚠️ THIS ROW IS MAX'S LARGEST NON-PURCHASABLE ADVANTAGE, AND IT IS THE ONE
    // NOBODY WAS TOLD ABOUT. There is no credit price for an API post (the
    // `POST` action was REMOVED in rate-table v2, not zeroed), so PRO's 60/day
    // cannot be raised by any top-up at any price. MAX's +40/day is +1,200
    // posts a month that money cannot buy on PRO. See
    // `MAX_ONLY_BENEFITS["api-post-headroom"]` (lib/plan/max-benefits.ts).
    feature: NON_PHONE_POSTING_FEATURE,
    name: NON_PHONE_POSTING_FEATURE,
    lite: `${PLAN_LIMITS.lite.postsPerDay} / day`,
    pro: `${PLAN_LIMITS.pro.postsPerDay} / day`,
    max: `${PLAN_LIMITS.max.postsPerDay} / day`,
  },
  {
    // The OTHER rail, and the row that was missing entirely. PRO 90 / MAX 190
    // (owner, 2026-08-08) is the single biggest per-month difference between
    // the two paid tiers and no pricing surface stated it — the comparison
    // table, the landing cards and the decide page all omitted credits
    // completely, which left MAX's price rise looking unexplained.
    //
    // LITE is `false` rather than "0": it is outside the credit system, not on
    // an empty balance. See `creditsCell`.
    //
    // ⬅️ UPDATED 2026-08-12: `PREMIUM_POST_CREDITS` is now a PER-PLATFORM unit
    // price (0.5, was a flat 2), so "${PREMIUM_POST_CREDITS} per premium post"
    // would understate a multi-platform post's real cost. The line names the
    // unit explicitly instead of implying a whole-post total.
    feature: `Credits for premium posting & editing (${PREMIUM_POST_CREDITS} per platform posted)`,
    name: `Credits for premium posting & editing (${PREMIUM_POST_CREDITS} per platform posted)`,
    lite: creditsCell("LITE"),
    pro: creditsCell("PRO"),
    max: creditsCell("MAX"),
  },
  {
    // ⬅️ LITE 0 → 1 / day (2026-08-15). Refresh is a paid feature and LITE is a
    // paid tier; the ✗ was the last place a plain software feature was denied
    // to it. It is DELIBERATELY not PRO's number — refresh is the one unlocked
    // feature with a real per-use provider cost, so the ladder stays 1/3/5. See
    // the per-field note on PLAN_LIMITS.lite for why, and for the fact that
    // LITE's cap is enforced from this constant rather than from SiteSettings.
    feature: "Daily view refreshes",
    name: "Daily view refreshes",
    lite: `${PLAN_LIMITS.lite.refreshesPerDay} / day`,
    pro: `${PLAN_LIMITS.pro.refreshesPerDay} / day`,
    max: `${PLAN_LIMITS.max.refreshesPerDay} / day`,
  },
  {
    // ⬅️ LITE unlocked 2026-08-15. Gates moved in the same commit:
    // /api/videos/from-drive-batch, /from-drive-folder, /api/drive/folders,
    // /api/oauth/google-drive(+callback) and POST|PATCH
    // /api/campaigns/[id]/drive-watch all now call `requireSoftwareFeatureUser`,
    // and the worker's per-tick owner re-check (lib/drive/plan-gate.ts) moved to
    // `isSoftwareFeaturePlan` so a LITE folder is not paused the tick after it
    // is created.
    feature: "Google Drive batch auto-import",
    name: "Google Drive batch auto-import",
    lite: true,
    pro: true,
    max: true,
  },
  {
    // ⬅️ LITE LOCKED AGAIN 2026-09-03, AND IT IS THE ROW THE OWNER NAMED.
    // Verbatim: *"limit the inspiration page to pro and max plan no lite,
    // adjust the pricing cards throughout the interface to reflect this"* and
    // *"also adjust the gating"*. This cell IS "the pricing cards": /pricing
    // and /pricing/decide both derive their per-tier lists from this table
    // through `tierDeltaFeatures`, so flipping it here moves the ✓/✗ on the
    // comparison table AND promotes the row into PRO's "Everything in Lite,
    // plus:" delta in one edit. The landing cards read
    // `PLAN_LANDING_INCLUDED` (lib/pricing-display.ts), which moved with it.
    //
    // WHAT THIS SUPERSEDES, recorded rather than deleted: LITE was unlocked on
    // 2026-08-15 and the owner named this one FIRST — *"make sure the lite plan
    // has the inspiration library"* — under the broader *"give LITE everything
    // except boosted"* ruling. That reasoning is void for THIS row only;
    // Drive batch import, AI Video Feedback, Discord/Slack auto-feedback and
    // daily view refreshes were unlocked in the same pass and all stay on LITE.
    //
    // The gate today is `requireInspirationUser()` (lib/plan.ts) →
    // `INSPIRATION_PLANS = ["PRO","MAX","ADMIN"]` / `isInspirationEligible`
    // (lib/plan-entitlement.ts), on every `/api/inspiration/*` route plus
    // `POST /api/transcribe`. An active trial resolves to MAX and is admitted.
    // The client twin is the `inspirationAvailable` boolean on
    // GET /api/user/plan and GET /api/user/profile.
    //
    // ⚠️ CAMPAIGN inspiration is a DIFFERENT feature and did NOT move. The
    // `/api/campaigns/[id]/inspiration/*` routes are a UGC Deal's own reference
    // videos, not the shared library, and they keep
    // `requireSoftwareFeatureUser`. Do not "finish the job" by moving them:
    // that would take reference videos off a tier that pays for UGC Deals.
    feature: "Video inspiration scraper",
    name: "Video inspiration scraper",
    lite: false,
    pro: true,
    max: true,
  },
  {
    // ⬅️ NARROWED TO MAX 2026-08-31. Owner, verbatim: *"allow the new pro plan
    // to have the inspiration page but don't allow them to have the ripple
    // agent"*. LITE moves with PRO because the cheaper tier cannot keep a
    // feature the tier above it is denied.
    //
    // WHAT THIS SUPERSEDES, recorded rather than deleted: PRO gained the agent
    // in 2026-08 ("Pro and Max get the same features") and LITE on 2026-08-15
    // ("give LITE everything except boosted"), both through
    // `requireSoftwareFeatureUser` on app/api/inspiration/ask(/[id])/route.ts.
    // That reasoning is now void for THIS row only.
    //
    // The gate today is `requireResearchAgentUser()` (lib/plan.ts) →
    // `RESEARCH_AGENT_PLANS = ["MAX","ADMIN"]` / `isResearchAgentEligible`
    // (lib/plan-entitlement.ts), on all three Ask routes. An active trial
    // resolves to MAX and is admitted. The client twin reads the new
    // `researchAgentAvailable` boolean from GET /api/user/plan and
    // GET /api/user/profile — NOT `softwareFeaturesAvailable`.
    //
    // ⚠️ NOTHING ELSE MOVED. LITE and PRO keep the WHOLE inspiration library
    // (page, scraper, search, trending, niches), Drive batch import, AI Video
    // Feedback and view refreshes, plus the corner help bot
    // (components/help/HelpWidget.tsx) and /support, which every plan has.
    feature: "Research agent",
    name: "Research agent",
    lite: false,
    pro: false,
    max: true,
  },
  {
    // PRO gained this on 2026-08, LITE on 2026-08-15. Gate: lib/sapient/access.ts
    // → `isSoftwareFeatureEligible`. Asked directly whether "all the features"
    // covered the AI ones that cost real money per use, the owner said yes; the
    // COGS bound is the per-USER monthly scan cap in that module, which did not
    // move, so widening admission raises nobody's ceiling.
    // (The creator-facing PAGE is separately disabled right now —
    // app/video-feedback/page.tsx redirects — but the API gate is live and the
    // marketed claim must match the gate, not the temporary UI closure.)
    feature: "AI Video Feedback (brain-response scoring)",
    name: "AI Video Feedback (brain-response scoring)",
    lite: true,
    pro: true,
    max: true,
  },
  {
    // PRO gained this on 2026-08, LITE on 2026-08-15. TWO gates move together
    // and both now admit LITE: the setup route
    // (app/api/brand/messaging/[platform]/feedback-channel) and the sessionless
    // send path (lib/messaging/feedback.ts). Moving only one produces a channel
    // a brand can switch on and never receive a message from.
    //
    // ⚠️ NOT ON THE OWNER'S EXPLICIT LIST, AND UNLOCKED ANYWAY — flagged here
    // rather than done quietly. It is pure software (a webhook post), costs no
    // credits on any tier and involves no human, so "everything except boosted"
    // covers it. If the owner meant to keep it PRO+, this row and those two
    // gates are the revert.
    feature: "Auto-feedback via Discord & Slack",
    name: "Auto-feedback via Discord & Slack",
    lite: true,
    pro: true,
    max: true,
  },
  {
    // Included free on EVERY plan since 2026-08-08 — the one-time charge is
    // gone, not merely waived. See lib/portfolio/entitlement.ts (spec Q17 §3,
    // resolved). A price string here would re-advertise a charge that no code
    // path can take.
    feature: "Creator portfolio website",
    name: "Creator portfolio website",
    lite: true,
    pro: true,
    max: true,
  },
  {
    // ⬅️ THE FIRST MAX-ONLY ROW SINCE THE 2026-08 PARITY PASS, AND IT IS
    // ADDITIVE. `lite`/`pro` are `false` because the allowance did not exist
    // for ANY tier before this row did — LITE and PRO keep the exact same 30
    // open slots per campaign they have always had
    // (`PLANNER_RUNWAY_ROWS_BASE`), and a guard
    // (lib/plan/__tests__/max-benefits.test.ts) pins that 30 so it can never be
    // lowered to flatter this row.
    //
    // Why it is worth a row at all: `ensureDailyRows` pre-creates empty,
    // fillable planner slots per campaign and stops at the runway. 30 was sized
    // as "ten days at 3/day" — for a MAX creator entitled to 100 API posts a
    // day it is about two hours of one campaign. Marginal cost to Ripple: zero
    // (empty Postgres rows with no video, no targets and no publish job).
    feature: "Planner runway: open slots held per campaign",
    name: "Planner runway: open slots held per campaign",
    lite: false,
    pro: false,
    max: `${PLANNER_RUNWAY_ROWS_MAX} slots`,
  },
] as const;
