import { notFound } from "next/navigation";
import {
  DiscordRejoinA,
  DiscordRejoinB,
  DiscordRejoinC,
  DiscordRejoinD,
  DiscordRejoinMember,
  DiscordRejoinStacked,
} from "@/e2e/visual/harness-components/DiscordRejoinBannerStates";

/**
 * Visual-verification harness for the Discord rejoin row (variants A to D).
 * See `e2e/visual/README.md`.
 *
 * ONE STATE PER PAGE LOAD, selected by `?state=`: each state replaces the
 * global `window.fetch`, so two mounted together would answer for each other.
 *
 * Gated out of production builds: only renders under `next dev`.
 */
const STATES = {
  a: {
    title: "A: linked, paid plan, not in the server",
    note: "Reconnect Discord into the link route.",
    render: () => <DiscordRejoinA />,
  },
  b: {
    title: "B: never connected, deadline passed, paid plan",
    note: "Connect Discord into the link route.",
    render: () => <DiscordRejoinB />,
  },
  c: {
    title: "C: linked, free tier",
    note: "See plans; upgrade first, then reconnect.",
    render: () => <DiscordRejoinC />,
  },
  d: {
    title: "D: never connected, deadline passed, free tier",
    note: "See plans; upgrade first, then connect.",
    render: () => <DiscordRejoinD />,
  },
  member: {
    title: "In the server (nothing renders)",
    note: "The page below this line should be empty.",
    render: () => <DiscordRejoinMember />,
  },
  stacked: {
    title: "Stacked under two other live rows",
    note: "Posting paused, V2 launch, then this row last.",
    render: () => <DiscordRejoinStacked />,
  },
} as const;

type StateKey = keyof typeof STATES;

export default async function DiscordRejoinBannerHarness({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const requested = (await searchParams).state;
  const key: StateKey = requested && requested in STATES ? (requested as StateKey) : "a";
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
