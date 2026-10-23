"use client";

/**
 * VISUAL HARNESS — /pricing/decide as a creator who ALREADY holds a live
 * Stripe subscription.
 *
 * That state cannot be reached locally: the only way to hold `sub_…` is to be
 * a real customer, and `.env.local` points at the PRODUCTION database, which
 * is read-only from here. So the harness stubs the ONE payload the page reads
 * (GET /api/user/plan) and mounts the real page component — every card, every
 * button and the credit line are the production ones.
 *
 * `?subscribed=0` renders the same page for a visitor with no subscription,
 * which is how the credit line is proved to be conditional rather than always
 * on. `?offer=1` shows the free-trial offer (a NEW trial), and
 * `?offer=1&continuing=1` the same offer for a trial already running.
 *
 * ⬅️ 2026-10-23: the page has no earnings typeform any more (owner: "get rid
 * of the typeform thing and just show the pricing cards"), so the harness no
 * longer seeds saved answers into localStorage; the cards render on their own.
 */
import { useSearchParams } from "next/navigation";

import PricingDecidePage from "@/app/pricing/decide/page";

let installed = false;
function installPlanStub(subscribed: boolean, offer: boolean, continuing: boolean) {
  if (installed) return;
  installed = true;
  const real = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/user/plan")) {
      return new Response(
        JSON.stringify({
          needsDecision: true,
          creatorTrialOfferAvailable: offer,
          hasLiveSubscription: subscribed,
          trial: { isTrialing: continuing, trialExpired: !continuing, trialEndsAt: continuing ? new Date(Date.now() + 2 * 86400000).toISOString() : "2026-08-01T00:00:00.000Z" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return real(input as RequestInfo, init);
  }) as typeof window.fetch;
}

export function PricingDecideLiveSubscriber() {
  const params = useSearchParams();
  if (typeof window !== "undefined") {
    installPlanStub(params.get("subscribed") !== "0", params.get("offer") === "1", params.get("continuing") === "1");
  }
  return <PricingDecidePage />;
}
