"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/client-report";
import { isChunkLoadError } from "@/lib/alerts/client-noise";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Root-level render crash — reported automatically to the alerts subsystem
    // (deduped + noise-filtered inside reportClientError).
    reportClientError("render", error);
  }, [error]);

  const chunk = isChunkLoadError(error.name, error.message);

  // 2026-08-09: dropped "there's nothing you need to do" — see app/error.tsx.
  // This boundary in particular is NOT hypothetical for a working creator:
  // `ToastWrapper` is mounted by AppLayout, a sibling of the routed children,
  // so anything a toast throws during render skips every segment boundary and
  // lands HERE with the whole app replaced. That is exactly how a rejected
  // /posts/create save white-screened a creator.
  return (
    // `global-error` REPLACES the root layout, so it owns its own <html>/<body>
    // and nothing here inherits app/layout.tsx's theme class. The `light` class
    // is set explicitly for the same reason app/layout.tsx sets it: without it
    // the V2.1 tokens still resolve (they are defined on `:root` too), but the
    // theme is then implicit rather than declared. Day is the correct fallback —
    // this renders after a root crash, where no theme preference is readable.
    // Tailwind's output IS app/globals.css, so if any utility class below has an
    // effect at all, the tokens and .glass-button-* classes are loaded with it.
    <html className="light">
      <body className="flex min-h-screen items-center justify-center bg-[var(--background)] p-6">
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
              : "We've logged this automatically. Your saved work is safe — but the app won't work until it clears, so please try again, then reload the page if that doesn't help."}
          </p>
          <button
            onClick={chunk ? () => window.location.reload() : reset}
            className="glass-button-primary h-9 px-6 text-body-sm font-semibold"
          >
            {chunk ? "Reload" : "Try Again"}
          </button>
        </div>
      </body>
    </html>
  );
}
