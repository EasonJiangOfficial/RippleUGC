"use client";

/**
 * Segment-level error boundary for /campaigns/[id] (hardening #57).
 *
 * The campaign detail page mounts PostCard grids, the scheduled-posts
 * pagination, inspiration section, and CampaignStatsCard's recharts block —
 * all client-rendered from fetched data. A throw anywhere in that tree used
 * to fall through to the app-root boundary (blanking the surrounding chrome
 * too). This mirrors app/error.tsx's UI/telemetry (consistency over
 * novelty, per FIX_TASKS.md #57) with one contextual change: the secondary
 * action returns to the campaigns list (/posts/create?tab=campaigns — see
 * app/campaigns/page.tsx, campaigns now live as a tab there) instead of the
 * generic dashboard, since that's the actual "back" a user landed on this
 * page from.
 *
 * No separate chart-level boundary for CampaignStatsCard's recharts usage:
 * a chart render throw is still caught here, and a finer boundary would
 * require a new component under components/** (out of scope — owned paths
 * are error.tsx files under app/** only).
 */
import { useEffect } from "react";
import { reportClientError } from "@/lib/client-report";
import { isChunkLoadError } from "@/lib/alerts/client-noise";

export default function CampaignDetailError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[error-boundary:campaign-detail]", error);
    reportClientError("route-error", error);
  }, [error]);

  const chunk = isChunkLoadError(error.name, error.message);

  return (
    // V2.1: the frame — a load-bearing 1px border plus a second hairline at
    // outline-offset, like a technical drawing's registration frame. No blur,
    // no offset plate, radius 0. Status colour is the danger TOKEN, so it
    // stays legible in both Day and Night instead of the old raw red pairing.
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      <div className="w-full max-w-md border border-[var(--border-strong)] bg-[var(--surface)] p-8 text-center outline outline-1 -outline-offset-[6px] outline-[var(--hairline)]">
        <svg
          className="mx-auto mb-4 h-6 w-6 text-[var(--color-danger)]"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={1.5}
          aria-hidden="true"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
        </svg>
        <h2 className="mb-2 text-heading-3 text-themed">
          {chunk ? "A new version is available" : "Something went wrong"}
        </h2>
        <p className="mb-6 text-body text-themed-muted">
          {chunk
            ? "The app was updated in the background. Reload to get the latest version."
            : "This glitch was reported to us automatically — there's nothing you need to do. Try again, or head back to your campaigns."}
        </p>
        <div className="flex justify-center gap-3">
          <button
            onClick={chunk ? () => window.location.reload() : reset}
            className="inline-flex h-9 items-center border border-[var(--accent-fill-border)] bg-[var(--accent-fill)] px-6 text-body-sm font-medium text-[var(--accent-fill-label)] transition-colors duration-state ease-state hover:border-[#7C96FF]"
          >
            {chunk ? "Reload" : "Try Again"}
          </button>
          <button
            onClick={() => (window.location.href = "/campaigns")}
            className="inline-flex h-9 items-center border border-[var(--border-strong)] px-6 text-body-sm font-medium text-themed-muted transition-colors duration-state ease-state hover:text-themed"
          >
            Back to Campaigns
          </button>
        </div>
      </div>
    </div>
  );
}
