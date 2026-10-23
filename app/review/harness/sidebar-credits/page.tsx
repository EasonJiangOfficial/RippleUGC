"use client";

import { notFound } from "next/navigation";
import { SidebarCredits } from "@/components/credits/SidebarCredits";
import type { CreditBalanceView } from "@/components/credits/use-credit-balance";
import { SidebarCreditsStates } from "@/e2e/visual/harness-components/SidebarCreditsStates";

/**
 * Visual-verification harness — the creator rail's credit block. See
 * `e2e/visual/README.md`. Dev only: `next build` sets NODE_ENV=production, so
 * this route 404s on every deploy.
 *
 * The second section is WHO SEES THE CHIP (owner, 2026-10-23: credits are for
 * Pro and Max only): a metered PRO creator sees "Credits {n}" plus "Get more";
 * a LITE creator and an ADMIN see an empty rail slot.
 */
const WHO: { id: string; label: string; balance: CreditBalanceView }[] = [
  {
    id: "pro",
    label: "PRO",
    balance: {
      metered: true,
      plan: "PRO",
      balanceCredits: 142,
      monthlyAllotmentCredits: 56,
      postCostCredits: 0,
      editCostCredits: 4,
      accountStatus: "ACTIVE",
      currentCycleKey: "2026-10",
      lowBalance: false,
    },
  },
  { id: "lite", label: "LITE", balance: { metered: false, plan: "LITE" } },
  { id: "admin", label: "ADMIN", balance: { metered: false, unlimited: true, plan: "ADMIN" } },
];

export default function SidebarCreditsHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <>
      <SidebarCreditsStates />
      <div className="bg-[var(--surface)] px-8 pb-12">
        <h2 className="text-heading-3 text-themed">Who sees the chip</h2>
        <div className="mt-6 flex flex-wrap gap-10" data-testid="who-sees-the-chip">
          {WHO.map((w) => (
            <div key={w.id} data-testid={`who-${w.id}`}>
              <p className="mb-2 font-mono text-micro uppercase text-themed-dim">{w.label}</p>
              <div className="min-h-[96px] w-[240px] border border-[var(--hairline)] bg-[var(--surface-raised)] pt-10">
                <SidebarCredits balance={w.balance} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
