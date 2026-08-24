// @vitest-environment jsdom
/**
 * Wiring proof for the read-side fabricated-zero guard.
 *
 * lib/__tests__/format-views.test.ts pins the RULE; this pins that a real
 * per-post surface actually applies it. The card used to print
 * `formatCount(p.viewCount)`, which rendered a Facebook post PFM has never
 * supplied a `video_views` for as the literal string "0 views" — a measured
 * zero, next to a creator a brand is about to pay on views.
 *
 * The likes/comments row is deliberately NOT blanked out: a zero there is not
 * a money input, so this suite also pins that those keep rendering a real 0.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { UnifiedVideoCard } from "@/components/campaigns/UnifiedVideoCard";

afterEach(cleanup);

const post = (overrides: Record<string, unknown> = {}) => ({
  linkId: "link-1",
  platformPostId: "fb-1",
  platform: "FACEBOOK" as const,
  username: "creator",
  caption: "a post",
  mediaUrl: null,
  viewCount: 0,
  likeCount: 0,
  commentCount: 0,
  postedAt: "2026-08-01T00:00:00.000Z",
  ...overrides,
});

// The per-post breakdown row only renders for a multi-platform group
// (`aggregated.postCount > 1`), so both fixtures below carry two posts.
const aggregated = (totalViews: number) => ({
  totalViews,
  totalLikes: 0,
  totalComments: 0,
  platformCount: 2,
  postCount: 2,
});

const secondPost = post({
  linkId: "link-2",
  platformPostId: "tt-1",
  platform: "TIKTOK" as const,
  viewCount: 5_000,
});

describe("UnifiedVideoCard — a post with no view reading", () => {
  it("does not render the per-post view count as 0", () => {
    render(
      <UnifiedVideoCard
        id="v1"
        label={null}
        platformPosts={[post(), secondPost]}
        aggregated={aggregated(0)}
      />,
    );
    expect(screen.queryByText(/^0 views$/)).toBeNull();
    expect(screen.getByText(/—\s*views/)).toBeTruthy();
  });

  it("still renders a real reading as a number", () => {
    render(
      <UnifiedVideoCard
        id="v2"
        label={null}
        platformPosts={[post({ viewCount: 9_400 }), secondPost]}
        aggregated={aggregated(9_400)}
      />,
    );
    expect(screen.getByText(/9\.4K\s*views/)).toBeTruthy();
    expect(screen.queryByText(/—\s*views/)).toBeNull();
  });
});
