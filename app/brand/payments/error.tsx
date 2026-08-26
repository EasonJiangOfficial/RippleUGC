"use client";

/**
 * Segment-level error boundary for /brand/payments (hardening #57).
 *
 * The brand payments page renders payout rows, a bulk-action modal, and
 * client-fetched balance/status state with no boundary of its own before
 * this fix — a throw fell through app/brand/layout.tsx to the app-root
 * boundary. Mirrors app/error.tsx's telemetry and copy exactly (consistency
 * over novelty, per FIX_TASKS.md #57), with one contextual change: the
 * secondary action returns to /brand/dashboard, the brand workspace's own hub,
 * instead of the creator-side /dashboard the root boundary points to (a
 * brand-role session bounces off /dashboard back into /brand/* anyway —
 * see app/brand/layout.tsx's sessionBelongsInCommunity/hasBrandAccess
 * redirect — so sending it straight to /brand/dashboard avoids that
 * round-trip).
 *
 * No chart/recharts usage on this page (payout table + modal only), so no
 * chart-specific boundary question applies here.
 *
 * The raw gray/blue/red Tailwind this used to share with app/error.tsx is gone —
 * it is on the V2.1 tokens now. app/error.tsx, app/global-error.tsx and
 * app/posts/create/error.tsx have since had the same swap applied, so all six
 * error cards are structurally identical and differ only in copy and in where
 * the secondary action goes.
 */
import { useEffect } from "react";
import { reportClientError } from "@/lib/client-report";
import { isChunkLoadError } from "@/lib/alerts/client-noise";

export default function BrandPaymentsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[error-boundary:brand-payments]", error);
    reportClientError("route-error", error);
  }, [error]);

  const chunk = isChunkLoadError(error.name, error.message);

  return (
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      <div className="max-w-md w-full rounded-2xl border border-[var(--color-danger)] border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-white bg-[var(--surface-secondary)] p-8 text-center shadow-lg">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)]">
          <svg className="h-6 w-6 text-[var(--color-danger)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
          </svg>
        </div>
        <h2 className="text-body-sm text-themed-muted dark:text-white mb-2">
          {chunk ? "A new version is available" : "Something went wrong"}
        </h2>
        <p className="text-sm text-themed-muted mb-6">
          {chunk
            ? "The app was updated in the background. Reload to get the latest version."
            : "This glitch was reported to us automatically. There's nothing you need to do. Try again, or head back to your dashboard."}
        </p>
        <div className="flex flex-col sm:flex-row justify-center gap-3">
          {/* The app's canonical button classes (app/globals.css), not a local
              re-skin: they already carry the theme-aware primary foreground.
              Raw <button>s rather than ui/Button on purpose — an error boundary
              can render outside the providers ui/Button consumes. */}
          <button
            onClick={chunk ? () => window.location.reload() : reset}
            className="rounded-md bg-[var(--color-primary)] px-6 py-2.5 text-sm font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] transition-colors"
          >
            {chunk ? "Reload" : "Try Again"}
          </button>
          <button
            onClick={() => (window.location.href = "/brand/dashboard")}
            className="rounded-md border border-themed px-6 py-2.5 text-sm font-medium text-themed-muted text-themed hover:bg-[var(--surface-secondary)] transition-colors"
          >
            Go to Dashboard
          </button>
        </div>
      </div>
    </div>
  );
}
