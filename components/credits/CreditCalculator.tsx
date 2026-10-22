"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Input } from "@/components/shadcn/input";
import { Label } from "@/components/shadcn/label";
import { calculateCreditUsage, planEditingEconomics } from "@/lib/credits/calculator";
import { priceCredits } from "@/lib/credits/rates";
import type { CreditCalculatorEconomicsPayload } from "@/lib/admin/credit-plan-economics-contract";

const number = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 1 });
const dollars = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD" });
const cents = (value: number) => dollars(value / 100);
const tierName = { LITE: "Lite", PRO: "Pro", MAX: "Max" } as const;

/**
 * Admin credit calculator. EDITING ONLY since 2026-10-21 (owner: *"disable the
 * credits system except for editing"*): credits pay for edits from Ripple
 * editors and nothing else, so the page sizes edits and shows what each
 * plan's credits cost Ripple when every one is spent on edits.
 */
export function CreditCalculator({
  embedded = false,
  initialEconomics = null,
}: {
  embedded?: boolean;
  initialEconomics?: CreditCalculatorEconomicsPayload | null;
}) {
  const [editedVideos, setEditedVideos] = useState("0");
  const [economics, setEconomics] = useState<CreditCalculatorEconomicsPayload | null>(initialEconomics);
  const [economicsError, setEconomicsError] = useState(false);
  useEffect(() => {
    if (economics) return;
    let cancelled = false;
    void fetch("/api/admin/credit-calculator", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Unable to load plan economics");
        return response.json() as Promise<CreditCalculatorEconomicsPayload>;
      })
      .then((payload) => {
        if (!cancelled) setEconomics(payload);
      })
      .catch(() => {
        if (!cancelled) setEconomicsError(true);
      });
    return () => { cancelled = true; };
  }, [economics]);

  const result = calculateCreditUsage({ editedVideos });
  const editCredits = priceCredits("EDIT");
  // List price and included credits do not depend on destinations, so any key
  // of the payload carries them; "1" is the one that always exists.
  const plans = economics?.planEconomicsByDestination["1"] ?? null;
  const error = result.ok ? undefined : result.errors.editedVideos;

  return <div className={embedded ? "space-y-5" : "mx-auto max-w-4xl space-y-5 px-4 py-6"}>
    <header className="space-y-2">
      {!embedded && <Link href="/admin" className="inline-flex min-h-11 items-center gap-1.5 text-control text-themed-muted hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back to Admin
      </Link>}
      <h1 className="text-heading-2 text-themed">Credit calculator</h1>
      <p className="text-body-sm text-themed-muted">Credits pay for edits from Ripple editors. One edit costs {number(editCredits)} credits. Posting is free.</p>
    </header>

    <Card className="space-y-4 p-4" aria-labelledby="plan-economics-heading">
      <div className="space-y-1">
        <h2 id="plan-economics-heading" className="text-heading-3 text-themed">Plan economics</h2>
        <p className="text-body-sm text-themed-muted">
          {economics ? <>Each plan&apos;s monthly credits spent entirely on edits, at {cents(economics.directCosts.editCents)} editor pay per edit.</> : economicsError ? "Plan economics could not be loaded. Try again." : "Loading protected plan economics…"}
        </p>
      </div>
      {plans && economics && (
        <div className="grid gap-3 sm:grid-cols-2" data-testid="plan-economics">
          {plans.filter((plan) => plan.includedMonthlyCredits !== null).map((plan) => {
            const row = planEditingEconomics({ monthlyListPrice: plan.monthlyListPrice, includedCredits: plan.includedMonthlyCredits ?? 0, editCents: economics.directCosts.editCents });
            return <section key={plan.tier} className="space-y-3 rounded-lg border border-themed p-4" aria-label={`${tierName[plan.tier]} plan economics`}>
              <div>
                <h3 className="text-sm font-medium text-themed">{tierName[plan.tier]}</h3>
                <p className="text-2xl font-medium tabular-nums text-themed">{dollars(plan.monthlyListPrice)}<span className="text-xs font-normal text-themed-muted"> / month list</span></p>
              </div>
              <dl className="space-y-2 text-sm">
                <div><dt className="text-themed-muted">Included monthly credits</dt><dd>{number(plan.includedMonthlyCredits ?? 0)} ({number(row.edits)} edits)</dd></div>
                <div><dt className="text-themed-muted">Editor pay, all credits used</dt><dd>{cents(row.directCostCents)}</dd></div>
                <div><dt className="text-themed-muted">Contribution</dt><dd>{cents(row.contributionCents)}{row.marginPercent === null ? "" : ` · ${number(row.marginPercent)}%`}</dd></div>
              </dl>
            </section>;
          })}
        </div>
      )}
      <p className="text-xs text-themed-muted">
        Contribution is the monthly list price minus editor pay, before payment fees, infrastructure and support. It is not net profit. Lite is not credit-metered.
      </p>
    </Card>

    <div className="grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)]">
      <Card className="space-y-3 p-4">
        <h2 className="text-sm font-medium">Your edits</h2>
        <div className="space-y-2">
          <Label htmlFor="editedVideos">Videos needing an edit this month</Label>
          <Input id="editedVideos" type="number" inputMode="numeric" min={0} step={1} value={editedVideos} onChange={event => setEditedVideos(event.target.value)} aria-invalid={!!error} aria-describedby={error ? "editedVideos-error" : undefined} className="h-11 sm:h-9" />
          {error && <p id="editedVideos-error" className="text-xs text-[var(--color-danger)]">{error}</p>}
        </div>
        <p className="text-xs text-themed-muted">Sending clips to an editor your org assigned to you costs no credits.</p>
      </Card>

      <Card className="space-y-4 p-4" aria-labelledby="estimate-heading">
        <h2 id="estimate-heading" className="text-sm font-medium">Monthly estimate</h2>
        <div aria-live="polite" aria-atomic="true">
          {result.ok
            ? <p className="text-3xl font-medium tabular-nums text-themed" data-testid="calculator-total">{number(result.totalCredits)} <span className="text-sm text-themed-muted">credits / month</span></p>
            : <p role="status" className="text-sm text-themed-muted">Check the highlighted input to see your estimate.</p>}
        </div>
        <p className="border-t border-themed pt-3 text-xs text-themed-muted">This is an estimate, not a purchase. It does not subtract your balance or included monthly credits.</p>
      </Card>
    </div>
  </div>;
}
