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
 *
 * ── 2026-08-09: the copy stopped lying ──────────────────────────────────────
 * It used to read "there's nothing you need to do". A creator (`.rac`) saw
 * this card after a rejected schedule and reported "it won't allow me to
 * schedule/post it" — they were BLOCKED, mid-task, and the page told them to
 * relax. The three boundaries in this page's escalation chain (this one,
 * app/error.tsx, app/global-error.tsx) now say the two things that are
 * actually true and useful: their saved work is safe, and this will not clear
 * itself. The `chunk` branch is untouched — "reload to get the latest
 * version" was already honest and already actionable.
 *
 * Most of this page no longer needs to reach here at all: each Auto Poster tab
 * body now sits behind its own `SectionErrorBoundary`, so one broken panel
 * costs that panel instead of the whole surface.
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
            : "We've logged this automatically. Your scheduled posts and campaigns are safe — but this page won't work until it clears, so please try again. If it keeps happening, reload the page or head back to your dashboard."}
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
