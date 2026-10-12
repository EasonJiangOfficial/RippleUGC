"use client";

import { notFound, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { BoostedAccountCards } from "@/components/campaigns/BoostedAccountCards";

/**
 * Visual harness for the deal page's Facebook cross-post card (the REAL
 * BoostedAccountCards, inside the deal page's card). Gated out of production.
 *
 * ?state=on-linked | on-unlinked | on-unknown | off
 */
const STATES = {
  "on-linked": { on: true, linked: true },
  "on-unlinked": { on: true, linked: false },
  "on-unknown": { on: true, linked: null },
  off: { on: false, linked: true },
} as const;

function Inner() {
  if (process.env.NODE_ENV === "production") notFound();
  const params = useSearchParams();
  const key = (params.get("state") ?? "on-linked") as keyof typeof STATES;
  const state = STATES[key] ?? STATES["on-linked"];
  const [on, setOn] = useState<boolean>(state.on);
  return (
    <div data-testid="deal-page-harness" className="space-y-4">
      <h1 className="text-2xl font-bold text-themed">Phrasly</h1>
      <div className="surface-card space-y-4 p-5">
        <BoostedAccountCards
          pending={false}
          facebookCrosspost={on}
          onFacebookCrosspostChange={setOn}
          accounts={[
            { platform: "INSTAGRAM", username: "phrasly", swelloFacebookLinked: state.linked },
            { platform: "TIKTOK", username: "phrasly" },
          ]}
        />
      </div>
    </div>
  );
}

export default function BoostedFacebookCrosspostCardHarness() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
