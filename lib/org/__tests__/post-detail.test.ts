/**
 * The coach post-detail read (lib/org/post-detail.ts): the lens, the named
 * money-free select, the platform "not reported" rule, copies, history,
 * feedback scoping and the Discord flags.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  platformPost: { findFirst: vi.fn(), findMany: vi.fn() },
  postViewSnapshot: { findMany: vi.fn() },
  postFeedback: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockConn = vi.hoisted(() => vi.fn());
const mockChannel = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/discord-digest", () => ({
  resolveOrgDiscordConnection: (...args: unknown[]) => mockConn(...args),
  resolveDigestChannelId: (...args: unknown[]) => mockChannel(...args),
}));

import {
  FEEDBACK_SELECT,
  POST_IN_LENS_SELECT,
  findPostInLens,
  loadPostDetail,
  type OrgMemberGate,
  type PostInLens,
} from "@/lib/org/post-detail";
import { aggregateTopVideos } from "@/lib/community/dashboard/content";

const COMMUNITY: OrgMemberGate = { orgId: "org-c", orgKind: "COMMUNITY", orgName: "UGM", userId: "coach-1" };
const BRAND: OrgMemberGate = { orgId: "org-b", orgKind: "BRAND", orgName: "Acme", userId: "mgr-1" };

function makePost(over: Partial<PostInLens> = {}): PostInLens {
  return {
    id: "pp-1",
    platform: "INSTAGRAM",
    platformPostId: "DAbC123xyz",
    caption: "Hook test",
    mediaUrl: "https://scontent.cdninstagram.com/x.jpg",
    permalinkUrl: "https://www.instagram.com/reel/DAbC123xyz/",
    mediaType: "REEL",
    viewCount: 1000,
    likeCount: 40,
    commentCount: 10,
    shareCount: 5,
    savedCount: 7,
    postedAt: new Date("2026-10-20T15:00:00.000Z"),
    viewsSyncedAt: new Date("2026-10-23T10:00:00.000Z"),
    scheduledPostTargetId: "pt-1",
    scheduledPostTarget: { scheduledPostId: "sp-1" },
    unifiedVideoLink: null,
    connectedAccount: { username: "francis" },
    ...over,
  } as PostInLens;
}

/** Every key in a (nested) prisma select / include tree. */
function keysOf(sel: unknown, out: string[] = []): string[] {
  if (sel && typeof sel === "object") {
    for (const [k, v] of Object.entries(sel)) {
      out.push(k);
      keysOf(v, out);
    }
  }
  return out;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.platformPost.findFirst.mockResolvedValue(makePost());
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.postViewSnapshot.findMany.mockResolvedValue([]);
  mockPrisma.postFeedback.findMany.mockResolvedValue([]);
  mockConn.mockResolvedValue({ messagingId: "msg-1", botToken: "t", orgName: "UGM", isCommunity: true, guildId: "g" });
  mockChannel.mockResolvedValue(null);
});

describe("the selects", () => {
  it("name every column (no include, no `true` at the root) and never read money or email", () => {
    for (const sel of [POST_IN_LENS_SELECT, FEEDBACK_SELECT]) {
      const keys = keysOf(sel);
      expect(keys.length).toBeGreaterThan(3);
      expect(keys).not.toContain("include");
      expect(keys).not.toContain("email");
      for (const k of keys) {
        expect(k).not.toMatch(/Snapshot$|^override|manualEarningsOverride|payment|earning/i);
      }
    }
  });
});

describe("findPostInLens", () => {
  it("community: the post id AND every live account of this creator", async () => {
    await findPostInLens(COMMUNITY, "creator-1", "pp-1");
    expect(mockPrisma.platformPost.findFirst.mock.calls[0][0].where).toEqual({
      id: "pp-1",
      connectedAccount: { userId: "creator-1", disconnectedAt: null },
    });
  });

  it("brand: pinned to this brand's campaigns plus the creator's unattached / personal accounts", async () => {
    await findPostInLens(BRAND, "creator-1", "pp-1");
    expect(mockPrisma.platformPost.findFirst.mock.calls[0][0].where).toEqual({
      id: "pp-1",
      connectedAccount: {
        userId: "creator-1",
        disconnectedAt: null,
        OR: [
          { campaign: { brandId: "org-b" } },
          { campaignId: null },
          { campaign: { brandId: null } },
        ],
      },
    });
  });
});

describe("loadPostDetail", () => {
  it("maps the post, link, thumbnail and metrics; engagement = (likes + comments) / views", async () => {
    const d = await loadPostDetail(COMMUNITY, "creator-1", makePost());
    expect(d.post).toEqual({
      postId: "pp-1",
      platform: "INSTAGRAM",
      platformPostId: "DAbC123xyz",
      username: "francis",
      caption: "Hook test",
      thumbnailUrl: "/api/thumbnail?id=pp-1&type=PLATFORM_POST",
      videoUrl: "https://www.instagram.com/reel/DAbC123xyz/",
      mediaType: "REEL",
      postedAt: "2026-10-20T15:00:00.000Z",
      viewsSyncedAt: "2026-10-23T10:00:00.000Z",
      importedPost: false,
      metrics: { views: 1000, likes: 40, comments: 10, shares: 5, saves: 7, engagementRate: 0.05 },
    });
  });

  it("YouTube reports neither shares nor saves; TikTok no saves", async () => {
    const yt = await loadPostDetail(COMMUNITY, "creator-1", makePost({ platform: "YOUTUBE", platformPostId: "abc" }));
    expect(yt.post.metrics).toMatchObject({ shares: null, saves: null });
    const tt = await loadPostDetail(COMMUNITY, "creator-1", makePost({ platform: "TIKTOK", platformPostId: "123" }));
    expect(tt.post.metrics).toMatchObject({ shares: 5, saves: null });
  });

  it("no PostTarget -> importedPost; no views + never synced passes nulls through", async () => {
    const d = await loadPostDetail(
      COMMUNITY,
      "creator-1",
      makePost({ scheduledPostTargetId: null, scheduledPostTarget: null, viewsSyncedAt: null, viewCount: 0, likeCount: 0, commentCount: 0 }),
    );
    expect(d.post.importedPost).toBe(true);
    expect(d.post.viewsSyncedAt).toBeNull();
    expect(d.post.metrics.engagementRate).toBeNull();
  });

  // Moved to the 2026-10-25 ruling (copies and feedback follow the WHOLE
  // same-video group, UnifiedVideo plus clip): the group read is one query per
  // hop, keyed on the UnifiedVideo id OR the clip's permalink token, in the lens.
  it("copies: the other posts of the same UnifiedVideo, inside the same lens, excluding this one", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValueOnce([
      {
        id: "pp-2",
        platform: "YOUTUBE",
        platformPostId: "yt1",
        permalinkUrl: null,
        viewCount: 300,
        likeCount: 3,
        commentCount: 1,
        shareCount: 0,
        savedCount: 0,
        postedAt: new Date("2026-10-21T15:00:00.000Z"),
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
        connectedAccount: { username: "francis" },
      },
    ]);
    const d = await loadPostDetail(BRAND, "creator-1", makePost({ unifiedVideoLink: { unifiedVideoId: "uv-1" } }));
    const call = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(call.where).toEqual({
      connectedAccount: {
        userId: "creator-1",
        disconnectedAt: null,
        OR: [
          { campaign: { brandId: "org-b" } },
          { campaignId: null },
          { campaign: { brandId: null } },
        ],
      },
      // MOVED to the 2026-10-28 ruling (one block per video): the group read
      // also follows the post's Ripple scheduled post, directly and through a
      // Facebook crosspost leg (`makePost` went out through sp-1).
      OR: [
        { unifiedVideoLink: { unifiedVideoId: { in: ["uv-1"] } } },
        { platform: "INSTAGRAM", permalinkUrl: { contains: "DAbC123xyz" } },
        { scheduledPostTarget: { scheduledPostId: { in: ["sp-1"] } } },
        { facebookCrosspostTarget: { scheduledPostId: { in: ["sp-1"] } } },
      ],
    });
    for (const k of keysOf(call.select)) {
      expect(k).not.toMatch(/Snapshot$|^override|manualEarningsOverride|email/i);
    }
    expect(d.copies).toEqual([
      {
        postId: "pp-2",
        platform: "YOUTUBE",
        username: "francis",
        videoUrl: "https://youtu.be/yt1",
        metrics: { views: 300, likes: 3, comments: 1, shares: null, saves: null },
      },
    ]);
  });

  // Moved to the 2026-10-25 ruling: a post with a permalink still looks for
  // its clip's other rail copies. MOVED again to the 2026-10-28 ruling: a post
  // that went out through a Ripple post looks for that post's other legs, so
  // only no UnifiedVideo AND no permalink AND no scheduled post skips it.
  it("no UnifiedVideo, no permalink and no scheduled post -> no group query", async () => {
    const d = await loadPostDetail(
      COMMUNITY,
      "creator-1",
      makePost({ permalinkUrl: null, scheduledPostTargetId: null, scheduledPostTarget: null }),
    );
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(d.copies).toEqual([]);
    expect(d.combined).toBeNull();
  });

  it("no UnifiedVideo and no permalink, but a scheduled post -> one read for that post's legs", async () => {
    await loadPostDetail(COMMUNITY, "creator-1", makePost({ permalinkUrl: null }));
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.platformPost.findMany.mock.calls[0][0].where.OR).toEqual([
      { scheduledPostTarget: { scheduledPostId: { in: ["sp-1"] } } },
      { facebookCrosspostTarget: { scheduledPostId: { in: ["sp-1"] } } },
    ]);
  });

  // 2026-10-25 (review leftover a): a boosted deal syncs one clip on two
  // rails (PARTNER + Post-for-Me) into two rows that share only a permalink;
  // the matcher can never put them in one UnifiedVideo. The Videos card may
  // open one row and the calendar the other: both must read one history.
  describe("the same-video group: UnifiedVideo + clip, transitively", () => {
    const row = (over: Record<string, unknown>) => ({
      platform: "INSTAGRAM",
      platformPostId: "x",
      permalinkUrl: null,
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      shareCount: 0,
      savedCount: 0,
      postedAt: new Date("2026-10-20T15:00:00.000Z"),
      unifiedVideoLink: null,
      connectedAccount: { username: "francis" },
      ...over,
    });

    it("a rail copy sharing only the clip joins, then ITS UnifiedVideo's other platforms join", async () => {
      // Opened: the Post-for-Me row (no UnifiedVideo). Hop 1 finds the PARTNER
      // row of the same reel (permalink in /p/ form, same clip) which is in
      // uv-9; hop 2 finds uv-9's TikTok copy.
      mockPrisma.platformPost.findMany
        .mockResolvedValueOnce([
          row({ id: "pp-partner", platformPostId: "3612", permalinkUrl: "https://instagram.com/p/DAbC123xyz", viewCount: 1200, unifiedVideoLink: { unifiedVideoId: "uv-9" } }),
        ])
        .mockResolvedValueOnce([
          row({ id: "pp-tt", platform: "TIKTOK", platformPostId: "7301", permalinkUrl: "https://www.tiktok.com/@francis/video/7301", viewCount: 800, unifiedVideoLink: { unifiedVideoId: "uv-9" } }),
        ])
        .mockResolvedValue([]);
      mockPrisma.postFeedback.findMany.mockResolvedValue([
        { id: "fb-1", body: "From the Videos card", createdAt: new Date("2026-10-22T12:00:00.000Z"), discordStatus: "SENT", author: { name: "Coach" } },
      ]);

      const d = await loadPostDetail(COMMUNITY, "creator-1", makePost());

      // Hop 2 asks for uv-9 and the TikTok clip only (the reel is already known).
      expect(mockPrisma.platformPost.findMany.mock.calls[1][0].where.OR).toEqual([
        { unifiedVideoLink: { unifiedVideoId: { in: ["uv-9"] } } },
      ]);
      // Feedback: every row of the video, whichever one was opened.
      expect(mockPrisma.postFeedback.findMany.mock.calls[0][0].where).toEqual({
        orgId: "org-c",
        creatorId: "creator-1",
        platformPostId: { in: ["pp-1", "pp-partner", "pp-tt"] },
      });
      expect(d.feedback.map((f) => f.id)).toEqual(["fb-1"]);
      // Copies: the OTHER platform only. The PARTNER row is the same reel as
      // the opened one, not a copy of it.
      expect(d.copies.map((c) => c.postId)).toEqual(["pp-tt"]);
    });

    it("opening the other rail copy reads the same feedback set", async () => {
      // The calendar's representative (PARTNER row, in uv-9): hop 1 finds the
      // Post-for-Me row by clip and the TikTok copy by UnifiedVideo.
      mockPrisma.platformPost.findMany
        .mockResolvedValueOnce([
          row({ id: "pp-1", platformPostId: "DAbC123xyz", permalinkUrl: "https://www.instagram.com/reel/DAbC123xyz/", viewCount: 1000 }),
          row({ id: "pp-tt", platform: "TIKTOK", platformPostId: "7301", permalinkUrl: "https://www.tiktok.com/@francis/video/7301", unifiedVideoLink: { unifiedVideoId: "uv-9" } }),
        ])
        .mockResolvedValue([]);
      await loadPostDetail(
        COMMUNITY,
        "creator-1",
        makePost({ id: "pp-partner", platformPostId: "3612", permalinkUrl: "https://instagram.com/p/DAbC123xyz", unifiedVideoLink: { unifiedVideoId: "uv-9" } }),
      );
      expect(mockPrisma.postFeedback.findMany.mock.calls[0][0].where.platformPostId).toEqual({
        in: ["pp-partner", "pp-1", "pp-tt"],
      });
    });

    it("a `contains` hit with a different clip (or a foreign UnifiedVideo) never joins", async () => {
      mockPrisma.platformPost.findMany.mockResolvedValueOnce([
        // Same token inside another reel's caption-like path: different clip key.
        row({ id: "pp-other", permalinkUrl: "https://www.instagram.com/reel/DAbC123xyzZ/" }),
        row({ id: "pp-foreign", permalinkUrl: null, unifiedVideoLink: { unifiedVideoId: "uv-other" } }),
      ]);
      const d = await loadPostDetail(COMMUNITY, "creator-1", makePost());
      expect(mockPrisma.platformPost.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.postFeedback.findMany.mock.calls[0][0].where.platformPostId).toEqual({ in: ["pp-1"] });
      expect(d.copies).toEqual([]);
    });

    // 2026-10-28 (owner: "each block should be data from all the different
    // platforms the video was posted on"): the legs of one Ripple post share
    // no UnifiedVideo until the matcher runs, and a Facebook crosspost leg
    // never does. The scheduled post joins them, exactly as pay does.
    it("the legs of one Ripple post are copies through the scheduled-post edge, the FB crosspost included", async () => {
      mockPrisma.platformPost.findMany
        .mockResolvedValueOnce([
          row({ id: "pp-tt", platform: "TIKTOK", platformPostId: "7301", viewCount: 700, likeCount: 20, commentCount: 3, shareCount: 9, scheduledPostTarget: { scheduledPostId: "sp-1" } }),
          row({ id: "pp-fb", platform: "FACEBOOK", platformPostId: "fb1", viewCount: 40, likeCount: 2, shareCount: 1, facebookCrosspostTarget: { scheduledPostId: "sp-1" } }),
          // Another Ripple post's leg: never joins.
          row({ id: "pp-other", platform: "TIKTOK", platformPostId: "9", viewCount: 5, scheduledPostTarget: { scheduledPostId: "sp-2" } }),
        ])
        .mockResolvedValue([]);
      const d = await loadPostDetail(COMMUNITY, "creator-1", makePost());
      expect(d.copies.map((c) => c.postId).sort()).toEqual(["pp-fb", "pp-tt"]);
      expect(mockPrisma.postFeedback.findMany.mock.calls[0][0].where.platformPostId).toEqual({
        in: ["pp-1", "pp-tt", "pp-fb"],
      });
      // Best platform per count, never the sum (owner 2026-11-03).
      expect(d.combined).toEqual({
        views: 1000,
        likes: 40,
        comments: 10,
        shares: Math.max(5, 9, 1),
        // TikTok reports no saves: max(Instagram 7, Facebook 0).
        saves: 7,
        engagementRate: 50 / 1000,
      });
      // The opened copy keeps its own counts.
      expect(d.post.metrics.views).toBe(1000);
    });

    it("combined equals the Videos card tile on the same rows", async () => {
      const partner = row({
        id: "pp-partner",
        platformPostId: "3612",
        permalinkUrl: "https://instagram.com/p/DAbC123xyz",
        viewCount: 0,
      });
      const tt = row({ id: "pp-tt", platform: "TIKTOK", platformPostId: "7301", viewCount: 700, likeCount: 20, shareCount: 9, savedCount: 4, scheduledPostTarget: { scheduledPostId: "sp-1" } });
      const fb = row({ id: "pp-fb", platform: "FACEBOOK", platformPostId: "fb1", viewCount: 40, likeCount: 2, facebookCrosspostTarget: { scheduledPostId: "sp-1" } });
      mockPrisma.platformPost.findMany.mockResolvedValueOnce([partner, tt, fb]).mockResolvedValue([]);
      const d = await loadPostDetail(COMMUNITY, "creator-1", makePost());

      const opened = makePost();
      const lens = ([opened, partner, tt, fb] as Array<Record<string, unknown> & { id: string }>).map((r) => ({
        ...r,
        mediaUrl: null,
        caption: null,
        connectedAccountId: `acc-${r.id}`,
        connectedAccount: { userId: "creator-1", username: "francis", campaignId: "deal-1" },
        scheduledPostTarget: r.scheduledPostTarget ?? null,
        facebookCrosspostTarget: r.facebookCrosspostTarget ?? null,
      }));
      mockPrisma.platformPost.findMany.mockReset();
      mockPrisma.platformPost.findMany.mockResolvedValue(lens);
      const page = await aggregateTopVideos(["creator-1"], [{ creatorId: "creator-1", name: null }], {
        range: "all",
        perCreator: true,
      });
      expect(page.total).toBe(1);
      const tile = page.videos[0];
      expect(d.combined).toMatchObject({
        views: tile.views,
        likes: tile.likes,
        comments: tile.comments,
        shares: tile.shares,
        saves: tile.saves,
      });
      expect(tile.views).toBe(1000);
    });

    // The brand Videos card hides brand-marked-irrelevant posts
    // (hideMarkedIrrelevant); the brand slideout's figures must read the same rows.
    // The irrelevant leg out-views the rest, so counting it would show.
    it("BRAND: combined equals the brand tile when one copy is marked irrelevant", async () => {
      const tt = row({ id: "pp-tt", platform: "TIKTOK", platformPostId: "7301", viewCount: 700, likeCount: 20, shareCount: 9, scheduledPostTarget: { scheduledPostId: "sp-1" } });
      const fb = row({
        id: "pp-fb",
        platform: "FACEBOOK",
        platformPostId: "fb1",
        viewCount: 4000,
        likeCount: 2,
        facebookCrosspostTarget: { scheduledPostId: "sp-1" },
        markedIrrelevantAt: new Date("2026-10-24T09:00:00.000Z"),
      });
      mockPrisma.platformPost.findMany.mockResolvedValueOnce([tt, fb]).mockResolvedValue([]);
      const d = await loadPostDetail(BRAND, "creator-1", makePost());

      // The irrelevant leg is neither counted nor listed, but its feedback still reads.
      expect(d.copies.map((c) => c.postId)).toEqual(["pp-tt"]);
      expect(d.combined).toMatchObject({ views: 1000, likes: 40, shares: 9 });
      expect(mockPrisma.postFeedback.findMany.mock.calls[0][0].where.platformPostId).toEqual({
        in: ["pp-1", "pp-tt", "pp-fb"],
      });

      const opened = { ...makePost(), markedIrrelevantAt: null };
      const lens = ([opened, tt, fb] as Array<Record<string, unknown> & { id: string }>).map((r) => ({
        ...r,
        mediaUrl: null,
        caption: null,
        connectedAccountId: `acc-${r.id}`,
        connectedAccount: { userId: "creator-1", username: "francis", campaignId: "deal-1" },
        scheduledPostTarget: r.scheduledPostTarget ?? null,
        facebookCrosspostTarget: r.facebookCrosspostTarget ?? null,
        markedIrrelevantAt: r.markedIrrelevantAt ?? null,
      }));
      mockPrisma.platformPost.findMany.mockReset();
      // Apply the tile read's own `markedIrrelevantAt: null` filter to the rows.
      mockPrisma.platformPost.findMany.mockImplementation(async (args: { where: { markedIrrelevantAt?: null } }) =>
        "markedIrrelevantAt" in args.where ? lens.filter((r) => r.markedIrrelevantAt == null) : lens,
      );
      // The brand route's call: no scopeBrandId, the display lens, hideMarkedIrrelevant.
      const page = await aggregateTopVideos(
        ["creator-1"],
        [{ creatorId: "creator-1", name: null }],
        { range: "all", perCreator: true },
        undefined,
        {},
        true,
      );
      expect(page.total).toBe(1);
      const tile = page.videos[0];
      expect(d.combined).toMatchObject({
        views: tile.views,
        likes: tile.likes,
        comments: tile.comments,
        shares: tile.shares,
        saves: tile.saves,
      });
      expect(tile.views).toBe(1000);
    });

    it("COMMUNITY: a brand-marked-irrelevant copy still counts (the community tile keeps it)", async () => {
      mockPrisma.platformPost.findMany
        .mockResolvedValueOnce([
          row({ id: "pp-fb", platform: "FACEBOOK", platformPostId: "fb1", viewCount: 4000, facebookCrosspostTarget: { scheduledPostId: "sp-1" }, markedIrrelevantAt: new Date("2026-10-24T09:00:00.000Z") }),
        ])
        .mockResolvedValue([]);
      const d = await loadPostDetail(COMMUNITY, "creator-1", makePost());
      expect(d.copies.map((c) => c.postId)).toEqual(["pp-fb"]);
      // It out-views the opened copy, so the best-platform figure is its.
      expect(d.combined?.views).toBe(4000);
    });

    it("two rail copies of ANOTHER platform's clip list once, the most-viewed", async () => {
      mockPrisma.platformPost.findMany
        .mockResolvedValueOnce([
          row({ id: "tt-a", platform: "TIKTOK", permalinkUrl: "https://www.tiktok.com/@francis/video/7301", viewCount: 50, unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
          row({ id: "tt-b", platform: "TIKTOK", permalinkUrl: "https://m.tiktok.com/@francis/video/7301/", viewCount: 900, unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
        ])
        .mockResolvedValue([]);
      const d = await loadPostDetail(COMMUNITY, "creator-1", makePost({ unifiedVideoLink: { unifiedVideoId: "uv-1" } }));
      expect(d.copies.map((c) => [c.postId, c.metrics.views])).toEqual([["tt-b", 900]]);
    });
  });

  it("history: 0 series without snapshots, 1 series keyed on the post ROW id with them", async () => {
    expect((await loadPostDetail(COMMUNITY, "creator-1", makePost())).history).toEqual([]);
    expect(mockPrisma.postViewSnapshot.findMany.mock.calls[0][0].where).toEqual({ platformPostId: "pp-1" });

    mockPrisma.postViewSnapshot.findMany.mockResolvedValue([
      { capturedAt: new Date("2026-10-21T00:00:00.000Z"), views: 100 },
      { capturedAt: new Date("2026-10-22T00:00:00.000Z"), views: 900 },
    ]);
    const d = await loadPostDetail(COMMUNITY, "creator-1", makePost());
    expect(d.history).toEqual([
      {
        id: "pp-1",
        platform: "INSTAGRAM",
        username: "francis",
        points: [
          { capturedAt: "2026-10-21T00:00:00.000Z", views: 100 },
          { capturedAt: "2026-10-22T00:00:00.000Z", views: 900 },
        ],
      },
    ]);
  });

  it("feedback: THIS org's rows on THIS post, newest first, author name, unknown status -> null", async () => {
    mockPrisma.postFeedback.findMany.mockResolvedValue([
      { id: "fb-2", body: "Second", createdAt: new Date("2026-10-23T12:00:00.000Z"), discordStatus: "NO_CHANNEL", author: { name: "Coach Cam" } },
      { id: "fb-1", body: "First", createdAt: new Date("2026-10-22T12:00:00.000Z"), discordStatus: null, author: { name: null } },
      { id: "fb-0", body: "Odd", createdAt: new Date("2026-10-21T12:00:00.000Z"), discordStatus: "WHATEVER", author: null },
    ]);
    const d = await loadPostDetail(COMMUNITY, "creator-1", makePost());
    const call = mockPrisma.postFeedback.findMany.mock.calls[0][0];
    expect(call.where).toEqual({ orgId: "org-c", creatorId: "creator-1", platformPostId: { in: ["pp-1"] } });
    expect(call.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(d.feedback).toEqual([
      { id: "fb-2", body: "Second", authorName: "Coach Cam", createdAt: "2026-10-23T12:00:00.000Z", discordStatus: "NO_CHANNEL" },
      { id: "fb-1", body: "First", authorName: null, createdAt: "2026-10-22T12:00:00.000Z", discordStatus: null },
      { id: "fb-0", body: "Odd", authorName: null, createdAt: "2026-10-21T12:00:00.000Z", discordStatus: null },
    ]);
  });

  // Moved to the 2026-10-25 ruling: the copies are resolved in the lens
  // first (UnifiedVideo + clip), and feedback is read on exactly those rows.
  it("feedback: a cross-posted video reads this org's rows on EVERY copy, not just this row", async () => {
    mockPrisma.platformPost.findMany
      .mockResolvedValueOnce([
        {
          id: "pp-2",
          platform: "TIKTOK",
          platformPostId: "7301",
          permalinkUrl: null,
          viewCount: 1,
          likeCount: 0,
          commentCount: 0,
          shareCount: 0,
          savedCount: 0,
          postedAt: new Date("2026-10-20T15:00:00.000Z"),
          unifiedVideoLink: { unifiedVideoId: "uv-1" },
          connectedAccount: { username: "francis" },
        },
      ])
      .mockResolvedValue([]);
    await loadPostDetail(COMMUNITY, "creator-1", makePost({ unifiedVideoLink: { unifiedVideoId: "uv-1" } }));
    const call = mockPrisma.postFeedback.findMany.mock.calls[0][0];
    expect(call.where).toEqual({
      orgId: "org-c",
      creatorId: "creator-1",
      platformPostId: { in: ["pp-1", "pp-2"] },
    });
  });

  // 2026-10-23 ruling (review F7): the flags come from the SEND's own resolvers,
  // not the token-presence check, so the composer and the send never disagree.
  it("discord flags come from the send path: resolveOrgDiscordConnection(org) + the creator's own channel", async () => {
    mockChannel.mockResolvedValue("chan-9");
    const d = await loadPostDetail(BRAND, "creator-1", makePost());
    expect(mockConn).toHaveBeenCalledWith("org-b");
    expect(mockChannel).toHaveBeenCalledWith(expect.objectContaining({ messagingId: "msg-1" }), "creator-1");
    expect(d.discord).toEqual({ connected: true, channelMapped: true });
  });

  it("a stored token that cannot be decrypted (connection null) reads as NOT connected, no channel lookup", async () => {
    mockConn.mockResolvedValue(null);
    const d = await loadPostDetail(COMMUNITY, "creator-1", makePost());
    expect(d.discord).toEqual({ connected: false, channelMapped: false });
    expect(mockChannel).not.toHaveBeenCalled();
  });

  it("carries no email and no money key anywhere in the payload", async () => {
    const d = await loadPostDetail(COMMUNITY, "creator-1", makePost());
    const keys = keysOf(d);
    expect(keys).not.toContain("email");
    for (const k of keys) expect(k).not.toMatch(/Snapshot$|override|earning|payment|pay$/i);
  });
});
