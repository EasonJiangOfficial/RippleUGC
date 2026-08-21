import { notFound } from "next/navigation";
import { HEALTHY_ACCOUNTS } from "@/e2e/visual/fixtures/outstand-reconnect";
import { OutstandReconnectStates } from "@/e2e/visual/harness-components/OutstandReconnectStates";

/**
 * Visual-verification harness — the banner ABSENT, for a creator with no
 * Outstand history. The negative half of the proof: retiring a provider must
 * not start showing a notice to everyone else.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 */
export default function OutstandReconnectBannerAbsentHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: Outstand retired — banner ABSENT
          </h1>
          <p className="text-xs text-themed/50 mt-1">
            One healthy Post for Me account and nothing else. The dashed frame
            below must be EMPTY. Anything inside it is a regression.
          </p>
        </div>
        <OutstandReconnectStates accounts={HEALTHY_ACCOUNTS} />
      </div>
    </div>
  );
}
