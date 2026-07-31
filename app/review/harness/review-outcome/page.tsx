"use client";

import { notFound } from "next/navigation";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { ReviewOutcomeStates } from "@/e2e/visual/harness-components/ReviewOutcomeStates";

/**
 * Visual-verification harness — the review OUTCOME loop on the Auto Poster
 * slide-out: denied status, reviewer feedback in the warning tone, the Accepted
 * tag, and the resubmit affordance. See `e2e/visual/README.md`.
 *
 * `?state=` selects the surface: `denied` (default), `denied-draft` (the
 * TARGET-LESS row the owner reported, which takes the COMPOSE branch),
 * `denied-no-note`, `denied-same-video` / `denied-same-video-draft` (the video
 * has NOT been replaced, so the resubmit is disabled with the reason on
 * screen), `accepted`, `accepted-no-note`, and `no-decision` (an ordinary
 * SCHEDULED post, which must render NOTHING — the #1173 case).
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It renders the REAL component against a stubbed `fetch` — never a
 * live query, never the (production) database, and the resubmit PATCH is
 * stubbed so a capture can never move a real post.
 */
function Inner() {
  const state = useSearchParams().get("state") ?? "denied";
  return <ReviewOutcomeStates state={state} />;
}

export default function ReviewOutcomeHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
