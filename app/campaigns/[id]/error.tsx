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
      <div className="w-full max-w-md border border-[var(--border-strong)] bg-[var(--surface)] p-8 text-center outline outline-1 outline-offset-[5px] outline-[var(--hairline)]">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border border-[var(--color-danger)] text-[var(--color-danger)]">
          <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
          </svg>
        </div>
        <h2 className="mb-2 text-heading-3 text-themed">
          {chunk ? "A new version is available" : "Something went wrong"}
        </h2>
        <p className="mb-6 text-body text-themed-muted">
          {chunk
            ? "The app was updated in the background. Reload to get the latest version."
            : "This glitch was reported to us automatically. There's nothing you need to do. Try again, or head back to your campaigns."}
        </p>
        <div className="flex flex-col sm:flex-row justify-center gap-3">
          {/* The canonical button pair (app/globals.css), same as the other five
              error cards. This used to hand-roll the accent-fill button and
              hardcode `hover:border-[#7C96FF]` — a raw hex that is the Night
              value of --link, so the hover edge was wrong in Day. */}
          <button
            onClick={chunk ? () => window.location.reload() : reset}
            className="glass-button-primary w-full sm:w-auto min-h-11 h-auto py-2 px-6 text-body-sm font-semibold"
          >
            {chunk ? "Reload" : "Try Again"}
          </button>
          <button
            onClick={() => (window.location.href = "/campaigns")}
            className="glass-button w-full sm:w-auto min-h-11 h-auto py-2 px-6 text-body-sm font-medium text-themed"
          >
            Back to Campaigns
          </button>
        </div>
      </div>
    </div>
  );
}
