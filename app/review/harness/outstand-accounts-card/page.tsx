import { notFound } from "next/navigation";
import { OUTSTAND_ACCOUNTS } from "@/e2e/visual/fixtures/outstand-reconnect";
import { OutstandReconnectStates } from "@/e2e/visual/harness-components/OutstandReconnectStates";

/**
 * Visual-verification harness — the accounts cards for the same creator.
 * The two retired OUTSTAND rows must show the "Needs Reconnect" badge and a
 * Reconnect button; the healthy Post for Me row must still read Active and
 * offer no Reconnect. One card, one status, one action.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 */
export default function OutstandAccountsCardHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: Outstand retired — accounts cards
          </h1>
          <p className="text-xs text-themed/50 mt-1">
            Retired rows: &quot;Needs Reconnect&quot; badge + Reconnect button,
            never a green Active badge beside it. The Post for Me row is the
            control and must be unchanged.
          </p>
        </div>
        <OutstandReconnectStates accounts={OUTSTAND_ACCOUNTS} showAccountsCard />
      </div>
    </div>
  );
}
