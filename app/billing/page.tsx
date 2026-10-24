/**
 * `/billing` — where a customer finds out where they stand, and changes it.
 *
 * ═══ THIS PAGE DID NOT EXIST, AND FOUR LIVE THINGS POINTED AT IT ═══════════
 * Every one of these shipped a 404 to a paying customer:
 *   1. `app/api/stripe/checkout/route.ts` refused every downgrade with prose
 *      telling them to "manage your plan in billing";
 *   2. `components/posts/InspirationPickerPanel.tsx` shipped a live
 *      "Upgrade to Pro" link to `/billing`;
 *   3. `lib/plan/refusal-action.ts` maps `nextHref: "/billing"` to a
 *      "Manage billing" button;
 *   4. `lib/plan.ts`'s `redirectIfMissingAccess` REDIRECTS here whenever a
 *      creator opens a page above their plan — the highest-traffic of the four,
 *      and covered by tests (`lib/__tests__/plan-access-guards-edge-cases.test.ts`)
 *      that asserted the redirect target while nothing asserted the target
 *      existed.
 *
 * ═══ WHY A SERVER COMPONENT ════════════════════════════════════════════════
 * Every fact here is one row plus one credit read. A client page would have
 * needed a new API route, a loading state and a failure state to render
 * numbers that are already on the server — and `stripePriceInterval`, the
 * column that answers "monthly or yearly", has no public endpoint at all today
 * (it was read only by admin code). The one interactive part is a client
 * island (`./BillingActions`).
 *
 * ═══ WHAT IT REFUSES TO DO ═════════════════════════════════════════════════
 * It never changes a subscription itself and it never quotes a price it did not
 * read. `stripePriceAmountCents` / `stripePriceInterval` are what Stripe last
 * told us is BILLED — so a legacy subscriber on a retired price sees the amount
 * they actually pay, not today's list price. When those columns are null the
 * page says the amount is unavailable rather than inventing one.
 *
 * ═══ CREDITS AT A DOWNGRADE ═══════════════════════════════════════════════
 * Lite is outside the credit system (`lib/credits/plans.ts`). The identified
 * unused plan pile resets on a Lite downgrade. Other balances may remain;
 * their provenance cannot be inferred from the total alone.
 *
 * What was missing was that the customer was never TOLD. `GET
 * /api/credits/balance` returns `{ metered: false }` for a non-metered plan and
 * never reads the balance, so the moment they land on LITE their money becomes
 * invisible to them while remaining visible to an operator. This page reads the
 * account directly (`readAdminCreditView` — a pure read that creates nothing)
 * and shows the identified plan pile before downgrade plus any balance still
 * held after it.
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";

import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  EFFECTIVE_PLAN_SELECT,
  effectivePlan,
  isRealStripeSubscriptionId,
} from "@/lib/plan";
import { PLANS, type SellablePlan } from "@/lib/stripe";
import { readAdminCreditView } from "@/lib/credits/adjust";
import { isCreditExemptUser, isCreditMeteredPlan } from "@/lib/credits/plans";
import { BillingView } from "./BillingView";

// Reads the creator's plan and Stripe state from Postgres per request
// (`@/lib/prisma` directly); never prerendered.
// See __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Billing",
  description: "Your plan, what it costs, and how to change it.",
};

/** Every paid tier a subscriber can hold, lowest first. Lite stays here
 *  because existing Lite subscribers keep it until they switch. */
const TIER_ORDER: readonly SellablePlan[] = ["LITE", "PRO", "MAX"];

/**
 * The tiers this page OFFERS, highest last: Pro and Max (owner, 2026-10-21:
 * *"Old plans exactly"*). ⛔ Never Lite: it is off sale, so no button here
 * starts a Lite checkout, a Lite interval switch included.
 */
type OfferedTier = Exclude<SellablePlan, "LITE">;
const OFFERED_TIERS: readonly OfferedTier[] = ["PRO", "MAX"];

function isSellable(plan: string): plan is SellablePlan {
  return plan === "LITE" || plan === "PRO" || plan === "MAX";
}

/** `34900, "year"` → `"$349.00 a year"`. Never invents a missing amount. */
function formatBilled(
  amountCents: number | null,
  interval: string | null,
): string | null {
  if (amountCents === null || interval === null) return null;
  const amount = (amountCents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
  return `${amount} a ${interval === "year" ? "year" : "month"}`;
}

function formatDate(date: Date | null): string | null {
  if (!date) return null;
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export default async function BillingPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect("/login");

  // Deliberately the SESSION user, never an admin act-as target: this page's
  // buttons move real money, and every billing mutation behind them is already
  // refused during impersonation (`guardAdminImpersonation`). Resolving an
  // effective user here would render an admin a set of controls that all 403.
  const userId = (session.user as { id?: string }).id;
  if (!userId) redirect("/login");

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      ...EFFECTIVE_PLAN_SELECT,
      adminRole: true,
      stripePriceId: true,
      stripePriceAmountCents: true,
      stripePriceInterval: true,
      planExpiresAt: true,
      stripeCustomerId: true,
    },
  });
  if (!user) redirect("/login");

  const plan = effectivePlan(user);
  const hasSubscription = isRealStripeSubscriptionId(user.stripeSubscriptionId);
  const billed = formatBilled(
    user.stripePriceAmountCents,
    user.stripePriceInterval,
  );
  const expiry = formatDate(user.planExpiresAt);

  // The stranded-credit disclosure needs the real number even on a plan whose
  // balance endpoint refuses to report one. A pure read — it never creates a
  // CreditAccount, which matters because a LITE row must never acquire one.
  const creditView = await readAdminCreditView(userId);
  // ADMIN is never charged: the Credits row reads "Unlimited" and neither
  // credit disclosure below applies to them.
  const creditUnlimited = plan === "ADMIN" || isCreditExemptUser(user);
  const strandedCredits =
    !creditUnlimited && !isCreditMeteredPlan(plan) && creditView.balanceCredits > 0
      ? creditView.balanceCredits
      : 0;
  const spendableCredits =
    !creditUnlimited && isCreditMeteredPlan(plan) && creditView.hasAccount
      ? creditView.balanceCredits
      : null;
  const knownPlanCredits = creditView.planBalanceCredits ?? 0;

  const currentRank = isSellable(plan) ? TIER_ORDER.indexOf(plan) : -1;
  // Only tiers ABOVE the current one are offered in-app. A step down is the
  // portal's job (it has to show the new price and its date), so it is one
  // button rather than a row of cheaper-looking sells.
  const upgrades = OFFERED_TIERS.filter(
    (t) => TIER_ORDER.indexOf(t) > currentRank,
  ).map((tier) => ({ tier, label: `Move to ${PLANS[tier].name}` }));

  const yearlySwitch =
    hasSubscription &&
    (plan === "PRO" || plan === "MAX") &&
    user.stripePriceInterval === "month"
      ? { tier: plan, label: "Switch to yearly billing" }
      : null;
  // Fail closed: a missing interval on a live sub must not default to monthly
  // (that silently shortens a yearly commitment on "Move to Max"). Only an
  // explicit "month" stays monthly. Unknown / yearly / weekly → yearly.
  const upgradeInterval =
    hasSubscription && user.stripePriceInterval !== "month" ? "yearly" : "monthly";

  return (
    <BillingView
      planName={
        // FREE is the lapsed-trial state, never a plan name (owner, 2026-10-23).
        isSellable(plan) ? PLANS[plan].name : plan === "ADMIN" ? "Admin" : "Trial ended"
      }
      plan={plan}
      billed={billed}
      expiry={expiry}
      spendableCredits={spendableCredits}
      creditUnlimited={creditUnlimited}
      knownPlanCredits={knownPlanCredits}
      strandedCredits={strandedCredits}
      upgrades={upgrades}
      yearlySwitch={yearlySwitch}
      upgradeInterval={upgradeInterval}
      hasSubscription={hasSubscription}
    />
  );
}
