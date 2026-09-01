"use client";

/**
 * Visual harness — PRO's THREE included boosted UGC Deals, MAX's UNLIMITED, and
 * the refusal at the cap.
 *
 * Owner, 2026-08-31, verbatim: *"For Pro Yeah limited to three boosted
 * campaigns. Once they meet the three, then obviously make them upgrade to max,
 * which is unlimited boosted campaigns. Also make sure the limiting to three
 * shows up in the UI"*. That last sentence is what this harness exists to
 * prove: the cap has to be VISIBLE, and at the cap the screen has to name Max.
 *
 * ⛔ THE STATE THAT MOST NEEDS SEEING IS THE UNLIMITED ONE. `Infinity` does not
 * survive JSON — the wire spelling is `null` — so the two ways this breaks are
 * "3 of Infinity" and "3 of 0", and only a rendered capture tells them apart
 * from the correct "Unlimited".
 *
 * LEVEL 3 (e2e/visual/README.md): the REAL `BoostCampaignPanel` is imported and
 * only `window.fetch` is stubbed, in this wrapper's render body so the stub is
 * installed before any child's mount effect fires. It therefore cannot drift
 * from what ships.
 */
import { useState } from "react";

import {
  BoostCampaignPanel,
  type BoostPreviewWire,
} from "@/components/campaigns/BoostCampaignPanel";
import { PLAN_LANDING_INCLUDED } from "@/lib/pricing-display";
import { INCLUDED_BOOSTED_CAMPAIGNS } from "@/lib/plan/boosted-campaigns";

/** A PRO creator with one of their three used. */
const BELOW_CAP = "camp-pro-below-cap";
/** A PRO creator with all three used — the refusal. */
const AT_CAP = "camp-pro-at-cap";
/** A MAX creator: unlimited, over the wire as `null`. */
const UNLIMITED = "camp-max-unlimited";

function preview(over: Partial<BoostPreviewWire>): BoostPreviewWire {
  return {
    available: true,
    eligible: true,
    campaignId: "c1",
    boosted: false,
    boostedAt: null,
    activeCount: 0,
    entitledCount: 1,
    remainingIncluded: 1,
    ceilingCount: 3,
    chargeCredits: 0,
    recurringCredits: 0,
    cycleKey: "2026-08-15",
    nextChargeAt: "2026-09-15T00:00:00.000Z",
    balanceCredits: 120,
    shortfallCredits: 0,
    blockedReason: null,
    partnerCallRequired: false,
    partnerCallBookingUrl: null,
    ...over,
  };
}

function json(body: unknown): Response {
  const text = JSON.stringify(body);
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => body,
    text: async () => text,
  } as unknown as Response;
}

function installStubFetch() {
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    if (url.includes("/boost")) {
      if (url.includes(AT_CAP)) {
        return json(
          preview({
            campaignId: AT_CAP,
            activeCount: 3,
            remainingIncluded: 0,
            ceilingCount: 3,
            blockedReason: "PLAN_BOOST_CAP",
          }),
        );
      }
      if (url.includes(UNLIMITED)) {
        // ⛔ THE WIRE SHAPE, NOT A CONVENIENCE. This is exactly what
        // `includedCountForWire(Infinity)` puts on the wire.
        return json(
          preview({
            campaignId: UNLIMITED,
            activeCount: 3,
            entitledCount: null,
            remainingIncluded: null,
            ceilingCount: null,
          }),
        );
      }
      // The PAID band: the included one is spent, the ceiling is not.
      return json({
        ...preview({
          campaignId: BELOW_CAP,
          activeCount: 1,
          remainingIncluded: 0,
          chargeCredits: 30,
          recurringCredits: 30,
        }),
      });
    }
    if (url.includes("/api/credits/balance")) {
      return json({ plan: "PRO", balanceCredits: 120, metered: true });
    }
    return json({});
  }) as typeof fetch;
}

function Section({
  title,
  note,
  children,
}: {
  title: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="font-mono text-micro uppercase tracking-wider text-themed-muted">
          {title}
        </h2>
        <p className="mt-1 text-body-sm text-themed-muted">{note}</p>
      </div>
      <div className="border border-themed p-4">{children}</div>
    </section>
  );
}

export function BoostedInclusionCap() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-heading-2 text-themed">
          Harness: the included allowance, and the cap
        </h1>
        <p className="mt-1 text-body-sm text-themed-muted">
          Pro includes {INCLUDED_BOOSTED_CAMPAIGNS.PRO} free with a ceiling of 3; Max is unlimited. Judge
          both themes at 1440 and at 390.
        </p>
      </div>

      <Section
        title="Pro · the paid 2nd deal"
        note="The one included deal is spent, the ceiling is not. Opening the offer must quote 30 credits a month, recurring."
      >
        <BoostCampaignPanel campaignId={BELOW_CAP} />
      </Section>

      <Section
        title="Pro · AT the cap"
        note="All three used, one free and two paid. The way out is Max, and it must be a real link — never a price and never a top-up."
      >
        <BoostCampaignPanel campaignId={AT_CAP} />
      </Section>

      <Section
        title="Max · unlimited (the wire says null)"
        note="Must read Unlimited. Never '3 of Infinity', never '3 of 0'."
      >
        <BoostCampaignPanel campaignId={UNLIMITED} />
      </Section>

      <Section
        title="Pricing cards · the derived numbers"
        note="Straight from PLAN_LANDING_INCLUDED, which reads INCLUDED_BOOSTED_CAMPAIGNS. A drift here is a drift in the constant."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          {(["pro", "max"] as const).map((tier) => (
            <div key={tier} className="border border-themed p-4">
              <p className="font-mono text-micro uppercase text-themed-muted">{tier}</p>
              <ul className="mt-2 space-y-1">
                {PLAN_LANDING_INCLUDED[tier].map((line) => (
                  <li key={line} className="text-body-sm text-themed">
                    {line}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}
