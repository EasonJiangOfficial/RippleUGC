/**
 * The RENDER half of `/billing`. `page.tsx` is the IO half: it resolves the
 * session, the user row and the credit account, and hands the answers here.
 *
 * Split for one concrete reason. The authenticated app is unreachable locally —
 * `.env.local` points at the PRODUCTION database, so the e2e login that would
 * open `/billing` is forbidden (`e2e/visual/README.md`). A server component
 * that queries Prisma in its own body cannot be screenshotted at all. With the
 * data as PROPS, the visual harness renders the real component against stub
 * fixtures, which is the difference between a page that was seen and a page
 * that was merely deployed.
 *
 * No hooks, no "use client" — it renders from `page.tsx` (server) and from the
 * harness (client) unchanged. The only interactive part is `BillingActions`,
 * which carries its own client boundary.
 */
import Link from "next/link";
import { CreditCard } from "lucide-react";

import { INCLUDED_FOR_ADMINS } from "@/components/credits/admin-copy";

import { PageHeader } from "@/components/ui/PageHeader";
import type { PlanTier } from "@/lib/plan-tiers";
import { planUpgradeOffer } from "@/lib/plan/upgrade-offer";
import { BillingActions, type BillingActionsProps } from "./BillingActions";

export interface BillingViewProps {
  /**
   * Display name of the effective plan — "Pro", "Max", "Lite", "Admin", or
   * "Trial ended" for FREE. Never "Free": FREE is the lapsed-trial state, not a
   * plan (owner, 2026-10-23: "there is no free tier").
   */
  readonly planName: string;
  /**
   * The effective plan itself, which decides WHICH TIER IS SOLD below the
   * buttons. `planName` is a label and cannot be branched on safely.
   *
   * Owner, 2026-09-06: *"make sure theres things telling people to upgrade from
   * lite to pro or pro to max depending on what new plan theyre on"*. The
   * buttons alone already listed the tiers above this one, but they said
   * nothing about WHY, and a MAX creator got a bare page with no answer to
   * "what now" — see `lib/plan/upgrade-offer.ts`, which is the ONE place that
   * decision lives.
   */
  readonly plan: PlanTier;
  /** "$99.00 a month", or null when Stripe never told us an amount. */
  readonly billed: string | null;
  /** Formatted cancellation date, or null when the plan is not ending. */
  readonly expiry: string | null;
  /** Spendable balance on a credit-metered plan; null when not metered. */
  readonly spendableCredits: number | null;
  /** ADMIN — never charged. Shows "Unlimited" in place of a figure. */
  readonly creditUnlimited?: boolean;
  readonly knownPlanCredits?: number;
  /** Balance stranded on a plan that cannot spend it. 0 when there is none. */
  readonly strandedCredits: number;
  readonly upgrades: BillingActionsProps["upgrades"];
  readonly yearlySwitch: BillingActionsProps["yearlySwitch"];
  readonly upgradeInterval?: BillingActionsProps["upgradeInterval"];
  readonly hasSubscription: boolean;
}

/** One label/value row. A `dl` because this is genuinely a definition list. */
function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-micro font-mono uppercase text-themed-dim">{label}</dt>
      <dd className="mt-1 text-body-sm text-themed">{value}</dd>
    </div>
  );
}

export function BillingView({
  planName,
  plan,
  billed,
  expiry,
  spendableCredits,
  creditUnlimited = false,
  strandedCredits,
  upgrades,
  yearlySwitch,
  upgradeInterval = "monthly",
  hasSubscription,
}: BillingViewProps) {
  // `null` on MAX and ADMIN — there is nothing above them, so nothing renders.
  const offer = planUpgradeOffer(plan);
  // ⛔ EVERY UPGRADE BUTTON IS DESCRIBED (review UI-4, 2026-10-22). A Lite
  // subscriber gets "Move to Pro" AND "Move to Max", but the offer sells Pro
  // only. The Max button gets what Max adds OVER Pro, so nothing in the Pro
  // list is said twice (owner 2026-10-20: "dont have ui repeating same info
  // multiple times"). The delta is the same derived Pro-to-Max sell a Pro
  // subscriber sees.
  const above = offer ? planUpgradeOffer(offer.tier) : null;
  const nextOffer = above && upgrades.some((u) => u.tier === above.tier) ? above : null;
  return (
    <div className="mx-auto max-w-2xl px-4 py-10">
      <PageHeader
        title="Billing"
        icon={CreditCard}
        description="Your plan, what it costs, and how to change it."
      />

      <section
        data-testid="billing-current-plan"
        className="mt-8 border border-themed p-5"
      >
        <dl className="grid gap-5 sm:grid-cols-2">
          <Fact
            label="Current plan"
            value={
              <span data-testid="billing-plan-name" className="font-medium">
                {planName}
              </span>
            }
          />
          <Fact
            label="Billing"
            value={
              billed ?? (
                <span className="text-themed-muted">
                  {hasSubscription ? "Amount unavailable" : "Nothing to pay"}
                </span>
              )
            }
          />
          {expiry && (
            <Fact
              label="Access ends"
              value={
                <span data-testid="billing-expiry">
                  {expiry}. It will not renew
                </span>
              }
            />
          )}
          {creditUnlimited && (
            <Fact
              label="Credits"
              value={
                <span data-testid="billing-credits-unlimited">
                  Unlimited. {INCLUDED_FOR_ADMINS}.{" "}
                  <Link
                    href="/credits"
                    className="text-[var(--link)] hover:text-[var(--color-primary-hover)]"
                  >
                    Get more
                  </Link>
                </span>
              }
            />
          )}
          {spendableCredits !== null && (
            <Fact
              label="Credits"
              value={
                <>
                  <span className="font-mono tabular-nums">
                    {spendableCredits}
                  </span>{" "}
                  <Link
                    href="/credits"
                    className="text-[var(--link)] hover:text-[var(--color-primary-hover)]"
                  >
                    Get more
                  </Link>
                </>
              }
            />
          )}
        </dl>
      </section>

      {/* ⬅️ The "Before you move to Lite" credit warning is gone with Lite
          (off sale 2026-10-21): no plan this page offers loses credits. */}

      {strandedCredits > 0 && (
        <p
          data-testid="billing-stranded-credits"
          className="mt-4 border border-[var(--color-warning)] px-4 py-3 text-body-sm text-themed"
        >
          Your account still holds{" "}
          <span className="font-mono tabular-nums">{strandedCredits}</span>{" "}
          credits. Your current plan does not use credits, so they cannot be
          spent here. This balance may include bought credits, trial credits, or
          older credits whose source needs review.{" "}
          <Link
            href="/support"
            className="text-[var(--link)] hover:text-[var(--color-primary-hover)]"
          >
            Contact support
          </Link>{" "}
          if you would rather settle them.
        </p>
      )}

      {/* ── What the next tier up actually gets you ──────────────────────────
          ABOVE the buttons for the same reason the downgrade warning is: a
          reason read after the click is not a reason. `offer` is null on MAX
          and ADMIN, so they see this section not at all — never an "upgrade"
          affordance pointing at the tier they are already on. */}
      {offer && (
        <section
          data-testid="billing-upgrade-offer"
          className="mt-6 border border-themed p-5"
        >
          <h2 className="text-body-sm font-medium text-themed">
            What you get on {offer.tierLabel}
          </h2>
          <ul className="mt-3 space-y-1.5 text-body-sm text-themed-muted">
            {offer.reasons.map((reason) => (
              <li key={reason} className="flex gap-2">
                <span aria-hidden className="text-themed-dim">
                  &middot;
                </span>
                <span>{reason}</span>
              </li>
            ))}
          </ul>
          {/* Lite keeps its own limits, and one is higher than Pro's, so the
              cut is said here, above the buttons, not discovered after. */}
          {offer.losses.length > 0 && (
            <div
              data-testid="billing-upgrade-losses"
              className="mt-4 border-t border-themed pt-4"
            >
              <h3 className="text-body-sm font-medium text-themed">
                What goes down on {offer.tierLabel}
              </h3>
              <ul className="mt-2 space-y-1.5 text-body-sm text-themed">
                {offer.losses.map((line) => (
                  <li key={line} className="flex gap-2">
                    <span aria-hidden className="text-[var(--color-warning)]">
                      &middot;
                    </span>
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {offer && nextOffer && (
            <div
              data-testid="billing-upgrade-next"
              className="mt-4 border-t border-themed pt-4"
            >
              <h3 className="text-body-sm font-medium text-themed">
                What {nextOffer.tierLabel} adds over {offer.tierLabel}
              </h3>
              <ul className="mt-2 space-y-1.5 text-body-sm text-themed-muted">
                {nextOffer.reasons.map((reason) => (
                  <li key={reason} className="flex gap-2">
                    <span aria-hidden className="text-themed-dim">
                      &middot;
                    </span>
                    <span>{reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      <div className="mt-6">
        <BillingActions
          upgrades={upgrades}
          yearlySwitch={yearlySwitch}
          upgradeInterval={upgradeInterval}
          hasSubscription={hasSubscription}
        />
      </div>

      {!hasSubscription && (
        <p className="mt-4 text-body-sm text-themed-muted">
          You have no active subscription.{" "}
          <Link
            href="/pricing"
            className="text-[var(--link)] hover:text-[var(--color-primary-hover)]"
          >
            See the plans
          </Link>
          .
        </p>
      )}

      <p className="mt-6 text-control text-themed-dim">
        Downgrades and cancellations open Stripe, so you see the new price and
        the date it starts before anything changes.
      </p>
    </div>
  );
}
