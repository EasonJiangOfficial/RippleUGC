"use client";

import { useSearchParams } from "next/navigation";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ErrorBoundaryStates } from "@/e2e/visual/harness-components/ErrorBoundaryStates";

/**
 * Visual-verification harness — the four new segment-level `error.tsx`
 * boundaries (hardening #57: /finances, /campaigns/[id], /posts/create,
 * /brand/payments). See `e2e/visual/README.md`.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. Renders the REAL boundary components with a fake error and a
 * no-op reset — never a live query, and the telemetry beacon they fire is
 * stubbed (see ErrorBoundaryStates) so nothing reaches the production DB.
 *
 * `?variant=normal|chunk` selects the generic-failure copy vs. the
 * ChunkLoadError "new version available" copy.
 */
function Inner() {
  const variant = useSearchParams().get("variant") === "chunk" ? "chunk" : "normal";
  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: segment error boundaries (#57)
          </h1>
          <p className="text-xs text-themed/50 mt-1">
            Each card is the real per-route <code>error.tsx</code>, fed a
            synthetic render-crash Error and a no-op <code>reset</code>.
            Variant: <strong>{variant}</strong>.
          </p>
        </div>
        <ErrorBoundaryStates variant={variant} />
      </div>
    </div>
  );
}

export default function ErrorBoundariesHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
