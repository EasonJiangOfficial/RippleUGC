"use client";
import { useState } from "react";
import { StepReview } from "@/components/campaigns/wizard/StepReview";
import { JoinStepReview } from "@/components/campaigns/wizard/JoinStepReview";
import { BoostCampaignPanel } from "@/components/campaigns/BoostCampaignPanel";
import type { WizardCampaign } from "@/components/onboarding/wizard-core";
const campaign = { id: "proof", name: "Creator launch", color: "var(--link)", defaultHashtags: "#creator", dailyVideos: 1, paymentPerVideo: null } as unknown as WizardCampaign;
export function BoostPurchaseProof({ view, state }: { view: string; state: string }) {
  const [done, setDone] = useState(false);
  const included = state === "included";
  if (typeof window !== "undefined") window.fetch = async (input, init) => {
    const url = String(input);
    if (state === "error" && url.includes("/boost")) return Response.json({}, { status: 503 });
    if (url.includes("/credits/balance")) return Response.json({ plan: "PRO", metered: true, balanceCredits: 90, creditAccountId: "proof", unlimited: false });
    if (url.includes("boosted-picker")) return Response.json({ usedIncluded: included ? 0 : 1, entitledCount: 1 });
    if (url.includes("/boost")) return Response.json({ available: true, eligible: true, campaignId: "proof", boosted: init?.method === "POST", boostedAt: null, activeCount: included ? 0 : 1, entitledCount: 1, remainingIncluded: included ? 1 : 0, ceilingCount: 3, chargeCredits: included ? 0 : 30, recurringCredits: included ? 0 : 30, cycleKey: "2026-09", nextChargeAt: "2026-10-07T00:00:00Z", balanceCredits: 90, shortfallCredits: 0, blockedReason: null });
    return Response.json({});
  };
  return <main className="mx-auto max-w-2xl p-5 text-themed">
    {done ? <p>Setup complete (local proof).</p> : view === "upgrade" ? <BoostCampaignPanel campaignId="proof" /> : view === "join" ? <JoinStepReview campaign={campaign} initialNotes={null} onSaveNotes={async () => null} onFinish={() => setDone(true)} onBack={() => {}} finishing={false} brandControlled={false} fulfilment="BOOSTED" /> : <StepReview campaign={campaign} onFinish={() => setDone(true)} onBack={() => {}} finishing={false} fulfilment="BOOSTED" />}
  </main>;
}
