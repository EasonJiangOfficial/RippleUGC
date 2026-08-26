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
      <div className="max-w-md w-full rounded-xl border border-themed bg-[var(--surface)] p-6 text-center">
        <div className="mx-auto mb-4 flex h-9 w-9 items-center justify-center rounded-md bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)]">
          <svg className="h-4 w-4 text-[var(--color-danger)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
          </svg>
        </div>
        <h2 className="text-base font-medium text-themed mb-1.5">
          {chunk ? "A new version is available" : "Something went wrong"}
        </h2>
        <p className="text-[13px] leading-relaxed text-themed-muted mb-5">
          {chunk
            ? "The app was updated in the background. Reload to get the latest version."
            : "We've logged this automatically. Your scheduled posts and UGC deals are safe, but this page won't work until it clears, so please try again. If it keeps happening, reload the page or head back to your dashboard."}
        </p>
        <div className="flex gap-2 justify-center">
          <button
            onClick={chunk ? () => window.location.reload() : reset}
            className="min-h-11 sm:min-h-0 rounded-md bg-[var(--color-primary)] px-3 py-2 text-[13px] font-medium text-[var(--color-primary-foreground)] transition-colors hover:bg-[var(--color-primary-hover)]"
          >
            {chunk ? "Reload" : "Try Again"}
          </button>
          <button
            onClick={() => (window.location.href = "/dashboard")}
            className="min-h-11 sm:min-h-0 rounded-md border border-themed px-3 py-2 text-[13px] font-medium text-themed-body transition-colors hover:bg-[var(--surface-hover)]"
          >
            Go to Dashboard
          </button>
        </div>
      </div>
    </div>
  );
}
