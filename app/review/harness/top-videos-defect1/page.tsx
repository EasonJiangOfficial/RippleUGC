import { notFound } from "next/navigation";
import { BrandTopVideosDefect1States } from "@/e2e/visual/harness-components/BrandTopVideosDefect1States";

/**
 * Visual-verification harness — BrandTopVideosSection, defect-1 regression
 * (Grok PR #1156-#1160 review: the Top Videos card silently blanked itself
 * on an unrelated parent re-render). See `e2e/visual/README.md` for how this
 * is captured and BrandTopVideosDefect1States for the fixture + interaction.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders
 * under `next dev`. Renders the REAL component against a stubbed
 * `fetchTopVideos` — never a live query, never the (production) database.
 */
export default function TopVideosDefect1HarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <BrandTopVideosDefect1States />;
}
