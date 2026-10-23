import { notFound } from "next/navigation";
import { YOUTUBE_DIRECT_PROMPT_ACCOUNTS } from "@/e2e/visual/fixtures/youtube-direct-reconnect";
import { YouTubeDirectReconnectStates } from "@/e2e/visual/harness-components/YouTubeDirectReconnectStates";

/**
 * Visual-verification harness — the YouTube "own daily limit" reconnect prompt.
 * See `e2e/visual/README.md`.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 * It ships a stubbed fixture payload only, never a live query.
 */
export default function YouTubeDirectReconnectHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: YouTube reconnect onto Ripple&apos;s own limit
          </h1>
          <p className="text-xs text-themed/50 mt-1">
            One Post for Me channel that hit the shared limit (flagged) and one
            already on YOUTUBE_DIRECT (not flagged). One row, one Reconnect
            control: beside the X from sm up, under the text below sm. Judge the
            wrap at 390px.
          </p>
        </div>
        <YouTubeDirectReconnectStates accounts={YOUTUBE_DIRECT_PROMPT_ACCOUNTS} />
      </div>
    </div>
  );
}
