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
            : "We've logged this automatically. Your saved work is safe — but this page won't work until it clears, so please try again. If it keeps happening, reload the page or head back to your dashboard."}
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
