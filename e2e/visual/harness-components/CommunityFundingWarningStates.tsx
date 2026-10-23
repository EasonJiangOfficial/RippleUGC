"use client";

/**
 * Visual-verification harness for the Creator Catalyst ADVANCE warning.
 *
 * Both surfaces read GET /api/user/plan, and both of them are only interesting
 * for one cohort of ~52 real accounts, so the harness stubs that ONE endpoint
 * and renders the real components. Nothing else is faked: the banner row, the
 * decide screen, the copy and the date all come from production modules.
 *
 * Dev-only — see the sibling harness pages.
 */

import { useEffect, useState } from "react";
import { CommunityFundingBanner } from "@/components/CommunityFundingBanner";
import PricingDecidePage from "@/app/pricing/decide/page";

function usePlanStub(payload: Record<string, unknown>) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const real = window.fetch;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/user/plan")) {
        return new Response(JSON.stringify(payload), {
          headers: { "content-type": "application/json" },
        });
      }
      return real(input, init);
    }) as typeof window.fetch;
    setReady(true);
    return () => {
      window.fetch = real;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return ready;
}

export function CommunityFundingBannerState({ endsAt }: { endsAt: string }) {
  const ready = usePlanStub({ needsDecision: false, communityFundingEndsAt: endsAt });
  return ready ? <CommunityFundingBanner /> : null;
}

export function CommunityFundingDecideState({ endsAt }: { endsAt: string }) {
  const ready = usePlanStub({ needsDecision: false, communityFundingEndsAt: endsAt });
  return ready ? <PricingDecidePage /> : null;
}
