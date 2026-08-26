/**
 * Integration tests for GET /api/community/creators (the creator-list CARD-GRID
 * roster — Feature 1). Exercised through the REAL handler.
 *
 * Contract under test (tmp/community-features-plan-2026-07.md §3.1):
 *  - TENANCY: the roster is scoped SERVER-SIDE to the leader's session-resolved
 *    communityId — there is no request param/body, so a leader of A can never
 *    fetch B's roster. A non-leader → the guard's 403 (no queries run).
 *  - DEALS: a route-specific Campaign query that SELECTS `userId` maps each
 *    creator's own campaigns to their card — never cross-assigned (F9).
 *  - ABOUT: creator-owned headline/bio precede the marketplace fallback.
 *  - CANONICAL URL: derived from `User.marketplaceSlug` for a non-hidden
 *    CREATOR; a hidden creator's canonical link is gated (null); a legacy
 *    `javascript:` membership URL is dropped, never rendered.
 *  - ROSTER BOUND: the member fan-out is DB-capped (`take`), deterministic, and
 *    flags truncation.
 *  - MONEY-FREE: no earnings anywhere (CR-8).
 *
 * Only prisma + the leader guard + the image resolver are mocked; the real
 * `aggregateMembers`, `buildProfileUrlMap`, and `getMarketplaceAbout` run.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock the community leader guard ─────────────────────────────────────────
const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

// ── Mock Prisma ─────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  user: { findMany: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  portfolio: { findMany: vi.fn() },
  progressLogEntry: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/community/creators/route";

const leaderOk = {
  userId: "leader-1",
  communityId: "community-A",
  communityName: "Creator Catalyst",
  teamRole: "OWNER" as const,
  opportunitiesEnabled: true,
  error: null,
};

function stubLeader(overrides: Partial<typeof leaderOk> = {}) {
  mockRequireCommunityLeader.mockResolvedValue({ ...leaderOk, ...overrides });
}

/** Roster membership rows for the leader's community. */
function roster(...creatorIds: string[]) {
  mockPrisma.brandMembership.findMany.mockImplementation((args: any) => {
    // The roster fan-out carries `take`; the portfolio-URL query does not.
    if (args?.take) {
      return Promise.resolve(creatorIds.map((creatorId) => ({ creatorId })));
    }
    // Portfolio-URL query (brandId + creatorId in): return the stubbed values.
    return Promise.resolve(portfolioRows);
  });
}

let portfolioRows: {
  creatorId: string;
  portfolioUrl: string | null;
  status?: { id: string; label: string; color: string } | null;
  trackerLight?: string | null;
  trackerStartDate?: Date | null;
  trackerMilestone?: string | null;
  trackerNotes?: string | null;
  trackerPhase?: { id: string; label: string; sortOrder: number } | null;
}[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  portfolioRows = [];
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
  mockPrisma.portfolio.findMany.mockResolvedValue([]);
  mockPrisma.progressLogEntry.findMany.mockResolvedValue([]);
});

describe("GET /api/community/creators · auth / tenancy", () => {
  it("propagates the guard 403 for a non-leader and runs NO queries", async () => {
    const forbidden = new Response(JSON.stringify({ error: "x" }), {
      status: 403,
    });
    mockRequireCommunityLeader.mockResolvedValue({
      userId: null,
      communityId: null,
      communityName: null,
      teamRole: null,
      opportunitiesEnabled: false,
      error: forbidden,
    });

    const res = await GET();
    expect(res).toBe(forbidden);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
  });

  it("scopes the roster to the SESSION communityId — no client override possible", async () => {
    stubLeader({ communityId: "community-A" });
    roster("creator-a");
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "creator-a", name: "Alice", image: null, role: "CREATOR", marketplaceHidden: false, marketplaceSlug: null, creatorHeadline: null, creatorBio: null },
    ]);

    await GET();

    // GET takes NO argument — there is no request-supplied communityId at all.
    expect(GET.length).toBe(0);

    // The roster fan-out is scoped to the leader's community.
    const rosterCall = mockPrisma.brandMembership.findMany.mock.calls.find(
      (c) => c[0]?.take,
    );
    expect(rosterCall![0].where.brandId).toBe("community-A");
    // The portfolio-URL query is also scoped to the leader's community.
    const portfolioCall = mockPrisma.brandMembership.findMany.mock.calls.find(
      (c) => !c[0]?.take,
    );
    expect(portfolioCall![0].where.brandId).toBe("community-A");
    // UGC DEALS query excludes EVERY community's own program campaign, not just
    // the viewing one. Each community auto-creates a "<Community> UGC Program"
    // campaign per member with brandId = the community, so a member who belongs
    // to a second community used to get that community's membership vehicle
    // rendered as a deal chip (owner, 2026-08-20). The predicate is stated
    // positively on the brand's org type, which subsumes the old
    // `NOT: { brandId: <viewing community> }`.
    const dealsCall = mockPrisma.campaign.findMany.mock.calls.find(
      (c) => c[0]?.where?.archivedAt === null,
    );
    expect(dealsCall![0].where.brand).toEqual({ orgType: "BRAND" });
    expect(dealsCall![0].where.NOT).toBeUndefined();
  });

  it("a leader of a DIFFERENT community only ever queries THAT community", async () => {
    stubLeader({ communityId: "community-B" });
    roster("creator-z");
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "creator-z", name: "Zed", image: null, role: "CREATOR", marketplaceHidden: false, marketplaceSlug: null, creatorHeadline: null, creatorBio: null },
    ]);

    await GET();

    for (const call of mockPrisma.brandMembership.findMany.mock.calls) {
      expect(call[0].where.brandId).toBe("community-B");
    }
  });
});

describe("GET /api/community/creators · empty community", () => {
  it("returns an empty creators array + truncated:false (200)", async () => {
    stubLeader();
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.communityName).toBe("Creator Catalyst");
    expect(body.creators).toEqual([]);
    expect(body.truncated).toBe(false);
    // No members → no downstream fan-out.
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/creators · card fields", () => {
  beforeEach(() => {
    stubLeader();
    roster("creator-a", "creator-b");
    mockPrisma.user.findMany.mockResolvedValue([
      {
        id: "creator-a",
        name: "Alice",
        image: null,
        role: "CREATOR",
        marketplaceHidden: false,
        marketplaceSlug: "alice",
        creatorHeadline: "UGC for beauty brands",
        creatorBio: "I make skincare demos.",
      },
      {
        id: "creator-b",
        name: "Bob",
        image: null,
        role: "CREATOR",
        marketplaceHidden: true, // hidden → canonical link gated
        marketplaceSlug: "bob",
        creatorHeadline: null,
        creatorBio: null,
      },
    ]);
  });

  it("carries NO earnings/pay field anywhere (money-free, CR-8)", async () => {
    const res = await GET();
    const body = await res.json();
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("totalEarnings");
    expect(serialized).not.toContain("earnings");
    // The deals Campaign query never selects pay columns.
    const dealsCall = mockPrisma.campaign.findMany.mock.calls.find(
      (c) => c[0]?.where?.archivedAt === null,
    );
    expect(dealsCall![0].select.paymentPerVideo).toBeUndefined();
    expect(dealsCall![0].select.cpmRate).toBeUndefined();
  });

  it("assigns each creator ONLY their own deals (Campaign.userId join, F9)", async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        userId: "creator-a",
        name: "Summer Drop",
        brandId: "brand-x",
        brand: { brandName: "BrandX", name: null },
      },
      {
        userId: "creator-b",
        name: "Holiday Push",
        brandId: "brand-y",
        brand: { brandName: "BrandY", name: null },
      },
    ]);

    const res = await GET();
    const body = await res.json();
    const byId = Object.fromEntries(
      body.creators.map((c: { creatorId: string }) => [c.creatorId, c]),
    );

    // Alice sees ONLY her deal; Bob sees ONLY his — never cross-assigned.
    expect(byId["creator-a"].deals).toEqual([
      { campaignName: "Summer Drop", brandName: "BrandX" },
    ]);
    expect(byId["creator-b"].deals).toEqual([
      { campaignName: "Holiday Push", brandName: "BrandY" },
    ]);

    // The deals query MUST select userId (without it, rows can't be assigned).
    const dealsCall = mockPrisma.campaign.findMany.mock.calls.find(
      (c) => c[0]?.where?.archivedAt === null,
    );
    expect(dealsCall![0].select.userId).toBe(true);
    expect(dealsCall![0].where.brandId).toEqual({ not: null });
  });

  it("About: creator-owned headline/bio take precedence over the marketplace fallback", async () => {
    // A listed portfolio exists for Alice, but her OWN creatorHeadline/Bio win.
    mockPrisma.portfolio.findMany.mockResolvedValue([
      {
        userId: "creator-a",
        headline: "Marketplace headline",
        formData: { displayName: "Alice", preferredSlug: "alice", tagline: "tag", bio: "market bio", niches: ["beauty"], handles: [{ platform: "TIKTOK", handle: "alice" }] },
      },
    ]);
    const res = await GET();
    const body = await res.json();
    const alice = body.creators.find((c: any) => c.creatorId === "creator-a");
    expect(alice.about).toEqual({
      headline: "UGC for beauty brands",
      bio: "I make skincare demos.",
    });
  });

  it("canonical portfolio URL from marketplaceSlug for a non-hidden CREATOR; hidden creator is gated", async () => {
    const res = await GET();
    const body = await res.json();
    const alice = body.creators.find((c: any) => c.creatorId === "creator-a");
    const bob = body.creators.find((c: any) => c.creatorId === "creator-b");
    // Non-hidden creator with a slug → canonical relative URL.
    expect(alice.portfolioUrl).toBe("/portfolio/alice");
    // Hidden creator (has a slug) → link gated to null.
    expect(bob.portfolioUrl).toBeNull();
  });

  it("BrandMembership.portfolioUrl takes precedence over the canonical slug URL", async () => {
    portfolioRows = [
      { creatorId: "creator-a", portfolioUrl: "https://folio.example/alice" },
    ];
    const res = await GET();
    const body = await res.json();
    const alice = body.creators.find((c: any) => c.creatorId === "creator-a");
    expect(alice.portfolioUrl).toBe("https://folio.example/alice");
  });

  it("drops a legacy javascript: membership URL and falls back to the canonical slug", async () => {
    portfolioRows = [
      { creatorId: "creator-a", portfolioUrl: "javascript:alert(document.cookie)" },
    ];
    const res = await GET();
    const body = await res.json();
    const alice = body.creators.find((c: any) => c.creatorId === "creator-a");
    // The javascript: URL is NEVER emitted; falls back to the safe canonical URL.
    expect(alice.portfolioUrl).toBe("/portfolio/alice");
    expect(JSON.stringify(body)).not.toContain("javascript:");
  });

  it("drops a legacy data: membership URL for a hidden creator (no unsafe href, no fallback)", async () => {
    portfolioRows = [
      { creatorId: "creator-b", portfolioUrl: "data:text/html,<script>1</script>" },
    ];
    const res = await GET();
    const body = await res.json();
    const bob = body.creators.find((c: any) => c.creatorId === "creator-b");
    // data: URL dropped AND canonical gated (hidden) → null.
    expect(bob.portfolioUrl).toBeNull();
    expect(JSON.stringify(body)).not.toContain("data:text/html");
  });

  it("builds handle chips + platform set from live connected accounts only", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { id: "acc1", userId: "creator-a", platform: "INSTAGRAM", username: "alice_ig", platformUserId: null },
      { id: "acc2", userId: "creator-a", platform: "TIKTOK", username: "alice_tt", platformUserId: null },
    ]);
    const res = await GET();
    const body = await res.json();
    const alice = body.creators.find((c: any) => c.creatorId === "creator-a");
    expect(alice.platforms).toEqual(["INSTAGRAM", "TIKTOK"]);
    expect(alice.connectedAccountCount).toBe(2);
    expect(alice.accounts.map((a: any) => a.username).sort()).toEqual([
      "alice_ig",
      "alice_tt",
    ]);
    // Only live accounts are queried.
    const caCall = mockPrisma.connectedAccount.findMany.mock.calls[0][0];
    expect(caCall.where.disconnectedAt).toBeNull();
  });

  it("collapses two live rows for the same platform + handle into one chip", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      {
        id: "outstand",
        userId: "creator-a",
        platform: "INSTAGRAM",
        username: "quadtradewayz",
        platformUserId: "out-1",
        provider: "OUTSTAND",
        tokenExpiresAt: null,
        needsReauthAt: null,
      },
      {
        id: "pfm",
        userId: "creator-a",
        platform: "INSTAGRAM",
        username: "quadtradewayz",
        platformUserId: "pfm-1",
        provider: "POST_FOR_ME",
        tokenExpiresAt: null,
        needsReauthAt: null,
      },
    ]);
    const res = await GET();
    const body = await res.json();
    const alice = body.creators.find((c: any) => c.creatorId === "creator-a");
    expect(alice.accounts).toHaveLength(1);
    expect(alice.connectedAccountCount).toBe(1);
    expect(alice.accounts[0]).toMatchObject({
      platform: "INSTAGRAM",
      username: "quadtradewayz",
    });
  });

  it("threads the membership's org-assigned status into the card row", async () => {
    portfolioRows = [
      {
        creatorId: "creator-a",
        portfolioUrl: null,
        status: { id: "s1", label: "Onboarding", color: "#112233" },
      },
    ];
    const res = await GET();
    const body = await res.json();
    const alice = body.creators.find((c: any) => c.creatorId === "creator-a");
    const bob = body.creators.find((c: any) => c.creatorId === "creator-b");
    expect(alice.status).toEqual({
      id: "s1",
      label: "Onboarding",
      color: "#112233",
    });
    // No assignment → null (and legacy rows without the relation stay null).
    expect(bob.status).toBeNull();

    // The status comes from the SAME membership read as portfolioUrl (no N+1):
    // the non-take membership query selects the status relation.
    const portfolioCall = mockPrisma.brandMembership.findMany.mock.calls.find(
      (c) => !c[0]?.take,
    );
    expect(portfolioCall![0].select.status).toEqual({
      select: { id: true, label: true, color: true },
    });
  });

  it("threads the membership's progress-tracker fields into the card row", async () => {
    portfolioRows = [
      {
        creatorId: "creator-a",
        portfolioUrl: null,
        trackerLight: "RED",
        trackerStartDate: new Date("2026-07-01T00:00:00.000Z"),
        trackerMilestone: "Post first video",
        trackerNotes: "Blocked on account connect",
        trackerPhase: { id: "p1", label: "Onboarding", sortOrder: 0 },
      },
    ];
    const res = await GET();
    const body = await res.json();
    const alice = body.creators.find((c: any) => c.creatorId === "creator-a");
    const bob = body.creators.find((c: any) => c.creatorId === "creator-b");
    expect(alice.tracker).toEqual({
      light: "RED",
      startDate: "2026-07-01T00:00:00.000Z",
      milestone: "Post first video",
      notes: "Blocked on account connect",
      phase: { id: "p1", label: "Onboarding", sortOrder: 0 },
    });
    // A member with no tracker data → an all-null tracker payload.
    expect(bob.tracker).toEqual({
      light: null,
      startDate: null,
      milestone: null,
      notes: null,
      phase: null,
    });

    // The tracker fields ride the SAME membership read as portfolioUrl (no N+1):
    // the non-take membership query selects the phase relation + tracker columns.
    const portfolioCall = mockPrisma.brandMembership.findMany.mock.calls.find(
      (c) => !c[0]?.take,
    );
    expect(portfolioCall![0].select.trackerPhase).toEqual({
      select: { id: true, label: true, sortOrder: true },
    });
    expect(portfolioCall![0].select.trackerLight).toBe(true);
  });

  it("threads the member's latest progress-log entry into the card row (null when none, truncated preview otherwise)", async () => {
    mockPrisma.progressLogEntry.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        authorRole: "LEADER",
        entryDate: new Date("2026-07-22T00:00:00.000Z"),
        body: "Checked in with Alice — on track",
      },
    ]);
    const res = await GET();
    const body = await res.json();
    const alice = body.creators.find((c: any) => c.creatorId === "creator-a");
    const bob = body.creators.find((c: any) => c.creatorId === "creator-b");
    expect(alice.latestEntry).toEqual({
      authorRole: "LEADER",
      entryDate: "2026-07-22T00:00:00.000Z",
      bodyPreview: "Checked in with Alice — on track",
    });
    expect(bob.latestEntry).toBeNull();

    const call = mockPrisma.progressLogEntry.findMany.mock.calls[0][0];
    expect(call.where).toEqual({
      brandId: "community-A",
      creatorId: { in: ["creator-a", "creator-b"] },
    });
    expect(call.distinct).toEqual(["creatorId"]);
  });

  it("never leaks another creator's latest entry onto the wrong row", async () => {
    mockPrisma.progressLogEntry.findMany.mockResolvedValue([
      {
        creatorId: "creator-a",
        authorRole: "MEMBER",
        entryDate: new Date("2026-07-22T00:00:00.000Z"),
        body: "Alice's own update",
      },
    ]);
    const res = await GET();
    const body = await res.json();
    const bob = body.creators.find((c: any) => c.creatorId === "creator-b");
    expect(bob.latestEntry).toBeNull();
  });
});

describe("GET /api/community/creators · roster bound", () => {
  it("enforces a DB-capped, deterministic fan-out and flags truncation", async () => {
    stubLeader();
    const ids = Array.from({ length: 501 }, (_, i) => `creator-${String(i).padStart(4, "0")}`);
    roster(...ids);
    mockPrisma.user.findMany.mockResolvedValue([]); // downstream detail irrelevant here

    const res = await GET();
    const body = await res.json();

    // Truncation flagged for a >cap roster.
    expect(body.truncated).toBe(true);

    // The cap lives IN the query (take = cap + 1) with a deterministic order —
    // never a JS slice on an unbounded read.
    const rosterCall = mockPrisma.brandMembership.findMany.mock.calls.find(
      (c) => c[0]?.take,
    );
    expect(rosterCall![0].take).toBe(501);
    expect(rosterCall![0].orderBy).toEqual({ creatorId: "asc" });

    // Only the first 500 ids are fanned out downstream.
    const userCall = mockPrisma.user.findMany.mock.calls.find(
      (c) => Array.isArray(c[0]?.where?.id?.in),
    );
    expect(userCall![0].where.id.in).toHaveLength(500);
  });
});
