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

import { PageHeader } from "@/components/ui/PageHeader";
import { BillingActions, type BillingActionsProps } from "./BillingActions";

export interface BillingViewProps {
  /** Display name of the effective plan — "Pro", "Max", "Lite", "Free". */
  readonly planName: string;
  /** "$99.00 a month", or null when Stripe never told us an amount. */
  readonly billed: string | null;
  /** Formatted cancellation date, or null when the plan is not ending. */
  readonly expiry: string | null;
  /** Spendable balance on a credit-metered plan; null when not metered. */
  readonly spendableCredits: number | null;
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
  billed,
  expiry,
  spendableCredits,
  strandedCredits,
  upgrades,
  yearlySwitch,
  upgradeInterval = "monthly",
  hasSubscription,
}: BillingViewProps) {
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
                  {expiry} — it will not renew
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

      {/* ── The disclosure, ABOVE the button that causes it ─────────────────
          Placement is the whole point: a warning underneath the control it
          warns about is read after the click, which is not a warning. */}
      {spendableCredits !== null && spendableCredits > 0 && (
        <p
          data-testid="billing-downgrade-credit-warning"
          className="mt-4 border border-themed bg-black/[0.03] px-4 py-3 text-body-sm text-themed-muted dark:bg-white/[0.04]"
        >
          <span className="font-medium text-themed">Before you move to Lite:</span>{" "}
          Lite does not use credits, so the{" "}
          <span className="font-mono tabular-nums">{spendableCredits}</span>{" "}
          credits on your account would stay yours but could not be spent, and
          nothing refunds them automatically. Your credits never expire on Pro or
          Max, so spending them first costs you nothing.
        </p>
      )}

      {strandedCredits > 0 && (
        <p
          data-testid="billing-stranded-credits"
          className="mt-4 border border-[var(--color-warning)] px-4 py-3 text-body-sm text-themed"
        >
          You still hold{" "}
          <span className="font-mono tabular-nums">{strandedCredits}</span>{" "}
          credits from a previous plan. Your current plan does not use credits,
          so they cannot be spent here — they are not lost, and they become
          spendable again the moment you move back to Pro or Max.{" "}
          <Link
            href="/support"
            className="text-[var(--link)] hover:text-[var(--color-primary-hover)]"
          >
            Contact support
          </Link>{" "}
          if you would rather settle them.
        </p>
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
