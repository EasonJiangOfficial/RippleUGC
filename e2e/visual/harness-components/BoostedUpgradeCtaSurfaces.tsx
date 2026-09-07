"use client";

/**
 * Visual harness — the three boosted refusal surfaces that said "Upgrade to
 * Pro or Max" and shipped NOTHING to press.
 *
 * `grep -c "next/link"` returned 0 on all three files, so a LITE creator was
 * told exactly what would unblock them and given no way to do it. These states
 * are otherwise unseeable locally: two of them need a LITE session and a
 * seeded campaign, and the third is a full page reachable ONLY from a
 * notification.
 *
 * LEVEL 3 — real imports, stubbed transport (see e2e/visual/README.md), so
 * this cannot drift from the shipped components. All three drive themselves
 * off `fetch` from a mount effect, so ONE stub is installed during this
 * wrapper's render body — React runs a parent's render before any child's
 * effect.
 *
 * `?state=` picks the picker's branch, because the picker reads a single URL
 * and two of its terminal states cannot coexist on one page:
 *   · `ineligible` — the upsell branch: upgrade link AND a way back.
 *   · `spent`      — a PRO creator who used their inclusion: a way back only.
 *                    Selling a plan here would be a lie about what changes.
 */
import { useState } from "react";

import { FulfilmentChoice } from "@/components/campaigns/wizard/FulfilmentChoice";
import {
  BoostCampaignPanel,
  type BoostPreviewWire,
} from "@/components/campaigns/BoostCampaignPanel";
import BoostedSlotPickerPage from "@/app/campaigns/boosted-picker/page";

const INELIGIBLE_CAMPAIGN = "camp-plan-not-eligible";
const TRIAL_CAP_CAMPAIGN = "camp-trial-boost-cap";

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

function installStubFetch(state: string) {
  const picker =
    state === "spent"
      ? {
          available: true,
          eligible: true,
          entitledCount: 2,
          campaigns: [
            { id: "a", name: "Morning routine", color: "#7C5CFF", boosted: true },
            { id: "b", name: "Gym check-ins", color: "#3BA3FF", boosted: true },
          ],
        }
      : { available: true, eligible: false, entitledCount: 0, campaigns: [] };

  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    // ⚠️ Ordered narrowest-first: the picker's path CONTAINS "/api/campaigns",
    // and the panel's path contains "/boost".
    if (url.includes("/api/campaigns/boosted-picker")) return json(picker);
    if (url.includes("/boost")) {
      if (url.includes(INELIGIBLE_CAMPAIGN)) {
        return json(
          preview({
            campaignId: INELIGIBLE_CAMPAIGN,
            eligible: false,
            entitledCount: 0,
            remainingIncluded: 0,
            ceilingCount: 3,
            blockedReason: "PLAN_NOT_ELIGIBLE",
          }),
        );
      }
      return json(
        preview({
          campaignId: TRIAL_CAP_CAMPAIGN,
          activeCount: 1,
          remainingIncluded: 0,
          ceilingCount: 3,
          blockedReason: "TRIAL_BOOST_CAP",
        }),
      );
    }
    // LITE is the whole point: it is the plan every one of these refusals is
    // shown to.
    if (url.includes("/api/credits/balance")) {
      return json({ plan: "LITE", balanceCredits: 40, creditMetered: true });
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

export function BoostedUpgradeCtaSurfaces({ state }: { state: string }) {
  // Runs exactly once, before any child mounts or fetches.
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(state);
    return null;
  });

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-heading-2 text-themed">
          Harness: boosted refusals, and the way out
        </h1>
        <p className="mt-1 text-body-sm text-themed-muted">
          Every state below is a LITE or trial creator being refused. Each one
          must show the reason on the page AND a real link. Judge both themes at
          1440 and at 390.
        </p>
      </div>

      <Section
        title="Wizard · FulfilmentChoice"
        note="The first place a rail is chosen. The boosted card is correctly greyed out, and it used to end there."
      >
        <FulfilmentChoice value={null} onChange={() => {}} />
      </Section>

      <Section
        title="Campaign · BoostCampaignPanel · PLAN_NOT_ELIGIBLE"
        note="The plan cannot boost at all."
      >
        <BoostCampaignPanel campaignId={INELIGIBLE_CAMPAIGN} />
      </Section>

      <Section
        title="Campaign · BoostCampaignPanel · TRIAL_BOOST_CAP"
        note="A trial past its one included campaign. The server marks this upgradeable too."
      >
        <BoostCampaignPanel campaignId={TRIAL_CAP_CAMPAIGN} />
      </Section>

      <Section
        title={`Full page · /campaigns/boosted-picker · ${state}`}
        note="Reached only from a notification, so there is no back-stack and no sidebar. Its terminal branches were one centred paragraph and nothing else."
      >
        <BoostedSlotPickerPage />
      </Section>
    </div>
  );
}
