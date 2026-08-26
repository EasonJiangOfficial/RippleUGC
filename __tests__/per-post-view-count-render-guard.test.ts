/**
 * Every PER-POST view count must render through `formatViewCount`.
 *
 * `PlatformPost.viewCount` is `Int @default(0)` with no null state, so "no
 * provider reading ever landed" and "genuinely measured zero" are the same
 * stored value. `lib/format-views.ts` is the ONE definition of the read rule:
 * a non-positive count renders as an em dash, never the digit 0. Measured on
 * production 2026-08-25, 2029 of 25912 rows sit in that state (Instagram 418,
 * TikTok 359, YouTube 797, Facebook 455) — and ZERO rows carry a stamped
 * genuine zero, so every 0 these surfaces printed was fabricated.
 *
 * PR #1483 converted the first batch and PR #1528 three more, but each pass
 * found its sites by hand and each missed siblings. This guard replaces the
 * hand list: it pins the exact render expressions, so the next surface that
 * hand-writes `fmtCompact(video.views)` is caught by a failing test rather
 * than by an audit months later.
 *
 * SCOPE — the helper's own docstring rules a dash out on an AGGREGATE, where it
 * would hide data rather than reveal its absence. The sites below are all ONE
 * post's / one target's reading. Known-deliberate aggregate render sites
 * (app/finances/page.tsx totals, PostCard, RecentPostsCompact, every
 * `totalViews`/`avgViews` rollup) are NOT listed and must stay raw.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();

/**
 * [file, the view expression, the raw formatter it used to be wrapped in].
 * The third entry is what the defect looked like — asserting its ABSENCE is
 * what makes this test fail on the unfixed tree instead of merely passing.
 */
const PER_POST_VIEW_RENDERS: ReadonlyArray<readonly [string, string, string]> = [
  // Top videos rail — creator, brand, and community dashboards + creator detail.
  ["app/brand/dashboard/BrandTopVideosSection.tsx", "video.views", "fmtCompact"],
  // Latest posts rail — same four pages.
  ["app/brand/dashboard/LatestPostsSection.tsx", "post.views", "fmtCompact"],
  // Community dashboard content section.
  ["app/community/dashboard/charts/ContentSection.tsx", "video.views", "fmtCompact"],
  // PUBLIC portfolio video tiles — a brand-facing sales document.
  ["components/marketplace/CreatorProfileView.tsx", "video.views", "fmtCompact"],
  // Per-video rows on the campaign leaderboard (its creator ROLLUPS stay raw).
  ["components/campaigns/CampaignLeaderboard.tsx", "entry.views", "fmtViews"],
  ["components/campaigns/CampaignCreatorLeaderboard.tsx", "video.views", "fmtNum"],
  ["app/community-view/[communityId]/MemberLeaderboardClient.tsx", "video.views", "fmtNum"],
  ["components/charts/CreatorCadenceSection.tsx", "v.views", "fmtNum"],
  // Sapient video picker — `viewCount` is a MAX over the group, i.e. one post.
  ["components/sapient/VideoFeedback.tsx", "v.viewCount", "toLocaleString"],
];

describe("per-post view counts render through formatViewCount", () => {
  for (const [file, expr, rawFormatter] of PER_POST_VIEW_RENDERS) {
    it(`${file} — ${expr}`, () => {
      const src = readFileSync(join(ROOT, file), "utf8");

      expect(src, `${file} must import the shared read rule`).toContain(
        'from "@/lib/format-views"',
      );
      expect(src).toContain("formatViewCount");
      expect(
        src,
        `${file} must render ${expr} through formatViewCount`,
      ).toContain(`formatViewCount(${expr})`);

      // The defect shape: the same per-post value through a raw formatter,
      // which prints a confident "0" for a reading that never landed.
      const raw =
        rawFormatter === "toLocaleString"
          ? `${expr}.toLocaleString()`
          : `${rawFormatter}(${expr})`;
      expect(src, `${file} still renders ${raw}`).not.toContain(raw);
    });
  }
});
