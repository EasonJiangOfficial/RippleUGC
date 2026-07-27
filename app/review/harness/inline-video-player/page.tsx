import { notFound } from "next/navigation";
import { HARNESS_PLAYER_CASES } from "@/e2e/visual/fixtures/inline-video-player";
import { InlineVideoPlayerStates } from "@/e2e/visual/harness-components/InlineVideoPlayerStates";

/**
 * Visual-verification harness — InlineVideoPlayer loading/terminal shells.
 * See `e2e/visual/README.md` for how this is captured and why it exists.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It ships stubbed fixture data only — never a live query, and the
 * probe `fetch` is stubbed in the browser so nothing reaches the play route.
 */
export default function InlineVideoPlayerHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: InlineVideoPlayer states
          </h1>
          <p className="text-xs text-themed/50 mt-1">
            The real component, driven by a stubbed probe. Each box reproduces
            VideoPreviewSlideout&apos;s wrapper verbatim (
            <code>aspect-[9/16]</code> on black), so wrapping and truncation
            match the real slide-out. The <em>preparing</em> copy is the one
            that changed: it no longer claims &quot;this only happens
            once&quot;, and the replacement is longer — mobile wrapping is the
            thing to judge here.
          </p>
        </div>
        <InlineVideoPlayerStates cases={HARNESS_PLAYER_CASES} />
      </div>
    </div>
  );
}
