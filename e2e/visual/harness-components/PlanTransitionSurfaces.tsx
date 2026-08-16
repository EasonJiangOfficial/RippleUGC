"use client";

/**
 * Visual harness — the plan-transition repairs: the new `/billing` page, and
 * the three boosted upsells that were dead text.
 *
 * Every component below is IMPORTED, never copied (fidelity level 3 in
 * `e2e/visual/README.md`), so what is screenshotted is the shipped surface.
 * `BoostCampaignPanel` and `FulfilmentChoice` drive themselves off `fetch` from
 * a mount effect, so the stub is installed DURING RENDER via a `useState`
 * initializer — React runs a parent's render body before any child effect.
 * Same trick, and the same reason, as `BoostedDifferentiation.tsx`.
 *
 * ⚠️ THE STATES THAT MATTER HERE ARE THE REFUSALS. The existing boosted harness
 * only ever fed a PRO/eligible fixture, which is exactly why three "Upgrade to
 * Pro or Max" strings shipped with no link and nothing caught it — the
 * ineligible branch had never been rendered in front of a human. Every fixture
 * below is therefore a plan that CANNOT boost.
 *
 * Nothing here reaches a database, and the route tree 404s in production.
 */
import { useState } from "react";

import { BillingView } from "@/app/billing/BillingView";
import { BoostCampaignPanel } from "@/components/campaigns/BoostCampaignPanel";
import { FulfilmentChoice } from "@/components/campaigns/wizard/FulfilmentChoice";

function json(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

/**
 * ⚠️ EVERY FIELD OF `BoostPreviewWire`, ALWAYS. The panel renders
 * `Math.min(preview.activeCount, preview.entitledCount)`, so an omitted count
 * is not a blank — it is a rendered `NaN`. A partial fixture here would
 * screenshot a defect the product does not have (the real route is typed and
 * always sends the whole wire) and, worse, hide the one it does.
 */
const BASE_PREVIEW = {
  available: true,
  eligible: true,
  campaignId: "camp",
  boosted: false,
  boostedAt: null,
  activeCount: 0,
  entitledCount: 0,
  remainingIncluded: 0,
  chargeCredits: 0,
  recurringCredits: 50,
  cycleKey: "2026-08-01",
  nextChargeAt: null,
  balanceCredits: null,
  shortfallCredits: 0,
  blockedReason: null as string | null,
};

/** A plan with no premium rail at all — PLAN_NOT_ELIGIBLE. */
const INELIGIBLE_PREVIEW = {
  ...BASE_PREVIEW,
  eligible: false,
  campaignId: "camp-lite",
};

/** Trial-funded and entitled, but past the 1-campaign trial cap. */
const TRIAL_CAP_PREVIEW = {
  ...BASE_PREVIEW,
  campaignId: "camp-trial",
  activeCount: 1,
  entitledCount: 1,
  balanceCredits: 40,
  blockedReason: "TRIAL_BOOST_CAP",
};

function installStubFetch() {
  // The `useState` initializer below runs during SSR too, where `window` does
  // not exist — without this guard the whole harness route renders as a server
  // error and the capture silently screenshots an error page.
  if (typeof window === "undefined") return;
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    if (url.includes("/boost")) {
      return json(url.includes("camp-trial") ? TRIAL_CAP_PREVIEW : INELIGIBLE_PREVIEW);
    }
    if (url.includes("/api/credits/balance")) {
      // LITE: not credit-metered, and no premium rail — the exact state that
      // makes FulfilmentChoice's boosted radio grey and unclickable.
      return json({ metered: false, plan: "LITE" });
    }
    return json({});
  }) as typeof window.fetch;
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
        <h2 className="text-body font-semibold text-themed">{title}</h2>
        <p className="mt-0.5 text-control text-themed-dim">{note}</p>
      </div>
      <div className="border border-[var(--hairline)] p-4">{children}</div>
    </section>
  );
}

export function PlanTransitionSurfaces() {
  useState(() => {
    installStubFetch();
    return null;
  });
  const [fulfilment, setFulfilment] = useState<"NORMAL" | "BOOSTED" | null>(null);

  return (
    <div className="space-y-10">
      <Section
        title="① /billing — PRO monthly, 300 credits"
        note="Plan, interval and amount all read from the stored Stripe columns. The credit disclosure sits ABOVE the buttons, so it is read before the click, not after."
      >
        <BillingView
          planName="Pro"
          billed="$99.00 a month"
          expiry={null}
          spendableCredits={300}
          strandedCredits={0}
          upgrades={[{ tier: "MAX", label: "Move to Max" }]}
          yearlySwitch={{ tier: "PRO", label: "Switch to yearly billing" }}
          hasSubscription
        />
      </Section>

      <Section
        title="② /billing — LITE after a downgrade, 300 credits stranded"
        note="The state GET /api/credits/balance refuses to report: not metered, so it returns { metered: false } and the number becomes invisible to the customer while staying visible to an operator."
      >
        <BillingView
          planName="Lite"
          billed="$29.00 a month"
          expiry={null}
          spendableCredits={null}
          strandedCredits={300}
          upgrades={[
            { tier: "PRO", label: "Move to Pro" },
            { tier: "MAX", label: "Move to Max" },
          ]}
          yearlySwitch={{ tier: "LITE", label: "Switch to yearly billing" }}
          hasSubscription
        />
      </Section>

      <Section
        title="③ /billing — cancelling MAX, yearly"
        note="A subscription with cancel_at set. The date and 'will not renew' are the two facts a cancelling customer needs; there is no in-app tier change to offer above MAX."
      >
        <BillingView
          planName="Max"
          billed="$1,990.00 a year"
          expiry="November 2, 2026"
          spendableCredits={12}
          strandedCredits={0}
          upgrades={[]}
          yearlySwitch={null}
          hasSubscription
        />
      </Section>

      <Section
        title="④ FulfilmentChoice — LITE, boosted refused"
        note="Was the only correctly greyed boosted control in the tree, and still never became clickable: the file did not import next/link at all. The radio stays disabled; the link is new."
      >
        <FulfilmentChoice value={fulfilment} onChange={setFulfilment} />
      </Section>

      <Section
        title="⑤ BoostCampaignPanel — plan not eligible"
        note="Named Pro and Max and shipped nothing to press."
      >
        <BoostCampaignPanel campaignId="camp-lite" />
      </Section>

      <Section
        title="⑥ BoostCampaignPanel — trial cap reached"
        note="Same refusal class (the server marks TRIAL_BOOST_CAP upgradeable), so it earns the same exit rather than being the one upsell left inert."
      >
        <BoostCampaignPanel campaignId="camp-trial" />
      </Section>
    </div>
  );
}
