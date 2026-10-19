"use client";
/**
 * Boosted Snapchat on the surfaces outside the composer (review fixes,
 * 2026-10-19): the deal's account cards, a posts-list row, and the price on a
 * Snapchat-only post. Fixture props; the one fetch (credit balance) is stubbed.
 */
import { useState } from "react";

import { BoostedAccountCards } from "@/components/campaigns/BoostedAccountCards";
import { PostCard } from "@/components/posts/PostCard";
import { PremiumPostCostNote, PremiumPostCostSuffix } from "@/components/credits/ActionCostNote";
import { Button } from "@/components/ui/Button";

export function installStubFetch() {
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    if (url.includes("/api/credits/balance")) {
      return { ok: true, status: 200, json: async () => ({ metered: true, plan: "PRO", balanceCredits: 40, monthlyAllotmentCredits: 60, postCostCredits: 0.5, editCostCredits: 4, accountStatus: "ACTIVE", currentCycleKey: "2026-10", lowBalance: false }) } as unknown as Response;
    }
    return { ok: false, status: 404, json: async () => ({ error: "harness: unstubbed endpoint" }) } as unknown as Response;
  }) as typeof fetch;
}

export function BoostedSnapchatSurfaces() {
  useState(() => { if (typeof window !== "undefined") installStubFetch(); return null; });
  return <div className="max-w-3xl space-y-8" data-testid="boosted-snapchat-surfaces-harness">
    <BoostedAccountCards pending={false} facebookCrosspost={false} accounts={[{ platform: "INSTAGRAM", username: "kentinvests", swelloFacebookLinked: true }, { platform: "SNAPCHAT", username: "kenthustles" }]} />
    <div role="table">
      <PostCard id="harness-post" description="Spotlight test clip" status="SCHEDULED" scheduledAt={new Date("2026-10-21T15:00:00Z").toISOString()} video={{ id: "v", filename: "clip.mp4" }} targets={[{ id: "t-sc", status: "SCHEDULED", connectedAccount: { platform: "SNAPCHAT", username: "kenthustles" } }] as never} />
    </div>
    <div className="space-y-2">
      <PremiumPostCostNote partnerRail boostLive platformCount={0} selectedCount={1} />
      <Button variant="primary">Schedule it<PremiumPostCostSuffix partnerRail boostLive platformCount={0} selectedCount={1} /></Button>
    </div>
  </div>;
}
