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

  it("copies: the other posts of the same UnifiedVideo, inside the same lens, excluding this one", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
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
        connectedAccount: { username: "francis" },
      },
    ]);
    const d = await loadPostDetail(BRAND, "creator-1", makePost({ unifiedVideoLink: { unifiedVideoId: "uv-1" } }));
    const call = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(call.where).toEqual({
      id: { not: "pp-1" },
      unifiedVideoLink: { unifiedVideoId: "uv-1" },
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

  it("no UnifiedVideo -> no copies query", async () => {
    const d = await loadPostDetail(COMMUNITY, "creator-1", makePost());
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(d.copies).toEqual([]);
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
    expect(call.where).toEqual({ orgId: "org-c", creatorId: "creator-1", platformPostId: "pp-1" });
    expect(call.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(d.feedback).toEqual([
      { id: "fb-2", body: "Second", authorName: "Coach Cam", createdAt: "2026-10-23T12:00:00.000Z", discordStatus: "NO_CHANNEL" },
      { id: "fb-1", body: "First", authorName: null, createdAt: "2026-10-22T12:00:00.000Z", discordStatus: null },
      { id: "fb-0", body: "Odd", authorName: null, createdAt: "2026-10-21T12:00:00.000Z", discordStatus: null },
    ]);
  });

  it("feedback: a cross-posted video reads this org's rows on EVERY copy, not just this row", async () => {
    await loadPostDetail(COMMUNITY, "creator-1", makePost({ unifiedVideoLink: { unifiedVideoId: "uv-1" } }));
    const call = mockPrisma.postFeedback.findMany.mock.calls[0][0];
    expect(call.where).toEqual({
      orgId: "org-c",
      creatorId: "creator-1",
      OR: [
        { platformPostId: "pp-1" },
        { platformPost: { unifiedVideoLink: { unifiedVideoId: "uv-1" } } },
      ],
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
