"use client";

import { notFound, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { PostDetailReviewOutcome } from "@/e2e/visual/harness-components/PostDetailReviewOutcome";

/**
 * Visual-verification harness — the REVIEW OUTCOME on the post detail page
 * (`app/posts/[id]/page.tsx`), the screen in the owner's 2026-07-30 screenshot.
 * The `[id]` segment mirrors the real route so the page's own `useParams()`
 * resolves against the fixture id baked into the harness component.
 *
 * `?state=` selects the surface: `denied` (default), `accepted`, and
 * `no-decision` (an ordinary SCHEDULED post — the panel must render NOTHING).
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this route only exists under
 * `next dev`.
 */
function Inner() {
  const state = useSearchParams().get("state") ?? "denied";
  return <PostDetailReviewOutcome state={state} />;
}

export default function PostDetailReviewOutcomeHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
