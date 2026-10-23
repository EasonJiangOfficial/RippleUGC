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
    // The canonical V2.1 error card, identical to app/error.tsx and
    // app/finances/error.tsx: the frame (a load-bearing 1px border plus a
    // second hairline at outline-offset, like a technical drawing's
    // registration frame — no blur, no plate shadow) and the canonical
    // glass-button-primary / glass-button pair from app/globals.css. Raw
    // <button>s rather than ui/Button on purpose — an error boundary can render
    // outside the providers ui/Button consumes.
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      <div className="w-full max-w-md border border-[var(--border-strong)] bg-[var(--surface)] p-8 text-center outline outline-1 outline-offset-[5px] outline-[var(--hairline)]">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border border-[var(--color-danger)] text-[var(--color-danger)]">
          <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
          </svg>
        </div>
        <h2 className="mb-2 text-heading-3 text-themed">
          {chunk ? "A new version is available" : "Something went wrong"}
        </h2>
        <p className="mb-6 text-body text-themed-muted">
          {chunk
            ? "The app was updated in the background. Reload to get the latest version."
            : "This glitch was reported to us automatically. There's nothing you need to do. Try again, or head back to your dashboard."}
        </p>
        <div className="flex flex-col sm:flex-row justify-center gap-3">
          <button
            onClick={chunk ? () => window.location.reload() : reset}
            className="glass-button-primary w-full sm:w-auto min-h-11 h-auto py-2 px-6 text-body-sm font-semibold"
          >
            {chunk ? "Reload" : "Try Again"}
          </button>
          <button
            onClick={() => (window.location.href = "/brand/dashboard")}
            className="glass-button w-full sm:w-auto min-h-11 h-auto py-2 px-6 text-body-sm font-medium text-themed"
          >
            Go to Dashboard
          </button>
        </div>
      </div>
    </div>
  );
}
