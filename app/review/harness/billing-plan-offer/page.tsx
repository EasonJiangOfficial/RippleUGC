import { notFound } from "next/navigation";

import { BillingView } from "@/app/billing/BillingView";

/**
 * Visual-verification harness for /billing. Stub props only, one section per
 * account shape the page branches on:
 *  - free:  offered Lite, Pro and Max.
 *  - lite:  a monthly Lite subscriber, offered Pro and Max plus the yearly
 *           switch. No credits row.
 *  - pro:   the credits row, Max above, the yearly switch.
 *  - admin: no credits row, nothing above.
 * Gated out of production builds: renders under `next dev` only.
 */
export default function BillingPlanOfferHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="space-y-16">
      <section data-harness="free">
        <BillingView
          planName="Free"
          plan="FREE"
          billed={null}
          expiry={null}
          spendableCredits={null}
          upgrades={[
            { tier: "LITE", label: "Move to Lite" },
            { tier: "PRO", label: "Move to Pro" },
            { tier: "MAX", label: "Move to Max" },
          ]}
          yearlySwitch={null}
          hasSubscription={false}
        />
      </section>
      <section data-harness="lite">
        <BillingView
          planName="Lite"
          plan="LITE"
          billed="$49.00 a month"
          expiry={null}
          spendableCredits={null}
          upgrades={[
            { tier: "PRO", label: "Move to Pro" },
            { tier: "MAX", label: "Move to Max" },
          ]}
          yearlySwitch={{ tier: "LITE", label: "Switch to yearly billing" }}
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
          upgrades={[{ tier: "MAX", label: "Move to Max" }]}
          yearlySwitch={{ tier: "PRO", label: "Switch to yearly billing" }}
          hasSubscription
        />
      </section>
      <section data-harness="admin">
        <BillingView
          planName="Admin"
          plan="ADMIN"
          billed={null}
          expiry={null}
          spendableCredits={null}
          upgrades={[]}
          yearlySwitch={null}
          hasSubscription={false}
        />
      </section>
    </div>
  );
}
