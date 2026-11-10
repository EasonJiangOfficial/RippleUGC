/**
 * Integration tests for GET /api/community/creators/[id].
 *
 * The community LEADER creator-detail metrics route. Validates:
 *  - LEADER gating (the guard error propagates; no further queries run).
 *  - MEMBER scoping: a creator who is NOT in this leader's community roster →
 *    404 (IDOR guard) — never let a leader view a non-member.
 *  - MONEY-FREE response shape: no earnings / payment / payout fields anywhere
 *    (and no email PII leak).
 *  - Happy path: cross-brand (no campaignId pin) views/videos, per-platform
 *    views exhaustive over the enum, top videos sorted by views, joinedAt.
 *
 * Only prisma + the leader guard + the image resolver are mocked; the real
 * `../../dashboard/aggregate` helpers run so the aggregation contract is
 * exercised (mirrors app/api/community/creators/__tests__).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock the community leader guard ─────────────────────────────────────────
const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

// ── Mock Prisma ─────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn(), findUnique: vi.fn() },
  user: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  portfolio: { findMany: vi.fn() },
  progressLogEntry: { findMany: vi.fn() },
  creatorTrendAlert: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
const mockPostedInLastDays = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => 0));
// The hero's "n videos in 7d" is the daily target calendar's own counter
// (lib/org/daily-target-calendar.ts, tested there with its own reads).
vi.mock("@/lib/org/daily-target-calendar", () => ({
  loadPostedInLastDays: (...a: unknown[]) => mockPostedInLastDays(...a),
}));
// The editable deal subset (`dealTerms`) and the archived list are
// lib/org/member-deal-edit.ts's reads, tested there against their own where;
// here they only ride the payload.
const mockCoachEditableDeals = vi.hoisted(() => vi.fn(async (..._a: unknown[]): Promise<unknown[]> => []));
const mockCoachArchivedDeals = vi.hoisted(() => vi.fn(async (..._a: unknown[]): Promise<unknown[]> => []));
vi.mock("@/lib/org/member-deal-edit", () => ({
  coachEditableDeals: (...a: unknown[]) => mockCoachEditableDeals(...a),
  coachArchivedDeals: (...a: unknown[]) => mockCoachArchivedDeals(...a),
}));
// The linkable deal set (`activeDeals`) is lib/org/member-account-edit.ts's
// read, tested in lib/org/__tests__/member-account-edit.test.ts; here it rides
// the payload. `toStudentAccounts` stays real.
const mockCoachActiveDeals = vi.hoisted(() => vi.fn(async (..._a: unknown[]): Promise<unknown[]> => []));
const mockCoachArchivedBrandDeals = vi.hoisted(() => vi.fn(async (..._a: unknown[]): Promise<unknown[]> => []));
vi.mock("@/lib/org/member-account-edit", async (orig) => ({
  ...(await orig<typeof import("@/lib/org/member-account-edit")>()),
  coachActiveDeals: (...a: unknown[]) => mockCoachActiveDeals(...a),
  coachArchivedBrandDeals: (...a: unknown[]) => mockCoachArchivedBrandDeals(...a),
}));

const mockRoadmap = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/roadmap", () => ({
  getMemberRoadmapProgressForLeader: (...a: unknown[]) => mockRoadmap(...a),
}));

// The daily sync hour rides the payload (getEffectiveAutoRefreshHour).
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: async () => ({ refreshOrchestratorHour: null, autoRefreshHour: 7 }),
}));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/community/creators/[id]/route";
import { NextRequest } from "next/server";
import {
  CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS,
  CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS,
} from "@/lib/connected-account/forbidden-response-fields";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/community/creators/creator-a");
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

const leaderOk = {
  userId: "leader-1",
  communityId: "community-1",
  communityName: "Creator Catalyst",
  teamRole: "OWNER" as const,
  error: null,
};

function stubLeader() {
  mockRequireCommunityLeader.mockResolvedValue(leaderOk);
}

/**
 * A PlatformPost row carrying the union of fields BOTH lanes select: the
 * route's content lane (id/platform/viewCount/mediaUrl/postedAt) AND the shared
 * `aggregateMemberViewStats` lane (the nested `connectedAccount.userId`). Prisma
 * `select` would return only the asked-for fields per call; the mock returns the
 * superset and each lane ignores the extras. `userId` defaults to "creator-a".
 */
function pp(
  id: string,
  platform: string,
  viewCount: number,
  opts: {
    uvId?: string | null;
    postedAt?: Date | null;
    userId?: string;
    username?: string | null;
    platformPostId?: string;
    permalinkUrl?: string | null;
    mediaType?: string | null;
    accountId?: string;
    viewsSyncedAt?: Date | null;
  } = {},
) {
  return {
    id,
    connectedAccountId: opts.accountId ?? "acc-a",
    viewsSyncedAt: opts.viewsSyncedAt ?? null,
    platformPostId: opts.platformPostId ?? id,
    platform,
    mediaType: opts.mediaType === undefined ? "VIDEO" : opts.mediaType,
    viewCount,
    mediaUrl: `https://cdn/${id}.jpg`,
    permalinkUrl: opts.permalinkUrl ?? null,
    postedAt: opts.postedAt ?? new Date(),
    unifiedVideoLink: opts.uvId ? { unifiedVideoId: opts.uvId } : null,
    connectedAccount: {
      userId: opts.userId ?? "creator-a",
      username: opts.username ?? "alice",
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
  mockPrisma.portfolio.findMany.mockResolvedValue([]);
  mockPrisma.progressLogEntry.findMany.mockResolvedValue([]);
  mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([]);
  mockRoadmap.mockResolvedValue(null);
});

describe("GET /api/community/creators/[id] · auth", () => {
  it("propagates the guard error when caller is not a community leader (403)", async () => {
    const forbidden = new Response(JSON.stringify({ error: "x" }), {
      status: 403,
    });
    mockRequireCommunityLeader.mockResolvedValue({
      userId: null,
      communityId: null,
      communityName: null,
      teamRole: null,
      error: forbidden,
    });

    const res = await GET(req(), params("creator-a"));
    expect(res).toBe(forbidden);
    // No data queries run once the guard fails.
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/creators/[id] · member scoping (IDOR)", () => {
  it("returns 404 when the creator is NOT a member of this community", async () => {
    stubLeader();
    // Roster has only creator-a; ask for creator-z.
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-a" },
    ]);

    const res = await GET(req(), params("creator-z"));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/not a member/i);
    // We bail BEFORE running any per-member metric query.
    expect(mockPrisma.connectedAccount.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
  });

  it("returns 404 for an empty community (no roster)", async () => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    const res = await GET(req(), params("creator-a"));
    expect(res.status).toBe(404);
  });

  it("checks membership against THIS leader's communityId", async () => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-a" },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "creator-a", name: "Alice", image: null },
    ]);

    await GET(req(), params("creator-a"));
    // getCommunityMemberIds keys on the leader's communityId (the org id).
    expect(mockPrisma.brandMembership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: "community-1" } }),
    );
  });
});

describe("GET /api/community/creators/[id] · happy path (money-free)", () => {
  beforeEach(() => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-a" },
    ]);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({
      joinedAt: new Date("2024-03-01T00:00:00.000Z"),
    });
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "creator-a", name: "Alice", image: "https://img/a.jpg" },
    ]);
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        userId: "creator-a",
        name: "Summer Drop",
        brandId: "brand-x",
        brand: { brandName: "BrandX", name: null },
        connectedAccounts: [{ id: "acc-a" }],
      },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { id: "acc-a", platform: "INSTAGRAM", username: "alice", platformUserId: null },
      { id: "acc-b", platform: "TIKTOK", username: "alicetok", platformUserId: null },
    ]);
  });

  it("returns money-free cross-brand metrics for a member", async () => {
    // Two IG posts + one TikTok post, all in the 90-day window. The aggregate
    // view-stats lane AND the route's content lane both read platformPost; the
    // mock returns the same superset for both calls.
    mockPrisma.platformPost.findMany.mockImplementation((arg: { where?: { connectedAccount?: { userId?: unknown } } }) => {
      // aggregateMemberViewStats + the route's content query both filter on
      // connectedAccount.userId — return the post set for those.
      if (arg?.where?.connectedAccount?.userId) {
        return Promise.resolve([
          pp("p1", "INSTAGRAM", 1000),
          pp("p2", "INSTAGRAM", 500),
          pp("p3", "TIKTOK", 250),
        ]);
      }
      // buildProfileUrlMap's TikTok permalink lookup (connectedAccountId) →
      // none needed for this assertion set.
      return Promise.resolve([]);
    });

    const res = await GET(req(), params("creator-a"));
    expect(res.status).toBe(200);
    const body = await res.json();

    // Identity (name + handle + joinedAt), NO email.
    expect(body.creator.id).toBe("creator-a");
    expect(body.creator.name).toBe("Alice");
    expect(body.creator.username).toBe("alice");
    expect(body.creator.joinedAt).toBe("2024-03-01T00:00:00.000Z");
    expect(body.creator.email).toBeUndefined();

    // Metrics: total reach across ALL accounts; 3 standalone videos.
    expect(body.creator.totalViews).toBe(1750);
    expect(body.creator.videoCount).toBe(3);
    expect(body.creator.platforms.sort()).toEqual(["INSTAGRAM", "TIKTOK"]);
    expect(body.creator.connectedAccountCount).toBe(2);

    // Cross-brand context (money-free).
    expect(body.creator.brands).toEqual(["BrandX"]);
    expect(body.creator.brandCount).toBe(1);
    expect(body.creator.campaigns).toEqual(["Summer Drop"]);

    // Per-platform views exhaustive over the enum.
    expect(body.viewsPerPlatform.instagram).toBe(1500);
    expect(body.viewsPerPlatform.tiktok).toBe(250);
    expect(body.viewsPerPlatform.youtube).toBe(0);
    expect(body.viewsPerPlatform.facebook).toBe(0);

    // Top videos sorted by views desc.
    expect(body.topVideos.map((v: { postId: string }) => v.postId)).toEqual([
      "p1",
      "p2",
      "p3",
    ]);
    expect(body.topVideos[0].views).toBe(1000);
    expect(body.topVideos[0]).toMatchObject({
      platformPostId: "p1",
      permalinkUrl: null,
      username: "alice",
    });
  });

  it("never returns money/earnings/payment/payout fields (MONEY-FREE)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp("p1", "INSTAGRAM", 1000),
    ]);

    const res = await GET(req(), params("creator-a"));
    const body = await res.json();
    const serialized = JSON.stringify(body).toLowerCase();

    for (const banned of [
      "earning",
      "payment",
      "payout",
      "totalpaid",
      "amount",
      "cpm",
      "bonus",
      "\"email\"",
    ]) {
      expect(serialized).not.toContain(banned);
    }
    // No earnings array (the brand route has earningsPerMonth — this must not).
    expect(body.earningsPerMonth).toBeUndefined();
  });

  it("scopes the per-member content query to this member's LIVE accounts, across every campaign AND none", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    await GET(req(), params("creator-a"));

    // COMMUNITY lens (the layer above brands): every live account of the
    // member, with NO campaign predicate at all. An account with no campaign
    // is a normal live connect, not an orphan — filtering campaignId IS NULL
    // here is what blanked five real members' pages (#1155 → this fix).
    const contentCall = mockPrisma.platformPost.findMany.mock.calls.find(
      (c) => c[0]?.where?.connectedAccount?.userId === "creator-a",
    );
    expect(contentCall).toBeTruthy();
    expect(contentCall![0].where.connectedAccount).toEqual({
      userId: "creator-a",
      disconnectedAt: null,
    });
  });

  it("reads live connected accounts with no campaign predicate, and never tokens", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    await GET(req(), params("creator-a"));
    const where = mockPrisma.connectedAccount.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ userId: "creator-a", disconnectedAt: null });
    // Lean select — never tokens/secrets.
    const select = mockPrisma.connectedAccount.findMany.mock.calls[0][0].select;
    for (const secret of CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS) expect(select[secret]).toBeUndefined();
  });
});

describe("GET /api/community/creators/[id] · now facts + needsReauth", () => {
  const DAY = 86_400_000;
  const ago = (d: number) => new Date(Date.now() - d * DAY);

  beforeEach(() => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-a" },
    ]);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({
      joinedAt: ago(9.5),
      status: { id: "st-1", label: "Active", color: "#00aa00" },
      trackerLight: "YELLOW",
      trackerStartDate: null,
      trackerMilestone: "First 10 videos",
      trackerNotes: "Slow on editing",
      trackerPhase: { id: "ph-1", label: "Ramp", sortOrder: 1 },
    });
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "creator-a", name: "Alice", image: null },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      {
        id: "acc-a",
        platform: "INSTAGRAM",
        username: "alice",
        platformUserId: null,
        needsReauthAt: new Date(),
      },
      {
        id: "acc-b",
        platform: "TIKTOK",
        username: "alicetok",
        platformUserId: null,
        needsReauthAt: null,
      },
    ]);
  });

  // Moved to the 2026-10-25 ruling (review leftover b): videosLast7d is the
  // daily target calendar's own counter (loadPostedInLastDays), never a second
  // count over this route's post list; its de-dupe is tested with it.
  it("emits status, tracker, dayN, roadmap, MEMBER-only lastCheckIn and the calendar's 7d videos", async () => {
    mockPostedInLastDays.mockResolvedValueOnce(2);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // One cross-posted video (2 platform copies) + one standalone = 2 videos.
      pp("p1", "INSTAGRAM", 10, { uvId: "uv-1", postedAt: ago(1) }),
      pp("p2", "TIKTOK", 10, { uvId: "uv-1", postedAt: ago(1) }),
      pp("p3", "TIKTOK", 10, { postedAt: ago(2) }),
      // Older than 7 days: not counted.
      pp("p4", "TIKTOK", 10, { postedAt: ago(30) }),
      // A photo is not a video (the calendar counts VIDEO/REELS/REEL only).
      pp("p5", "INSTAGRAM", 10, { postedAt: ago(1), mediaType: "IMAGE" }),
    ]);
    mockPrisma.progressLogEntry.findMany.mockResolvedValue([
      { creatorId: "creator-a", authorRole: "MEMBER", entryDate: new Date("2026-10-21T00:00:00.000Z"), body: "x" },
    ]);
    mockRoadmap.mockResolvedValue({ done: 3, total: 12, overdue: 2, steps: [] });
    mockPrisma.creatorTrendAlert.findMany.mockResolvedValue([
      { id: "al-1", title: "Views dropped 40%" },
    ]);

    const body = await (await GET(req(), params("creator-a"))).json();

    expect(body.now).toEqual({
      status: { id: "st-1", label: "Active", color: "#00aa00" },
      tracker: {
        light: "YELLOW",
        startDate: null,
        milestone: "First 10 videos",
        notes: "Slow on editing",
        phase: { id: "ph-1", label: "Ramp", sortOrder: 1 },
      },
      // 2026-10-23 ruling: Day N = the roster's days figure (join day = 0).
      dayN: 9,
      roadmap: { done: 3, total: 12, overdue: 2 },
      lastCheckIn: "2026-10-21T00:00:00.000Z",
      videosLast7d: 2,
      openAlerts: [{ id: "al-1", title: "Views dropped 40%" }],
    });
    // Open alerts: this community, this creator, gated on the Alerts toggle.
    const alertWhere = mockPrisma.creatorTrendAlert.findMany.mock.calls[0][0].where;
    expect(alertWhere).toMatchObject({
      brandId: "community-1",
      creatorId: "creator-a",
      dismissedAt: null,
      brand: { alertsEnabled: true },
    });
    // The check-in query is MEMBER-only, keyed on the leader's community.
    const where = mockPrisma.progressLogEntry.findMany.mock.calls[0][0].where;
    expect(where).toEqual({
      brandId: "community-1",
      creatorId: { in: ["creator-a"] },
      authorRole: "MEMBER",
    });
    expect(mockRoadmap).toHaveBeenCalledWith("community-1", "creator-a", expect.any(Date));
    // The calendar's counter, for the leader's community lens.
    expect(mockPostedInLastDays).toHaveBeenCalledWith(
      { orgId: "community-1", orgKind: "COMMUNITY" },
      "creator-a",
      expect.any(Date),
    );
  });

  it("roadmap is null when unpublished and lastCheckIn is null with no MEMBER entry", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    const body = await (await GET(req(), params("creator-a"))).json();
    expect(body.now.roadmap).toBeNull();
    expect(body.now.lastCheckIn).toBeNull();
    expect(body.now.videosLast7d).toBe(0);
  });

  it("flags accounts[].needsReauth from ConnectedAccount.needsReauthAt", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    const body = await (await GET(req(), params("creator-a"))).json();
    const byUser = Object.fromEntries(
      body.creator.accounts.map((a: { username: string; needsReauth: boolean }) => [a.username, a.needsReauth]),
    );
    expect(byUser).toEqual({ alice: true, alicetok: false });
  });

  it("keeps the community payload free of any email key", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    const body = await (await GET(req(), params("creator-a"))).json();
    expect(JSON.stringify(body)).not.toMatch(/"email"/i);
  });

  it("still 404s a non-member before any now-facts read (IDOR guard)", async () => {
    const res = await GET(req(), params("creator-z"));
    expect(res.status).toBe(404);
    expect(mockPrisma.progressLogEntry.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.creatorTrendAlert.findMany).not.toHaveBeenCalled();
    expect(mockRoadmap).not.toHaveBeenCalled();
    expect(mockCoachEditableDeals).not.toHaveBeenCalled();
    expect(mockCoachArchivedDeals).not.toHaveBeenCalled();
  });

  // 2026-10-28 (owner: "Allow me to change details about their campaign from
  // my side"): the deals this coach may edit ride the payload, read for THIS
  // community and THIS member.
  // Changed 2026-11-03 (D1 + D4): each deal carries every field the student
  // edits, pay SETTINGS included (owner override of the money-free coach lens
  // for this editor only). Every other key of the payload stays money-free.
  const DEAL = {
    id: "d1",
    updatedAt: "2026-10-27T10:00:00.000Z",
    name: "Spring Push",
    description: null,
    color: "#3B82F6",
    defaultHashtags: "#glow",
    dailyVideos: 2,
    paymentPerVideo: 25,
    cpmRate: 1.5,
  };

  it("dealTerms: the coach-editable deals for this community and member, pay settings included", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockCoachEditableDeals.mockResolvedValueOnce([DEAL]);
    const body = await (await GET(req(), params("creator-a"))).json();
    expect(mockCoachEditableDeals).toHaveBeenCalledWith(
      { orgId: "community-1", orgKind: "COMMUNITY" },
      "creator-a",
    );
    expect(body.dealTerms).toEqual([DEAL]);
    // Money lives in the coach's deal terms ONLY: strip them and the payload is money-free.
    const rest = JSON.stringify({ ...body, dealTerms: undefined, activeDeals: undefined }).toLowerCase();
    for (const banned of ["earning", "payment", "payout", "amount", "cpm", "bonus", "retainer", "\"email\""]) {
      expect(rest).not.toContain(banned);
    }
  });

  it("every coach-editable deal gets a chip, even one with no account on it", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.connectedAccount.findMany.mockResolvedValueOnce([
      { id: "acc-a", platform: "INSTAGRAM", username: "alice", platformUserId: null, campaignId: "d-bound", campaign: { id: "d-bound", name: "Bound" } },
    ]);
    mockCoachEditableDeals.mockResolvedValueOnce([
      { ...DEAL, id: "d-bound", name: "Bound" },
      { ...DEAL, id: "d-new", name: "Added By Coach" },
    ]);
    const body = await (await GET(req(), params("creator-a"))).json();
    expect(body.campaignOptions).toEqual([
      { id: "d-new", name: "Added By Coach" },
      { id: "d-bound", name: "Bound" },
    ]);
  });

  it("an archived deal gets no chip, even with an account still bound to it", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.connectedAccount.findMany.mockResolvedValueOnce([
      { id: "acc-a", platform: "INSTAGRAM", username: "alice", platformUserId: null, campaignId: "d-live", campaign: { id: "d-live", name: "Live", archivedAt: null } },
      { id: "acc-b", platform: "TIKTOK", username: "alice.tt", platformUserId: null, campaignId: "d-old", campaign: { id: "d-old", name: "Old", archivedAt: new Date("2026-10-01T00:00:00.000Z") } },
    ]);
    const body = await (await GET(req(), params("creator-a"))).json();
    expect(body.campaignOptions).toEqual([{ id: "d-live", name: "Live" }]);
  });

  it("archivedBrandDeals: this member's archived brand deals (id + name), apart from the restorable list", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockCoachArchivedBrandDeals.mockResolvedValueOnce([{ id: "d-fall", name: "Fall Brand Push" }]);
    const body = await (await GET(req(), params("creator-a"))).json();
    expect(mockCoachArchivedBrandDeals).toHaveBeenCalledWith({ orgId: "community-1", orgKind: "COMMUNITY" }, "creator-a");
    expect(body.archivedBrandDeals).toEqual([{ id: "d-fall", name: "Fall Brand Push" }]);
    expect(body.archivedDeals).toEqual([]);
  });

  it("archivedDeals: this member's archived coach-editable deals, for restore", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockCoachArchivedDeals.mockResolvedValueOnce([{ id: "d9", name: "Old", archivedAt: "2026-10-01T00:00:00.000Z" }]);
    const body = await (await GET(req(), params("creator-a"))).json();
    expect(mockCoachArchivedDeals).toHaveBeenCalledWith({ orgId: "community-1", orgKind: "COMMUNITY" }, "creator-a");
    expect(body.archivedDeals).toEqual([{ id: "d9", name: "Old", archivedAt: "2026-10-01T00:00:00.000Z" }]);
  });

  it("studentAccounts: every live account, login or tracking-only, never a partner row or a token field", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.connectedAccount.findMany.mockResolvedValueOnce([
      { id: "acc-a", platform: "INSTAGRAM", username: "alice", platformUserId: "ig-1", provider: "POST_FOR_ME", campaignId: "d1", needsReauthAt: new Date(), campaign: { id: "d1", name: "Spring Push" } },
      { id: "acc-t", platform: "TIKTOK", username: "alice.tt", platformUserId: "handle:alice.tt", provider: "PUBLIC_HANDLE", campaignId: null, needsReauthAt: null, campaign: null },
      { id: "acc-p", platform: "INSTAGRAM", username: "partner", platformUserId: "partner:partner", provider: "PARTNER", campaignId: null, needsReauthAt: null, campaign: null },
    ]);
    const body = await (await GET(req(), params("creator-a"))).json();
    const healthy = { lastSyncedAt: null, failingSince: null, errorKind: null, failCount: 0 };
    expect(body.studentAccounts).toEqual([
      {
        id: "acc-a",
        platform: "INSTAGRAM",
        username: "alice",
        kind: "LOGIN",
        campaignId: "d1",
        profileUrl: "https://www.instagram.com/alice/",
        needsReauth: true,
        sync: healthy,
        onProgramRow: false,
        twinGroup: null,
        ownProgramRow: false,
      },
      {
        id: "acc-t",
        platform: "TIKTOK",
        username: "alice.tt",
        kind: "TRACKING",
        campaignId: null,
        profileUrl: "https://www.tiktok.com/@alice.tt",
        needsReauth: false,
        sync: healthy,
        onProgramRow: false,
        twinGroup: null,
        ownProgramRow: false,
      },
    ]);
    const serialized = JSON.stringify(body.studentAccounts);
    for (const field of CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS) expect(serialized).not.toContain(field);
  });

  // Owner, 2026-11-10: "i should be able to move it". Only THIS community's
  // program row is one the coach may move an account off.
  it("studentAccounts: ownProgramRow only on THIS community's program row, never another's", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    const program = (id: string, brandId: string) => ({ id, name: `${brandId} Program`, archivedAt: null, brandId, brand: { orgType: "COMMUNITY" } });
    mockPrisma.connectedAccount.findMany.mockResolvedValueOnce([
      { id: "acc-own", platform: "TIKTOK", username: "alice.ugm", platformUserId: "tt-1", provider: "POST_FOR_ME", campaignId: "d-prog", needsReauthAt: null, campaign: program("d-prog", "community-1") },
      { id: "acc-other", platform: "INSTAGRAM", username: "alice.cat", platformUserId: "ig-2", provider: "POST_FOR_ME", campaignId: "d-prog-2", needsReauthAt: null, campaign: program("d-prog-2", "community-2") },
      { id: "acc-deal", platform: "YOUTUBE", username: "alice.yt", platformUserId: "yt-1", provider: "POST_FOR_ME", campaignId: "d1", needsReauthAt: null, campaign: { id: "d1", name: "Spring Push", archivedAt: null, brandId: null, brand: null } },
    ]);
    const body = await (await GET(req(), params("creator-a"))).json();
    const flags = (body.studentAccounts as { id: string; onProgramRow: boolean; ownProgramRow: boolean }[]).map(
      ({ id, onProgramRow, ownProgramRow }) => ({ id, onProgramRow, ownProgramRow }),
    );
    expect(flags).toEqual([
      { id: "acc-own", onProgramRow: true, ownProgramRow: true },
      { id: "acc-other", onProgramRow: true, ownProgramRow: false },
      { id: "acc-deal", onProgramRow: false, ownProgramRow: false },
    ]);
  });

  // 2026-11-04 (owner: "just have their ugc deals show up and then each ugc
  // deal when I clikck into it has their accounts or lets me link their
  // accounts"): every deal an account may be linked to, with its flags and the
  // number of the student's live accounts on it.
  it("activeDeals: read for this community and member, counted over the student's own accounts", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.connectedAccount.findMany.mockResolvedValueOnce([
      { id: "acc-a", platform: "INSTAGRAM", username: "alice", platformUserId: "ig-1", provider: "POST_FOR_ME", campaignId: "d1", needsReauthAt: null, campaign: { id: "d1", name: "Spring Push", archivedAt: null } },
      // A legacy partner row is not one of their accounts: it is never counted.
      { id: "acc-p", platform: "INSTAGRAM", username: "partner", platformUserId: "partner:partner", provider: "PARTNER", campaignId: "d1", needsReauthAt: null, campaign: { id: "d1", name: "Spring Push", archivedAt: null } },
    ]);
    const rows = [{ ...DEAL, editable: true, brandSponsored: false, accountCount: 1 }];
    mockCoachActiveDeals.mockResolvedValueOnce(rows);
    const body = await (await GET(req(), params("creator-a"))).json();
    // The deals, their flags and counts are lib/org/member-account-edit.ts's
    // (lib/org/__tests__/member-account-edit.test.ts); the route hands it the
    // student's accounts, partner rows already dropped.
    expect(mockCoachActiveDeals).toHaveBeenCalledWith({ orgId: "community-1", orgKind: "COMMUNITY" }, "creator-a", [
      expect.objectContaining({ id: "acc-a", campaignId: "d1" }),
    ]);
    expect(body.activeDeals).toEqual(rows);
  });
});

// 2026-11-05 (owner: "Please make sure all the information on there is
// accurate, including: how things sync up; when things sync up"): each account's
// last sync and failure state, the community program row, twin rows, partner
// rows, how fresh the page is, and the daily sync hour.
describe("GET /api/community/creators/[id] · sync health, program row, twins", () => {
  const T = (iso: string) => new Date(iso);
  beforeEach(() => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([{ creatorId: "creator-a" }]);
    mockPrisma.user.findMany.mockResolvedValue([{ id: "creator-a", name: "Alice", image: null }]);
  });
  const programRow = { id: "prog", name: "User Generated Motion UGC Program", archivedAt: null, brand: { orgType: "COMMUNITY" } };
  const higgs = { id: "higgs", name: "Higgsfield", archivedAt: null, brand: { orgType: "BRAND" } };
  const acct = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    platform: "TIKTOK",
    username: id,
    platformUserId: null,
    provider: "POST_FOR_ME",
    campaignId: null,
    campaign: null,
    needsReauthAt: null,
    syncOkAt: null,
    syncErrorAt: null,
    syncErrorKind: null,
    syncFailingSince: null,
    syncFailCount: 0,
    ...over,
  });

  it("an account on the community program row: no chip, and onProgramRow (acceptance example 3)", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValueOnce([
      acct("acc-p", { campaignId: "prog", campaign: programRow }),
      acct("acc-h", { campaignId: "higgs", campaign: higgs }),
    ]);
    const body = await (await GET(req(), params("creator-a"))).json();
    expect(body.campaignOptions).toEqual([{ id: "higgs", name: "Higgsfield" }]);
    const byId = Object.fromEntries(body.studentAccounts.map((a: { id: string }) => [a.id, a]));
    expect(byId["acc-p"].onProgramRow).toBe(true);
    expect(byId["acc-h"].onProgramRow).toBe(false);
    const select = mockPrisma.connectedAccount.findMany.mock.calls[0][0].select;
    expect(select.campaign.select.brand).toEqual({ select: { orgType: true } });
  });

  it("two live rows sharing a platformPostId carry one twinGroup, the smallest id (acceptance example 4)", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValueOnce([
      acct("acc-2", { username: "quadri", campaignId: "higgs", campaign: higgs }),
      acct("acc-1", { username: "quadri" }),
      acct("acc-3", { username: "other" }),
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp("x1", "TIKTOK", 10, { accountId: "acc-1", platformPostId: "v-1" }),
      pp("x2", "TIKTOK", 10, { accountId: "acc-2", platformPostId: "v-1" }),
      pp("x3", "TIKTOK", 10, { accountId: "acc-3", platformPostId: "v-9" }),
    ]);
    const body = await (await GET(req(), params("creator-a"))).json();
    const twin = Object.fromEntries(body.studentAccounts.map((a: { id: string; twinGroup: string | null }) => [a.id, a.twinGroup]));
    expect(twin).toEqual({ "acc-1": "acc-1", "acc-2": "acc-1", "acc-3": null });
  });

  it("sync health per account: syncOkAt, else the newest viewsSyncedAt; failing state passes through", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValueOnce([
      acct("acc-ok", { syncOkAt: T("2026-11-05T06:00:00Z") }),
      acct("acc-old", {}),
      acct("acc-bad", {
        syncErrorAt: T("2026-11-04T06:00:00Z"),
        syncErrorKind: "deferred",
        syncFailingSince: T("2026-11-03T06:00:00Z"),
        syncFailCount: 2,
      }),
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp("a1", "TIKTOK", 1, { accountId: "acc-old", viewsSyncedAt: T("2026-11-01T06:00:00Z") }),
      pp("a2", "TIKTOK", 1, { accountId: "acc-old", viewsSyncedAt: T("2026-11-02T06:00:00Z") }),
      pp("a3", "TIKTOK", 1, { accountId: "acc-ok", viewsSyncedAt: T("2026-10-01T06:00:00Z") }),
    ]);
    const body = await (await GET(req(), params("creator-a"))).json();
    const sync = Object.fromEntries(body.studentAccounts.map((a: { id: string; sync: unknown }) => [a.id, a.sync]));
    expect(sync).toEqual({
      "acc-ok": { lastSyncedAt: "2026-11-05T06:00:00.000Z", failingSince: null, errorKind: null, failCount: 0 },
      "acc-old": { lastSyncedAt: "2026-11-02T06:00:00.000Z", failingSince: null, errorKind: null, failCount: 0 },
      "acc-bad": { lastSyncedAt: null, failingSince: "2026-11-03T06:00:00.000Z", errorKind: "deferred", failCount: 2 },
    });
    // dataAsOf: the oldest last sync over the live accounts that have posts.
    expect(body.dataAsOf).toBe("2026-11-02T06:00:00.000Z");
    expect(body.dailySyncHourUtc).toBe(7);
    // creator.accounts carries the same facts.
    expect(body.creator.accounts.find((a: { username: string }) => a.username === "acc-bad").sync.failCount).toBe(2);
    // The five health columns are selected; never a token column.
    const select = mockPrisma.connectedAccount.findMany.mock.calls[0][0].select;
    for (const col of ["syncOkAt", "syncErrorAt", "syncErrorKind", "syncFailingSince", "syncFailCount"]) expect(select[col]).toBe(true);
    for (const secret of CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS) expect(select[secret]).toBeUndefined();
  });

  it("partner rows: out of studentAccounts and dataAsOf, listed in partnerAccounts, never twins", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValueOnce([
      acct("acc-l", { platform: "INSTAGRAM", username: "alice", syncOkAt: T("2026-11-05T06:00:00Z") }),
      acct("acc-p", { platform: "INSTAGRAM", username: "alice.boosted", provider: "PARTNER" }),
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp("b1", "INSTAGRAM", 1, { accountId: "acc-l", platformPostId: "ig-1" }),
      pp("b2", "INSTAGRAM", 1, { accountId: "acc-p", platformPostId: "ig-1", viewsSyncedAt: T("2026-10-20T00:00:00Z") }),
    ]);
    const body = await (await GET(req(), params("creator-a"))).json();
    expect(body.studentAccounts.map((a: { id: string }) => a.id)).toEqual(["acc-l"]);
    expect(body.studentAccounts[0].twinGroup).toBeNull();
    expect(body.partnerAccounts).toEqual([
      { id: "acc-p", platform: "INSTAGRAM", username: "alice.boosted", lastSyncedAt: "2026-10-20T00:00:00.000Z" },
    ]);
    expect(body.dataAsOf).toBe("2026-11-05T06:00:00.000Z");
    const serialized = JSON.stringify(body.partnerAccounts);
    for (const field of CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS) expect(serialized).not.toContain(field);
  });

  it("cross-platform rows sharing a platformPostId string never twin; a three-row chain gets one id", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValueOnce([
      acct("acc-c"),
      acct("acc-a"),
      acct("acc-b"),
      acct("acc-ig", { platform: "INSTAGRAM" }),
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // a-b share v-1, b-c share v-2: one chain, one group, id = smallest.
      pp("q1", "TIKTOK", 1, { accountId: "acc-a", platformPostId: "v-1" }),
      pp("q2", "TIKTOK", 1, { accountId: "acc-b", platformPostId: "v-1" }),
      pp("q3", "TIKTOK", 1, { accountId: "acc-b", platformPostId: "v-2" }),
      pp("q4", "TIKTOK", 1, { accountId: "acc-c", platformPostId: "v-2" }),
      // Same id string on an Instagram row: never a twin of the TikTok rows.
      pp("q5", "INSTAGRAM", 1, { accountId: "acc-ig", platformPostId: "v-1" }),
    ]);
    const body = await (await GET(req(), params("creator-a"))).json();
    const twin = Object.fromEntries(body.studentAccounts.map((a: { id: string; twinGroup: string | null }) => [a.id, a.twinGroup]));
    expect(twin).toEqual({ "acc-a": "acc-a", "acc-b": "acc-a", "acc-c": "acc-a", "acc-ig": null });
  });

  it("creator.accounts chip: a failing twin wins, a partner row never lends health, profileUrl is the last row's", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValueOnce([
      // Two live rows of one YouTube handle with DIFFERENT profile links: the
      // FIRST is failing, the LAST is healthy. Health = the failing one;
      // profileUrl = the last row's (unchanged rule).
      acct("acc-1", { platform: "YOUTUBE", username: "quadri", platformUserId: "UC_one_aaaaaaaaaaaaaaaaa", syncErrorKind: "auth", syncFailingSince: T("2026-11-03T06:00:00Z"), syncFailCount: 4 }),
      acct("acc-2", { platform: "YOUTUBE", username: "quadri", platformUserId: "UC_two_bbbbbbbbbbbbbbbbb", syncOkAt: T("2026-11-05T06:00:00Z") }),
      // A live row plus a PARTNER row on the same handle: the partner row has a
      // newer post refresh and no failures, and still never lends health.
      acct("acc-h", { username: "alice", syncOkAt: T("2026-11-01T06:00:00Z") }),
      acct("acc-pp", { username: "alice", provider: "PARTNER" }),
      // A handle held only by a partner row reports no sync.
      acct("acc-p", { platform: "INSTAGRAM", username: "boosted", provider: "PARTNER", syncOkAt: T("2026-11-05T06:00:00Z") }),
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp("t1", "YOUTUBE", 1, { accountId: "acc-1", platformPostId: "v-1" }),
      pp("t2", "YOUTUBE", 1, { accountId: "acc-2", platformPostId: "v-1" }),
      pp("t3", "TIKTOK", 1, { accountId: "acc-pp", platformPostId: "p-1", viewsSyncedAt: T("2026-11-05T09:00:00Z") }),
    ]);
    const body = await (await GET(req(), params("creator-a"))).json();
    const chips = Object.fromEntries(body.creator.accounts.map((a: { username: string }) => [a.username, a]));
    expect(chips.quadri.profileUrl).toContain("UC_two_bbbbbbbbbbbbbbbbb");
    expect(chips.quadri.profileUrl).not.toContain("UC_one_aaaaaaaaaaaaaaaaa");
    expect(chips.quadri).toMatchObject({
      sync: { failingSince: "2026-11-03T06:00:00.000Z", errorKind: "auth", failCount: 4 },
      twinGroup: "acc-1",
    });
    expect(chips.alice.sync).toEqual({ lastSyncedAt: "2026-11-01T06:00:00.000Z", failingSince: null, errorKind: null, failCount: 0 });
    expect(chips.boosted.sync).toEqual({ lastSyncedAt: null, failingSince: null, errorKind: null, failCount: 0 });
    expect(chips.boosted.profileUrl).toBe("https://www.instagram.com/boosted/");
  });

  it("dataAsOf is null when any live account with posts has no sync time", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValueOnce([
      acct("acc-ok", { syncOkAt: T("2026-11-05T06:00:00Z") }),
      acct("acc-never"),
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp("n1", "TIKTOK", 1, { accountId: "acc-ok" }),
      pp("n2", "TIKTOK", 1, { accountId: "acc-never" }),
    ]);
    const body = await (await GET(req(), params("creator-a"))).json();
    expect(body.dataAsOf).toBeNull();
  });

  it("dataAsOf is null when no account with posts has a sync time", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValueOnce([acct("acc-a")]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    const body = await (await GET(req(), params("creator-a"))).json();
    expect(body.dataAsOf).toBeNull();
  });
});
