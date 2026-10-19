"use client";
/**
 * BoostedDealCostSummary with and without a Snapchat account on the deal
 * (Swello note, 2026-10-18): the "Snapchat: Free" chip shows only when the
 * deal has one. Real component; balance and quote fetches stubbed (MAX, metered).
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
      <h2 className="text-sm font-semibold text-themed">Deal with Instagram + Snapchat</h2>
      <BoostedDealCostSummary quote={QUOTE as never} platforms={["INSTAGRAM", "SNAPCHAT"]} />
    </section>
    <section className="surface-card space-y-3 p-5" data-testid="cost-without-snapchat">
      <h2 className="text-sm font-semibold text-themed">Deal with Instagram + TikTok</h2>
      <BoostedDealCostSummary quote={QUOTE as never} platforms={["INSTAGRAM", "TIKTOK"]} />
    </section>
  </div>;
}
