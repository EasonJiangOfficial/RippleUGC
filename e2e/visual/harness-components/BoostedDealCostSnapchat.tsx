"use client";
/**
 * BoostedDealCostSummary as the wizard renders it (no props beyond the
 * quote): one per-platform price, Snapchat included (no "free" chip since
 * 2026-10-19). Real component; balance and quote fetches stubbed.
 */
import { useState } from "react";
import { BoostedDealCostSummary } from "@/components/campaigns/BoostedDealCostSummary";

const BALANCE = { metered: true, plan: "MAX", balanceCredits: 142, monthlyAllotmentCredits: 90, postCostCredits: 0.5, editCostCredits: 4, accountStatus: "ACTIVE", currentCycleKey: "2026-10", lowBalance: false };
const QUOTE = { available: true, eligible: true, campaignId: "c1", boosted: false, boostedAt: null, activeCount: 3, entitledCount: 3, remainingIncluded: 0, ceilingCount: null, chargeCredits: 30, recurringCredits: 30, cycleKey: "2026-10", nextChargeAt: null, balanceCredits: 142, shortfallCredits: 0, blockedReason: null, usedIncluded: 3 };

function installStubFetch() {
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    const body = url.includes("/api/credits/balance") ? BALANCE : url.includes("/api/campaigns/") ? QUOTE : null;
    return { ok: body !== null, status: body ? 200 : 404, json: async () => body ?? {} } as unknown as Response;
  }) as typeof fetch;
}

export function BoostedDealCostSnapchat() {
  useState(() => { if (typeof window !== "undefined") installStubFetch(); return null; });
  return <div className="max-w-md space-y-6" data-testid="boosted-deal-cost-snapchat">
    <section className="surface-card space-y-3 p-5" data-testid="cost-with-snapchat">
      <h2 className="text-sm font-semibold text-themed">Boosted UGC deal price</h2>
      <BoostedDealCostSummary quote={QUOTE as never} />
    </section>
  </div>;
}
