"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/client-report";
import { isChunkLoadError } from "@/lib/alerts/client-noise";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[error-boundary]", error);
    // Automatic capture — this React render crash is reported to the alerts
    // subsystem so the user never has to file a bug (deduped + noise-filtered
    // inside reportClientError).
    reportClientError("route-error", error);
  }, [error]);

  // A stale-deploy chunk-load failure needs a hard reload, not a soft reset.
  const chunk = isChunkLoadError(error.name, error.message);

  // 2026-08-09: the non-chunk copy used to end "there's nothing you need to
  // do". It reached a creator who was blocked mid-task on /posts/create
  // ("it won't allow me to schedule/post it") and told them to sit tight. This
  // card only ever appears when the user IS stuck, so it now says the two true
  // things instead: their saved work is safe, and this needs an action from
  // them. Kept verbatim-identical to app/posts/create/error.tsx and
  // app/global-error.tsx, which is the standing rule for these three.
  return (
    // V2.1 tokens. This is the boundary the owner screenshotted: a `bg-blue-600`
    // "Try Again" (old palette) sat next to a correctly-outlined secondary — a
    // half-migrated pair. Both buttons are now the app's canonical
    // glass-button-primary / glass-button classes (app/globals.css), which is
    // exactly what the four already-migrated segment boundaries use, so all six
    // error cards read as one product. Raw <button>s rather than ui/Button on
    // purpose — an error boundary can render outside the providers ui/Button
    // consumes.
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      {/* The frame (visual spec § Space, edge, depth): a load-bearing 1px
          border plus a second hairline at outline-offset, like a technical
          drawing's registration frame. No blur, no plate shadow, radius 0. */}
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
            : "We've logged this automatically. Your saved work is safe, but this page won't work until it clears, so please try again. If it keeps happening, reload the page or head back to your dashboard."}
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
