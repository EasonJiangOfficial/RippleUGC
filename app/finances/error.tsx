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
      {/* The frame (visual spec § Space, edge, depth): a full 1px load-bearing
          border plus a second hairline at outline-offset 5px, like a technical
          drawing's registration frame. No blur, no plate shadow. */}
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
            onClick={() => (window.location.href = "/dashboard")}
            className="glass-button w-full sm:w-auto min-h-11 h-auto py-2 px-6 text-body-sm font-medium text-themed"
          >
            Go to Dashboard
          </button>
        </div>
      </div>
    </div>
  );
}
