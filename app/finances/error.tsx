"use client";

/**
 * Segment-level error boundary for /finances (hardening #57).
 *
 * /finances renders a client-side earnings chart (recharts, via
 * lib/finances/*) and bulk-selection/payment-control UI fed by
 * fetch-then-render state. A render throw anywhere in that tree used to
 * blank the whole page — Next.js only stops the bleeding at the nearest
 * `error.tsx`, and this segment had none (only the app-root one), which
 * still worked but discarded any finances-specific recovery. This file
 * mirrors app/error.tsx's UI/telemetry exactly (see FIX_TASKS.md #57 —
 * consistency over novelty) and only swaps the secondary action for a
 * finances-relevant destination.
 *
 * No separate chart-level boundary: recharts failures inside this segment
 * are still React render throws, so this boundary already catches them.
 * A finer-grained per-chart boundary would need a new component under
 * components/**, which is out of scope for this fix (owned paths are
 * error.tsx files under app/** only) and isn't warranted — losing the whole
 * page to a chart glitch is the bug; losing the whole /finances segment to
 * one is an acceptable, already-scoped blast radius.
 */
import { useEffect } from "react";
import { reportClientError } from "@/lib/client-report";
import { isChunkLoadError } from "@/lib/alerts/client-noise";

export default function FinancesError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[error-boundary:finances]", error);
    reportClientError("route-error", error);
  }, [error]);

  const chunk = isChunkLoadError(error.name, error.message);

  return (
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      <div className="max-w-md w-full rounded-2xl border border-red-200 dark:border-red-900/50 bg-white dark:bg-gray-900 p-8 text-center shadow-lg">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-red-100 dark:bg-red-900/30">
          <svg className="h-6 w-6 text-red-600 dark:text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
          </svg>
        </div>
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">
          {chunk ? "A new version is available" : "Something went wrong"}
        </h2>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">
          {chunk
            ? "The app was updated in the background. Reload to get the latest version."
            : "This glitch was reported to us automatically — there's nothing you need to do. Try again, or head back to your dashboard."}
        </p>
        <div className="flex gap-3 justify-center">
          <button
            onClick={chunk ? () => window.location.reload() : reset}
            className="rounded-xl bg-blue-600 px-6 py-2.5 text-sm font-medium text-white hover:bg-blue-700 transition-colors"
          >
            {chunk ? "Reload" : "Try Again"}
          </button>
          <button
            onClick={() => (window.location.href = "/dashboard")}
            className="rounded-xl border border-gray-200 dark:border-gray-700 px-6 py-2.5 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
          >
            Go to Dashboard
          </button>
        </div>
      </div>
    </div>
  );
}
