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
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      <div className="max-w-md w-full rounded-2xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[var(--surface)] p-8 text-center shadow-lg">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)]">
          <svg className="h-6 w-6 text-[var(--color-danger)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
          </svg>
        </div>
        <h2 className="text-lg font-semibold text-[var(--foreground)] mb-2">
          {chunk ? "A new version is available" : "Something went wrong"}
        </h2>
        <p className="text-sm text-[var(--text-muted)] mb-6">
          {chunk
            ? "The app was updated in the background. Reload to get the latest version."
            : "This glitch was reported to us automatically — there's nothing you need to do. Try again, or head back to your campaigns."}
        </p>
        <div className="flex gap-3 justify-center">
          <button
            onClick={chunk ? () => window.location.reload() : reset}
            className="rounded-xl bg-[var(--color-primary)] px-6 py-2.5 text-sm font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] transition-colors"
          >
            {chunk ? "Reload" : "Try Again"}
          </button>
          <button
            onClick={() => (window.location.href = "/campaigns")}
            className="rounded-xl border border-[var(--glass-border)] px-6 py-2.5 text-sm font-medium text-[var(--text-body)] hover:bg-[var(--surface-hover)] transition-colors"
          >
            Back to Campaigns
          </button>
        </div>
      </div>
    </div>
  );
}
