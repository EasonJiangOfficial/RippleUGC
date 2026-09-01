import { Suspense } from "react";
import { notFound } from "next/navigation";

import { PricingDecideLiveSubscriber } from "@/e2e/visual/harness-components/PricingDecideLiveSubscriber";

/**
 * Visual-verification harness — /pricing/decide for a creator who already
 * holds a LIVE Stripe subscription (`?subscribed=0` for one who does not).
 * Gated out of production builds; this route only renders under `next dev`.
 */
export default function PricingDecideLiveSubscriberHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <PricingDecideLiveSubscriber />
    </Suspense>
  );
}
