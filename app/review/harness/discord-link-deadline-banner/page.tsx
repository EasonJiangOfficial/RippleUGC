import { notFound } from "next/navigation";
import {
  DiscordDeadlineLinked,
  DiscordDeadlineStacked,
  DiscordDeadlineUnlinked,
} from "@/e2e/visual/harness-components/DiscordLinkDeadlineBannerStates";

/**
 * Visual-verification harness for the Discord link-deadline row.
 * See `e2e/visual/README.md`.
 *
 * ONE STATE PER PAGE LOAD, selected by `?state=`: each state replaces the
 * global `window.fetch`, so two mounted together would answer for each other.
 *
 * Gated out of production builds: only renders under `next dev`.
 */
const STATES = {
  unlinked: {
    title: "Unlinked creator (the row shows)",
    note: "Deadline copy plus the Connect Discord button into the link route.",
    render: () => <DiscordDeadlineUnlinked />,
  },
  linked: {
    title: "Linked creator (nothing renders)",
    note: "The page below this line should be empty.",
    render: () => <DiscordDeadlineLinked />,
  },
  stacked: {
    title: "Stacked under two other live rows",
    note: "Posting paused, V2 launch, then this row last.",
    render: () => <DiscordDeadlineStacked />,
  },
} as const;

type StateKey = keyof typeof STATES;

export default async function DiscordLinkDeadlineBannerHarness({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const requested = (await searchParams).state;
  const key: StateKey =
    requested && requested in STATES ? (requested as StateKey) : "unlinked";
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
