/**
 * Unit tests for lib/community/dashboard/latest-posts.ts — the brand
 * dashboard's newest-first PlatformPost feed.
 *
 * Pins the NEW click-through/heal serializer fields (PR: latest-posts
 * thumbnails + video links):
 *  - `postId` is the PlatformPost ROW id (it keys the lens-scoped thumbnail
 *    self-heal endpoint), distinct from the platform-native platformPostId;
 *  - `permalinkUrl` passes through verbatim and coalesces to null —
 *    getPlatformVideoUrl prefers it for the thumbnail's video link;
 *  - both columns ride the SELECT (lean payload, nothing implicit).
 *
 * Plus the existing serializer coalescing contracts (null counts → 0).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    platformPost: { count: vi.fn(), findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
// Self-heal url keyed by post id; identity-ish stub so assertions stay readable.
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    _type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${id}` : null),
}));

import { aggregateLatestPosts } from "@/lib/community/dashboard/latest-posts";

function row(opts: {
  id: string;
  platformPostId?: string;
  permalinkUrl?: string | null;
  views?: number | null;
  likes?: number | null;
}) {
  return {
    id: opts.id,
    platformPostId: opts.platformPostId ?? `native-${opts.id}`,
    permalinkUrl: opts.permalinkUrl ?? null,
    platform: "INSTAGRAM",
    mediaUrl: "https://cdn/thumb.jpg",
    caption: "cap",
    viewCount: opts.views === undefined ? 100 : opts.views,
    likeCount: opts.likes === undefined ? 5 : opts.likes,
    postedAt: new Date("2026-06-01T00:00:00.000Z"),
    connectedAccount: { username: "alice" },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.platformPost.count.mockResolvedValue(1);
});

describe("aggregateLatestPosts · serializer (click-through/heal fields)", () => {
  it("serializes postId from the ROW id (heal key), separate from platformPostId", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      row({ id: "pp-row-1", platformPostId: "1790000000" }),
    ]);
    const out = await aggregateLatestPosts(["A"], {});
    expect(out.posts[0].postId).toBe("pp-row-1");
    expect(out.posts[0].platformPostId).toBe("1790000000");
  });

  it("passes permalinkUrl through verbatim and coalesces a missing one to null", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      row({
        id: "p1",
        permalinkUrl: "https://www.instagram.com/reel/ABC123/",
      }),
      row({ id: "p2", permalinkUrl: null }),
    ]);
    mocks.prisma.platformPost.count.mockResolvedValue(2);
    const out = await aggregateLatestPosts(["A"], {});
    expect(out.posts[0].permalinkUrl).toBe(
      "https://www.instagram.com/reel/ABC123/",
    );
    expect(out.posts[1].permalinkUrl).toBeNull();
  });

  it("selects id + permalinkUrl from the database (the fields are not derived)", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    mocks.prisma.platformPost.count.mockResolvedValue(0);
    await aggregateLatestPosts(["A"], {});
    const select = mocks.prisma.platformPost.findMany.mock.calls[0][0].select;
    expect(select.id).toBe(true);
    expect(select.permalinkUrl).toBe(true);
  });

  it("coalesces null view/like counts to 0 (existing contract)", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      row({ id: "p1", views: null, likes: null }),
    ]);
    const out = await aggregateLatestPosts(["A"], {});
    expect(out.posts[0].views).toBe(0);
    expect(out.posts[0].likes).toBe(0);
  });
});
