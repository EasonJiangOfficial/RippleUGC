import { notFound } from "next/navigation";
import { OUTSTAND_ACCOUNTS } from "@/e2e/visual/fixtures/outstand-reconnect";
import { OutstandReconnectStates } from "@/e2e/visual/harness-components/OutstandReconnectStates";

/**
 * Visual-verification harness — the banner PRESENT, for a creator holding
 * retired OUTSTAND rows. See `e2e/visual/README.md`.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 * It ships a stubbed fixture payload only, never a live query.
 */
export default function OutstandReconnectBannerHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: Outstand retired — banner PRESENT
          </h1>
          <p className="text-xs text-themed/50 mt-1">
            Two retired OUTSTAND rows plus one healthy Post for Me row. The
            banner must name only the two retired platforms, must not say
            posting is down, and must carry the reassurance sentence. Judge the
            wrap of the longer body copy at 390px.
          </p>
        </div>
        <OutstandReconnectStates accounts={OUTSTAND_ACCOUNTS} />
      </div>
    </div>
  );
}
