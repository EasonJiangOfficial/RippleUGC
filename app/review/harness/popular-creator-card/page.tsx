import { notFound } from "next/navigation";
import { PopularCreatorCard } from "@/components/inspiration/PopularCreatorCard";
import {
  HARNESS_RESOLVED_INSTAGRAM_CREATOR,
  HARNESS_RESOLVED_TIKTOK_CREATOR,
  HARNESS_UNRESOLVED_PLACEHOLDER_CREATOR,
} from "@/e2e/visual/fixtures/popular-creator-cards";

/**
 * Visual-verification harness — PopularCreatorCard's `ref:` placeholder-
 * creator fix (2026-07-26). See `e2e/visual/README.md` for how this is
 * captured and why it exists.
 *
 * `PopularCreatorCard` is props-in/callback-out, so this page imports the
 * REAL component directly (no structural copy — see the README's "Adding a
 * new surface" step 2) and renders it in the SAME 3-column grid
 * `PopularCreatorsSection.tsx` uses, so the side-by-side comparison between a
 * normal resolved card and the unresolved placeholder card is judgeable at
 * the real layout width.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It ships stubbed fixture data only — never a live query.
 */
export default function PopularCreatorCardHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: PopularCreatorCard — ref: placeholder-creator fix
          </h1>
          <p className="text-xs text-themed/50 mt-1">
            Left: a normal resolved creator (displayName, avatar, follower
            count, 3 thumbnails) — must render EXACTLY as before, with a
            profile link, the external-link icon, and an @handle line. Middle:
            an UNRESOLVED `ref:` placeholder creator mirroring production
            exactly — must render with no profile link, no external-link
            icon, &quot;Unknown creator&quot; instead of the raw placeholder
            key, and no @handle line, while still showing its video
            thumbnail. Right: a resolved TikTok creator, confirming the fix is
            platform-generic. See the fixture file&apos;s doc comment for a
            known, orthogonal limitation around video-thumbnail rendering in
            this unauthenticated harness.
          </p>
        </div>
        <div
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
          data-testid="harness-popular-creator-cards"
        >
          <PopularCreatorCard creator={HARNESS_RESOLVED_INSTAGRAM_CREATOR} />
          <PopularCreatorCard creator={HARNESS_UNRESOLVED_PLACEHOLDER_CREATOR} />
          <PopularCreatorCard creator={HARNESS_RESOLVED_TIKTOK_CREATOR} />
        </div>
      </div>
    </div>
  );
}
