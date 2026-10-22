"use client";

/**
 * Visual-verification harness — the UGC-Deal cap, both surfaces a creator meets.
 *
 * Owner, 2026-09-02: *"limit the pro UGC deals to Just Five total, boosted or
 * normal. Also for the light plan, limited to three … Make sure that there's a
 * screen that kind of tells people to select the campaigns that they want …
 * if they downgrade plans"*.
 *
 * Two states, and they are the two that cannot be judged from the pricing card:
 *   1. THE REFUSAL a capped creator gets from `canCreateCampaign` when they try
 *      to create one too many. The string is IMPORTED from nowhere on purpose —
 *      it is a server string built inside `lib/plan.ts` from the plan label, the
 *      held count and the cap, so the harness restates the exact shape the
 *      server produces (pinned byte-for-byte by
 *      lib/__tests__/deal-cap-lite-pro.test.ts) rather than importing a module
 *      that drags Prisma into a client bundle.
 *   2. THE DOWNGRADE CHOOSER, `/reconcile`, rendered as the REAL page component
 *      with `/api/campaigns/reconcile` stubbed. Stubbing the fetch rather than
 *      re-implementing the markup is the whole point: what is on screen is the
 *      component a downgraded creator actually gets.
 *
 * ⚠️ The fetch patch is installed in a layout effect BEFORE the child mounts,
 * because ReconcilePage fetches on its first effect. Installing it in the same
 * commit as the child, or later, races the real request.
 */
import { useLayoutEffect, useState } from "react";
import { AlertTriangle, Check } from "lucide-react";

import ReconcilePage from "@/app/reconcile/page";
import { PLAN_LIMITS } from "@/lib/plan-features";
import {
  PLAN_CARD_TAGLINES,
  PLAN_LANDING_INCLUDED,
  SOLD_TIERS,
} from "@/lib/pricing-display";

const RECONCILE_FIXTURE = {
  needsReconcile: true,
  plan: "PRO",
  campaignLimit: PLAN_LIMITS.pro.campaigns,
  activeCount: 8,
  mustArchive: 8 - PLAN_LIMITS.pro.campaigns,
  campaigns: [
    { id: "c1", name: "Hydrate Skincare", color: "#6366f1", description: null, createdAt: "2026-03-02T10:00:00Z", accountCount: 3, accounts: [], postCount: 142, lastPostAt: "2026-09-01T09:00:00Z" },
    { id: "c2", name: "Northwind Coffee", color: "#10b981", description: null, createdAt: "2026-03-18T10:00:00Z", accountCount: 2, accounts: [], postCount: 88, lastPostAt: "2026-08-30T09:00:00Z" },
    { id: "c3", name: "Loop Fitness", color: "#f59e0b", description: null, createdAt: "2026-04-05T10:00:00Z", accountCount: 4, accounts: [], postCount: 61, lastPostAt: "2026-08-26T09:00:00Z" },
    { id: "c4", name: "Marlow Denim", color: "#ec4899", description: null, createdAt: "2026-04-21T10:00:00Z", accountCount: 1, accounts: [], postCount: 40, lastPostAt: "2026-08-14T09:00:00Z" },
    { id: "c5", name: "Basil & Co", color: "#0ea5e9", description: null, createdAt: "2026-05-09T10:00:00Z", accountCount: 2, accounts: [], postCount: 27, lastPostAt: "2026-07-30T09:00:00Z" },
    { id: "c6", name: "Verda Supplements", color: "#8b5cf6", description: null, createdAt: "2026-05-27T10:00:00Z", accountCount: 1, accounts: [], postCount: 12, lastPostAt: "2026-06-11T09:00:00Z" },
    { id: "c7", name: "Tidewater Surf", color: "#14b8a6", description: null, createdAt: "2026-06-14T10:00:00Z", accountCount: 1, accounts: [], postCount: 5, lastPostAt: "2026-05-02T09:00:00Z" },
    { id: "c8", name: "Ashcroft Pets", color: "#ef4444", description: null, createdAt: "2026-07-01T10:00:00Z", accountCount: 0, accounts: [], postCount: 0, lastPostAt: null },
  ],
};

/** The exact sentence `canCreateCampaign` returns for a PRO creator at the cap. */
const REFUSAL =
  `Creator Pro includes ${PLAN_LIMITS.pro.campaigns} UGC Deals, and you have ${PLAN_LIMITS.pro.campaigns}. ` +
  "Archive one you have finished, or upgrade for more. Archiving keeps all of " +
  "its posts and data.";

function StubbedReconcile() {
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const real = window.fetch;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/campaigns/reconcile")) {
        return new Response(JSON.stringify(RECONCILE_FIXTURE), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return real(input as RequestInfo, init);
    }) as typeof window.fetch;
    setReady(true);
    return () => {
      window.fetch = real;
    };
  }, []);
  return ready ? <ReconcilePage /> : null;
}

/**
 * The three landing plan cards' bullet lists, IN ORDER, straight out of
 * `PLAN_LANDING_INCLUDED`. The owner's complaint was about ORDER — *"it says
 * 'unlimited UGC deals' and then it says 'three UGC deals'. Make sure to put
 * these next to each other"* — so rendering the real array in its real order is
 * the thing that has to be looked at.
 *
 * ⚠️ THE LANDING PAGE ITSELF CANNOT BE SCREENSHOT FOR THIS TODAY: its plan
 * cards sit behind the four-question flow gate and do not exist in the DOM
 * until a visitor completes it. This harness renders the same source array the
 * gated cards render.
 */
function LandingCardBullets() {
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      {SOLD_TIERS.map((tier) => (
        <div key={tier} className="border border-themed p-4 rounded-2xl">
          <p className="text-body font-semibold text-themed capitalize">{tier}</p>
          <p className="mt-1 text-body-sm text-themed-muted">
            {PLAN_CARD_TAGLINES[tier]}
          </p>
          <ul className="mt-4 space-y-2">
            {PLAN_LANDING_INCLUDED[tier].map((bullet, i) => (
              <li key={bullet} className="flex gap-2 text-body-sm text-themed">
                <Check className="w-4 h-4 shrink-0 mt-0.5 text-[var(--color-primary)]" />
                <span>
                  <span className="text-themed-dim">{i}. </span>
                  {bullet}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function DealCapSurfaces() {
  return (
    <div className="space-y-10">
      <section className="space-y-3">
        <h2 className="text-heading-3 text-themed">
          The landing plan cards, in bullet order (PLAN_LANDING_INCLUDED)
        </h2>
        <LandingCardBullets />
      </section>

      <section className="space-y-3">
        <h2 className="text-heading-3 text-themed">
          The refusal at the cap (Creator Pro, holding {PLAN_LIMITS.pro.campaigns})
        </h2>
        <div className="max-w-2xl border border-[color-mix(in_srgb,var(--color-warning)_25%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-4 py-3 flex gap-3">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[var(--color-warning)]" />
          <p className="text-body-sm text-themed">{REFUSAL}</p>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-heading-3 text-themed">
          The downgrade chooser (/reconcile), Max to Pro, holding 8
        </h2>
        <StubbedReconcile />
      </section>
    </div>
  );
}
