"use client";

/**
 * Segment-level error boundary for /posts/create (hardening #57).
 *
 * The Auto Poster composer is a heavily interactive client page (drafts,
 * scheduling, animated tab state via framer-motion) with no boundary of its
 * own before this fix, so a render throw fell all the way to the app-root
 * boundary. Mirrors app/error.tsx's UI/telemetry exactly (consistency over
 * novelty, per FIX_TASKS.md #57) — /posts/create is already the top of this
 * flow (see app/posts/page.tsx, which redirects here), so "Go to Dashboard"
 * is the same sensible destination the root boundary already used.
 *
 * No chart/recharts usage on this page, so no chart-specific boundary
 * question applies here.
 */
import { useEffect } from "react";
import { reportClientError } from "@/lib/client-report";
import { isChunkLoadError } from "@/lib/alerts/client-noise";

export default function PostsCreateError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[error-boundary:posts-create]", error);
    reportClientError("route-error", error);
  }, [error]);

  const chunk = isChunkLoadError(error.name, error.message);

  return (
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      {/* V2.1 tokens + the frame, identical to app/error.tsx and the three
          other segment boundaries — one error card, six routes. */}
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
            : "This glitch was reported to us automatically — there's nothing you need to do. Try again, or head back to your dashboard."}
        </p>
        <div className="flex justify-center gap-3">
          <button
            onClick={chunk ? () => window.location.reload() : reset}
            className="glass-button-primary h-9 px-6 text-body-sm font-semibold"
          >
            {chunk ? "Reload" : "Try Again"}
          </button>
          <button
            onClick={() => (window.location.href = "/dashboard")}
            className="glass-button h-9 px-6 text-body-sm font-medium text-themed"
          >
            Go to Dashboard
          </button>
        </div>
      </div>
    </div>
  );
}
