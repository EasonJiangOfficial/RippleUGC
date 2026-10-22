import { notFound } from "next/navigation";

import { BillingView } from "@/app/billing/BillingView";

/**
 * Visual-verification harness: /billing's upgrade offer for a LITE subscriber
 * (Lite is off sale and keeps 40 posts a day; Pro is back to 10, so the cut is
 * stated above the buttons) and for PRO (nothing goes down on Max). Stub
 * props only. Gated out of production builds: renders under `next dev` only.
 */
export default function BillingPlanOfferHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="space-y-16">
      <section data-harness="lite">
        <BillingView
          planName="Lite"
          plan="LITE"
          billed="$49.00 a month"
          expiry={null}
          spendableCredits={null}
          strandedCredits={0}
          upgrades={[
            { tier: "PRO", label: "Move to Pro" },
            { tier: "MAX", label: "Move to Max" },
          ]}
          yearlySwitch={null}
          hasSubscription
        />
      </section>
      <section data-harness="pro">
        <BillingView
          planName="Pro"
          plan="PRO"
          billed="$69.00 a month"
          expiry={null}
          spendableCredits={56}
          strandedCredits={0}
          upgrades={[{ tier: "MAX", label: "Move to Max" }]}
          yearlySwitch={{ tier: "PRO", label: "Switch to yearly billing" }}
          hasSubscription
        />
      </section>
    </div>
  );
}
