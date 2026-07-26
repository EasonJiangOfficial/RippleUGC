"use client";

import { notFound } from "next/navigation";
import {
  FLAT_RATE_OFF,
  FLAT_RATE_ON,
  FLAT_RATE_LOCKED,
} from "@/e2e/visual/fixtures/pay-structure";
import { PayStructureForm } from "@/e2e/visual/harness-components/PayStructureFormSnapshot";

/**
 * Visual-verification harness — the shared pay-structure form's flat-rate
 * lane, off / on-editable / locked-frozen (the JOIN wizard replica case).
 * See `e2e/visual/README.md`. Gated out of production builds — see the
 * popular-creator-panel harness page for the full rationale.
 */
export default function PayFlatRateHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="max-w-2xl mx-auto p-6 space-y-10">
      <h1 className="text-lg font-semibold text-themed">
        Harness: PayStructureForm — flat-rate lane
      </h1>

      <section className="space-y-2" data-testid="harness-flat-rate-off">
        <h2 className="text-xs uppercase tracking-wider text-themed/50">
          Flat rate OFF (default)
        </h2>
        <div className="surface-card rounded-xl p-4">
          <PayStructureForm
            initial={FLAT_RATE_OFF}
            saving={false}
            onSubmit={() => {}}
          />
        </div>
      </section>

      <section className="space-y-2" data-testid="harness-flat-rate-on">
        <h2 className="text-xs uppercase tracking-wider text-themed/50">
          Flat rate ON, editable ($150)
        </h2>
        <div className="surface-card rounded-xl p-4">
          <PayStructureForm
            initial={FLAT_RATE_ON}
            saving={false}
            onSubmit={() => {}}
          />
        </div>
      </section>

      <section className="space-y-2" data-testid="harness-flat-rate-locked">
        <h2 className="text-xs uppercase tracking-wider text-themed/50">
          Flat rate ON, LOCKED (join-wizard replica — &quot;Set by the
          campaign&quot;)
        </h2>
        <div className="surface-card rounded-xl p-4">
          <PayStructureForm
            initial={FLAT_RATE_LOCKED}
            saving={false}
            onSubmit={() => {}}
            lockedLanes={["flatRate"]}
          />
        </div>
      </section>
    </div>
  );
}
