import { notFound } from "next/navigation";
import {
  V2LaunchNoChannel,
  V2LaunchStacked,
  V2LaunchWithChannel,
} from "@/e2e/visual/harness-components/V2LaunchBannerStates";

/**
 * Visual-verification harness for the "Ripple V2 is now live" announcement
 * row. See `e2e/visual/README.md`.
 *
 * ⚠️ ONE STATE PER PAGE LOAD, selected by `?state=`, and NOT all three stacked
 * down one page. Each state works by replacing `window.fetch` so the real
 * component can read a stubbed GET /api/user/profile, and `window.fetch` is
 * ONE global: three of them mounted together means whichever effect ran last
 * answers for all three. The first capture of this row showed the
 * has-a-channel copy in the no-channel state for exactly that reason, which is
 * a harness that can only ever confirm what you already believe.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 */
const STATES = {
  "no-channel": {
    title: "No private Discord channel (the common case)",
    note: "No provisioned room, so the copy never promises one and the action goes to /support.",
    render: () => <V2LaunchNoChannel />,
  },
  channel: {
    title: "Private Discord channel provisioned",
    note: "Linked, in the guild, swept. A deep link straight into their own room.",
    render: () => <V2LaunchWithChannel />,
  },
  stacked: {
    title: "Stacked under two other live rows",
    note: "Posting paused, platforms degraded, then the announcement last. The tallest stack a creator can reach.",
    render: () => <V2LaunchStacked />,
  },
} as const;

type StateKey = keyof typeof STATES;

export default async function V2LaunchBannerHarness({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const requested = (await searchParams).state;
  const key: StateKey =
    requested && requested in STATES ? (requested as StateKey) : "no-channel";
  const state = STATES[key];

  return (
    <div className="min-h-screen bg-[var(--background)]">
      <div className="px-6 pt-5 pb-3">
        <h1 className="text-sm font-semibold text-themed">{state.title}</h1>
        <p className="mt-1 text-xs text-themed-dim">{state.note}</p>
        <p className="mt-1 text-xs text-themed-dim">
          Other states: {Object.keys(STATES).join(", ")} (append ?state=).
        </p>
      </div>
      {state.render()}
    </div>
  );
}
