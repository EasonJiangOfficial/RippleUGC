"use client";

/**
 * Visual harness — PRO's one included boosted UGC Deal and its ceiling of
 * three, MAX's three included with no ceiling, and the refusal at PRO's cap.
 *
 * Owner, 2026-08-31, verbatim: *"For Pro Yeah limited to three boosted
 * campaigns. Once they meet the three, then obviously make them upgrade to max,
 * which is unlimited boosted campaigns. Also make sure the limiting to three
 * shows up in the UI"*. That last sentence is what this harness exists to
 * prove: the cap has to be VISIBLE, and at the cap the screen has to name Max.
 *
 * ⛔ THE STATE THAT MOST NEEDS SEEING IS MAX'S, BECAUSE IT CARRIES BOTH SHAPES
 * AT ONCE: a FINITE inclusion of 3 and an UNBOUNDED ceiling. `Infinity` does
 * not survive JSON — the wire spelling is `null` — so the ways this breaks are
 * "3 of Infinity", "3 of 0", and (the one that actually shipped on 2026-08-31)
 * an inclusion that is `null` too, which reads "Unlimited" and charges nobody.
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
/**
 * A MAX creator who has spent all THREE included deals and is buying a 4th.
 * Owner, 2026-08-31: *"3 boosted ugc deals are included in the subscription,
 * and the user can spend credits to do new ones for unlimited amount after
 * that theres no cap of how many they can pay for"* — so the INCLUSION has a
 * denominator ("3 of 3") and the CEILING is the `null` one.
 */
const MAX_PAID = "camp-max-paid-fourth";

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
      if (url.includes(MAX_PAID)) {
        // ⛔ THE WIRE SHAPE, NOT A CONVENIENCE. `ceilingCount: null` is exactly
        // what `includedCountForWire(Infinity)` puts on the wire — and
        // `entitledCount: 3` is exactly what it does NOT touch, because MAX's
        // inclusion is finite. A revision that made both `null` shipped a tier
        // where every deal was free and nothing was ever debited.
        return json(
          preview({
            campaignId: MAX_PAID,
            activeCount: 3,
            entitledCount: 3,
            remainingIncluded: 0,
            ceilingCount: null,
            chargeCredits: 30,
            recurringCredits: 30,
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
          Pro includes {INCLUDED_BOOSTED_CAMPAIGNS.PRO} free with a ceiling of 3; Max includes{" "}
          {INCLUDED_BOOSTED_CAMPAIGNS.MAX} free with no ceiling at all. Judge both themes at 1440
          and at 390.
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
        title="Max · the paid 4th (3 included spent, no ceiling)"
        note="'Included used' must read 3 of 3 and the quote must be 30 credits a month, never 'included'. 'Boosted now' has no denominator because Max has no cap: never '3 of Infinity', never '3 of 0'."
      >
        <BoostCampaignPanel campaignId={MAX_PAID} />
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
