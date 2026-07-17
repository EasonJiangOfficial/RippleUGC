/**
 * Integration + SECURITY tests for GET /api/campaigns/[id]/analytics
 * (the CREATOR-FACING per-campaign analytics bundle).
 *
 * Uses the REAL aggregation (`buildCampaignAnalytics` → the real money-free
 * community aggregators + the real viewer-earnings calc) and the REAL
 * `isBrandSponsoredCampaign` against a mocked Prisma + mocked session/
 * acting-user, so the full request path — authz, eligibility, campaign scoping,
 * MONEY-STRIPPING for peers, and EMAIL-STRIPPING — is exercised end-to-end.
 *
 * The Prisma post mock FILTERS a fixture set by the where clause it receives
 * (campaignId / userId / postedAt / excludeFromEarnings / mediaType), so if the
 * implementation ever dropped a campaign scope, out-of-campaign fixture posts
 * WOULD leak into the payload and the totals assertions would fail.
 *
 * Coverage:
 *  - AUTHZ: 401 unauthenticated; 404 missing campaign; 403 for a creator NOT on
 *    this campaign (IDOR); 200 for a participant, the owner, and the brand.
 *  - IMPERSONATION: "View as" serves the impersonated creator's analytics, and
 *    the SCOPE check 403s an impersonating leader whose org does NOT control
 *    this campaign (allows the brand itself and its team managers).
 *  - ELIGIBILITY: own (no brandId) → not eligible; COMMUNITY org → not
 *    eligible; SOLO cohort → STILL eligible (self analytics render at 1).
 *  - MONEY: deep-walk over the serialized response — the ONLY money-flavored
 *    key anywhere is `analytics.hero.viewerEarnings`, and its value is computed
 *    from the VIEWER's posts only (never a peer's, override-first honored).
 *  - EMAIL: deep-walk — NO key containing "email" exists anywhere.
 *  - SCOPING: posts from the cohort's OTHER campaigns never leak in; every
 *    PlatformPost read is campaign-scoped (never widened to a brand scope).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock session ──────────────────────────────────────────────────────────
const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

// ── Mock acting-user (impersonation-aware resolver) ────────────────────────
const mockResolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: (...args: unknown[]) => mockResolveActingUserId(...args),
}));

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  campaign: { findUnique: vi.fn() },
  connectedAccount: { findFirst: vi.fn(), findMany: vi.fn() },
  user: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  brandTeamMember: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// ── Mock image resolver (identity passthrough) ─────────────────────────────
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/campaigns/[id]/analytics/route";

const CAMPAIGN = "camp-1";
const OTHER_CAMPAIGN = "camp-2";
const BRAND = "brand-1";
const OWNER = "creator-owner";
const VIEWER = "creator-viewer";
const OTHER = "creator-other";

function ctx(id = CAMPAIGN) {
  return { params: Promise.resolve({ id }) };
}

function req(url = "http://t/") {
  return new NextRequest(url);
}

/** A brand-sponsored campaign (brandId set, brand orgType = BRAND). */
const brandCampaign = {
  id: CAMPAIGN,
  userId: OWNER,
  brandId: BRAND,
  brand: { orgType: "BRAND" },
};

/** THIS campaign's pay config (the viewer-earnings read), rate $10/video. */
const payConfig = {
  paymentPerVideo: 10,
  basePayMinViews: 0,
  viewBonuses: [],
  viewBonusMode: "REPLACE",
  connectedAccounts: [{ id: `acc-${VIEWER}-${CAMPAIGN}` }],
};

/** Wire campaign.findUnique for BOTH selects (route authz + pay config). */
function setCampaign(routeRow: unknown, config: unknown = payConfig) {
  mockPrisma.campaign.findUnique.mockImplementation(
    (args: { select?: Record<string, unknown> }) => {
      if (args?.select?.paymentPerVideo) return Promise.resolve(config);
      return Promise.resolve(routeRow);
    },
  );
}

/** Authenticated as `id`, acting as self. */
function authAs(id: string) {
  mockRequireSession.mockResolvedValue({ userId: id, error: null });
  mockResolveActingUserId.mockResolvedValue({
    actingUserId: id,
    impersonating: false,
    error: null,
  });
}

/** Two distinct live creators on the campaign (VIEWER + OTHER). */
function twoCreatorsOnCampaign() {
  mockPrisma.connectedAccount.findMany.mockResolvedValue([
    { userId: VIEWER },
    { userId: OTHER },
  ]);
  mockPrisma.user.findMany.mockResolvedValue([
    { id: VIEWER, name: "Me", image: null },
    { id: OTHER, name: "Other", image: null },
  ]);
}

// ── Fixture posts + a where-clause-honoring PlatformPost mock ──────────────

interface FixturePost {
  id: string;
  campaignId: string; // campaign the post's account is attached to
  userId: string; // account owner
  platform: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date | null;
  mediaType: string;
  excludeFromEarnings: boolean;
  manualEarningsOverride: number | null;
  unifiedVideoId: string | null;
}

function mkPost(
  id: string,
  userId: string,
  views: number,
  extra: Partial<FixturePost> = {},
): FixturePost {
  return {
    id,
    campaignId: CAMPAIGN,
    userId,
    platform: "INSTAGRAM",
    viewCount: views,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date("2026-01-01T00:00:00Z"),
    mediaType: "VIDEO",
    excludeFromEarnings: false,
    manualEarningsOverride: null,
    unifiedVideoId: null,
    ...extra,
  };
}

/** Project a fixture row through the Prisma `select` the caller passed. */
function project(
  p: FixturePost,
  select: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (select.id) out.id = p.id;
  if (select.platformPostId) out.platformPostId = p.id;
  if (select.platform) out.platform = p.platform;
  if (select.mediaUrl) out.mediaUrl = null;
  if (select.caption) out.caption = null;
  if (select.viewCount) out.viewCount = p.viewCount;
  if (select.likeCount) out.likeCount = p.likeCount;
  if (select.commentCount) out.commentCount = p.commentCount;
  if (select.postedAt) out.postedAt = p.postedAt;
  if (select.connectedAccountId)
    out.connectedAccountId = `acc-${p.userId}-${p.campaignId}`;
  if (select.manualEarningsOverride)
    out.manualEarningsOverride = p.manualEarningsOverride;
  if (select.connectedAccount) {
    const sel = (select.connectedAccount as { select?: Record<string, unknown> })
      .select ?? {};
    const acc: Record<string, unknown> = {};
    if (sel.userId) acc.userId = p.userId;
    if (sel.username) acc.username = `${p.userId}-handle`;
    out.connectedAccount = acc;
  }
  if (select.unifiedVideoLink)
    out.unifiedVideoLink = p.unifiedVideoId
      ? { unifiedVideoId: p.unifiedVideoId }
      : null;
  return out;
}

/**
 * Install a PlatformPost mock that FILTERS the fixture set by the where clause
 * it receives — campaign scope, user scope, window, earnings-exclusion and
 * media-type — so an implementation that dropped a scope would visibly leak
 * out-of-scope fixture rows into the response.
 */
function setPosts(posts: FixturePost[]) {
  mockPrisma.platformPost.findMany.mockImplementation(
    (args: {
      where?: Record<string, unknown>;
      select?: Record<string, unknown>;
    }) => {
      const where = args?.where ?? {};
      const acc = (where.connectedAccount ?? {}) as Record<string, unknown>;
      let rows = posts;

      if (typeof acc.campaignId === "string") {
        rows = rows.filter((p) => p.campaignId === acc.campaignId);
      }
      if (typeof acc.userId === "string") {
        rows = rows.filter((p) => p.userId === acc.userId);
      } else if (acc.userId && typeof acc.userId === "object") {
        const ids = (acc.userId as { in?: string[] }).in ?? [];
        rows = rows.filter((p) => ids.includes(p.userId));
      }
      const postedAt = where.postedAt as { gte?: Date } | undefined;
      if (postedAt?.gte) {
        rows = rows.filter((p) => p.postedAt != null && p.postedAt >= postedAt.gte!);
      }
      if (where.excludeFromEarnings === false) {
        rows = rows.filter((p) => !p.excludeFromEarnings);
      }
      const mediaType = where.mediaType as { in?: string[] } | undefined;
      if (mediaType?.in) {
        rows = rows.filter((p) => mediaType.in!.includes(p.mediaType));
      }

      return Promise.resolve(rows.map((p) => project(p, args?.select ?? {})));
    },
  );
}

/** Deep-walk a JSON body collecting every key with its dot path. */
function collectKeyPaths(body: unknown): Array<{ key: string; path: string }> {
  const found: Array<{ key: string; path: string }> = [];
  const walk = (v: unknown, path: string) => {
    if (Array.isArray(v)) return v.forEach((item, i) => walk(item, `${path}[${i}]`));
    if (v && typeof v === "object") {
      for (const [k, val] of Object.entries(v)) {
        found.push({ key: k.toLowerCase(), path: `${path}.${k}` });
        walk(val, `${path}.${k}`);
      }
    }
  };
  walk(body, "$");
  return found;
}

const MONEY_FRAGMENTS = [
  "earning",
  "pay",
  "payout",
  "amount",
  "revenue",
  "bonus",
  "money",
  "paid",
  "price",
  "decimal",
];

beforeEach(() => {
  vi.clearAllMocks();
  setCampaign(brandCampaign);
  mockPrisma.connectedAccount.findFirst.mockResolvedValue(null);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockPrisma.brandTeamMember.findFirst.mockResolvedValue(null);
  setPosts([]);
});

// ───────────────────────────────────────────────────────────────────────────
// AUTHZ
// ───────────────────────────────────────────────────────────────────────────
describe("campaign analytics · authz", () => {
  it("returns 401 when unauthenticated", async () => {
    const unauthorized = new Response(null, { status: 401 });
    mockRequireSession.mockResolvedValue({ userId: null, error: unauthorized });
    const res = await GET(req(), ctx());
    expect(res).toBe(unauthorized);
    // Never touches the DB on an unauthenticated request.
    expect(mockPrisma.campaign.findUnique).not.toHaveBeenCalled();
  });

  it("returns 404 when the campaign does not exist", async () => {
    authAs(VIEWER);
    setCampaign(null);
    const res = await GET(req(), ctx());
    expect(res.status).toBe(404);
  });

  it("returns 403 for a creator who is NOT a participant (IDOR rejected)", async () => {
    authAs("stranger");
    mockPrisma.connectedAccount.findFirst.mockResolvedValue(null);
    const res = await GET(req(), ctx());
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/not a participant/i);
    // Rejected BEFORE any analytics aggregation runs.
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("the participant check is scoped to THIS campaign + the acting user", async () => {
    authAs(VIEWER);
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();
    await GET(req(), ctx());
    expect(mockPrisma.connectedAccount.findFirst).toHaveBeenCalledWith({
      where: { campaignId: CAMPAIGN, userId: VIEWER, disconnectedAt: null },
      select: { id: true },
    });
  });

  it("allows a participant (has an account on the campaign) through", async () => {
    authAs(VIEWER);
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();
    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.eligible).toBe(true);
    expect(body.analytics).toBeTruthy();
  });

  it("allows the campaign owner through without an account on it", async () => {
    authAs(OWNER);
    twoCreatorsOnCampaign();
    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    // Owner short-circuits — no participant lookup needed.
    expect(mockPrisma.connectedAccount.findFirst).not.toHaveBeenCalled();
  });

  it("allows the brand itself through", async () => {
    authAs(BRAND);
    twoCreatorsOnCampaign();
    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    expect(mockPrisma.connectedAccount.findFirst).not.toHaveBeenCalled();
  });
});

// ───────────────────────────────────────────────────────────────────────────
// IMPERSONATION — "View as" + the org-scope check
// ───────────────────────────────────────────────────────────────────────────
describe("campaign analytics · impersonation (View as)", () => {
  it("serves the IMPERSONATED creator's analytics (their earnings, not the session's) when bound to this campaign's org", async () => {
    // Session is the brand; a valid impersonation cookie makes the acting user
    // VIEWER → the viewerEarnings is computed for VIEWER. The View-as session is
    // bound to this campaign's brand (scopeOrgId === BRAND), so the guard admits.
    mockRequireSession.mockResolvedValue({ userId: BRAND, error: null });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: VIEWER,
      sessionUserId: BRAND,
      scopeOrgId: BRAND,
      impersonating: true,
      error: null,
    });
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();
    setPosts([mkPost("v1", VIEWER, 100), mkPost("o1", OTHER, 999)]);

    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    // VIEWER has 1 paying video at $10 — OTHER's video pays them nothing here.
    expect(body.analytics.hero.viewerEarnings).toBe(10);
    // The participant lookup used the ACTING (impersonated) id.
    expect(mockPrisma.connectedAccount.findFirst).toHaveBeenCalledWith({
      where: { campaignId: CAMPAIGN, userId: VIEWER, disconnectedAt: null },
      select: { id: true },
    });
  });

  it("404s an impersonating leader whose BOUND org does NOT control this campaign", async () => {
    // Another brand's leader (bound to 'other-brand') impersonates a shared
    // creator who IS a participant here — the tenant guard must still deny THIS
    // campaign's analytics because the bound org !== the campaign's brand.
    mockRequireSession.mockResolvedValue({ userId: "leader-L", error: null });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: VIEWER,
      sessionUserId: "leader-L",
      scopeOrgId: "other-brand",
      impersonating: true,
      error: null,
    });
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    const res = await GET(req(), ctx());
    // 404 (not 403) so a foreign campaign is indistinguishable from a missing one
    // — the impersonation guard must not be an existence oracle (P1-GATE2 F6).
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/not found/i);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    // Canonical brand-tenant compare short-circuits — the widening brandTeamMember
    // enumeration is gone.
    expect(mockPrisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
  });

  it("404s a FOREIGN existing campaign where the impersonated creator is NOT a participant — the participant query never fires (F6 oracle: indistinguishable from a nonexistent id)", async () => {
    // Leader L bound to 'other-brand' views-as VIEWER. The campaign EXISTS and is
    // brand-sponsored, but its brand is BRAND (not the bound org), and VIEWER is
    // NOT a participant (findFirst → null). The tenant guard fires BEFORE the
    // participant check, so the response is 404 (a nonexistent id also 404s), not
    // the 403 a non-participant would otherwise get — closing the existence oracle.
    mockRequireSession.mockResolvedValue({ userId: "leader-L", error: null });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: VIEWER,
      sessionUserId: "leader-L",
      scopeOrgId: "other-brand",
      impersonating: true,
      error: null,
    });
    mockPrisma.connectedAccount.findFirst.mockResolvedValue(null); // NOT a participant

    const res = await GET(req(), ctx());
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/not found/i);
    // The participant query never ran — the guard short-circuits it, so a
    // non-participant foreign campaign is indistinguishable from a missing id.
    expect(mockPrisma.connectedAccount.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("allows an impersonating team manager whose bound org IS this campaign's brand", async () => {
    // A team manager's View-as session is bound to the brand they manage
    // (scopeOrgId === BRAND) — the canonical guard admits via brand tenant,
    // without enumerating brandTeamMember.
    mockRequireSession.mockResolvedValue({ userId: "team-manager", error: null });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: VIEWER,
      sessionUserId: "team-manager",
      scopeOrgId: BRAND,
      impersonating: true,
      error: null,
    });
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();
    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    expect(mockPrisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
  });
});

// ───────────────────────────────────────────────────────────────────────────
// ELIGIBILITY + SOLO COHORT
// ───────────────────────────────────────────────────────────────────────────
describe("campaign analytics · eligibility", () => {
  it("OWN campaign (no brandId) → not eligible, null bundle, page unchanged", async () => {
    authAs(OWNER);
    setCampaign({ id: CAMPAIGN, userId: OWNER, brandId: null, brand: null });
    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ eligible: false, totalCreators: 0, analytics: null });
    // No cohort aggregation for a non-eligible campaign.
    expect(mockPrisma.connectedAccount.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("COMMUNITY-org campaign → not eligible (community has its own member view)", async () => {
    authAs(OWNER);
    setCampaign({
      id: CAMPAIGN,
      userId: OWNER,
      brandId: "community-1",
      brand: { orgType: "COMMUNITY" },
    });
    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.eligible).toBe(false);
  });

  it("SOLO cohort → STILL eligible: self analytics render at 1 creator", async () => {
    // Unlike the peer leaderboard's ≥2 threshold, a lone creator still gets
    // their own reach/cadence/content — the peer surfaces just contain them.
    authAs(VIEWER);
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    mockPrisma.connectedAccount.findMany.mockResolvedValue([{ userId: VIEWER }]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "Me", image: null },
    ]);
    setPosts([mkPost("v1", VIEWER, 400)]);

    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.eligible).toBe(true);
    expect(body.totalCreators).toBe(1);
    expect(body.analytics.hero.totalCreators).toBe(1);
    expect(body.analytics.hero.totalViews).toBe(400);
    expect(body.analytics.hero.viewerEarnings).toBe(10);
    // The roster contains exactly the viewer.
    expect(body.analytics.creators.avgViews).toHaveLength(1);
    expect(body.analytics.creators.avgViews[0].creatorId).toBe(VIEWER);
  });

  it("honors ?window=90d for the trend series (invalid values fall back to 30d)", async () => {
    authAs(VIEWER);
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();

    const res90 = await GET(req("http://t/?window=90d"), ctx());
    expect((await res90.json()).analytics.trends.window).toBe("90d");

    const resBad = await GET(req("http://t/?window=1000d"), ctx());
    expect((await resBad.json()).analytics.trends.window).toBe("30d");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// MONEY — the ONLY money key anywhere is the viewer's own earnings
// ───────────────────────────────────────────────────────────────────────────
describe("campaign analytics · money rules", () => {
  beforeEach(() => {
    authAs(VIEWER);
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();
  });

  it("deep-walk: the ONLY money-flavored key is analytics.hero.viewerEarnings", async () => {
    setPosts([
      mkPost("v1", VIEWER, 900, { likeCount: 10, commentCount: 5 }),
      // The PEER even has a manual override on file — it must never surface.
      mkPost("o1", OTHER, 1500, {
        likeCount: 20,
        commentCount: 10,
        manualEarningsOverride: 250,
      }),
    ]);

    const res = await GET(req(), ctx());
    const body = await res.json();
    expect(body.eligible).toBe(true);

    const offenders = collectKeyPaths(body).filter(({ key }) =>
      MONEY_FRAGMENTS.some((frag) => key.includes(frag)),
    );
    // Exactly one money-flavored key in the ENTIRE payload: the viewer's own.
    expect(offenders.map((o) => o.path)).toEqual([
      "$.analytics.hero.viewerEarnings",
    ]);
  });

  it("viewerEarnings is computed from the VIEWER's posts only (override-first)", async () => {
    setPosts([
      // Viewer: one base-rate video ($10) + one override video ($7) = $17.
      mkPost("v1", VIEWER, 900),
      mkPost("v2", VIEWER, 100, { manualEarningsOverride: 7 }),
      // Viewer post excluded from earnings — contributes reach, never pay.
      mkPost("v3", VIEWER, 5000, { excludeFromEarnings: true }),
      // Peer posts (huge views + override) — must not move the number.
      mkPost("o1", OTHER, 100000, { manualEarningsOverride: 999 }),
    ]);

    const res = await GET(req(), ctx());
    const body = await res.json();
    expect(body.analytics.hero.viewerEarnings).toBe(17);
    // …while the cohort reach still counts every post (incl. the peer's).
    expect(body.analytics.hero.totalViews).toBe(900 + 100 + 5000 + 100000);
  });

  it("every pay-column read is scoped to the VIEWER, never the cohort", async () => {
    setPosts([mkPost("v1", VIEWER, 900), mkPost("o1", OTHER, 1500)]);
    await GET(req(), ctx());

    const payReads = mockPrisma.platformPost.findMany.mock.calls.filter(
      (call) =>
        (call[0]?.select as Record<string, unknown> | undefined)
          ?.manualEarningsOverride,
    );
    expect(payReads.length).toBeGreaterThan(0);
    for (const call of payReads) {
      const where = call[0].where as {
        connectedAccount: { userId?: unknown; campaignId?: string };
      };
      // The money read names the viewer EXACTLY (no `in: [cohort]` widening)…
      expect(where.connectedAccount.userId).toBe(VIEWER);
      // …and stays inside THIS campaign.
      expect(where.connectedAccount.campaignId).toBe(CAMPAIGN);
    }
  });
});

// ───────────────────────────────────────────────────────────────────────────
// EMAIL — no email key exists anywhere in the payload
// ───────────────────────────────────────────────────────────────────────────
describe("campaign analytics · email rules", () => {
  it("deep-walk: NO key containing 'email' anywhere (creatorEmail is STRIPPED)", async () => {
    authAs(VIEWER);
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();
    setPosts([
      mkPost("v1", VIEWER, 900),
      mkPost("o1", OTHER, 1500, { likeCount: 20 }),
    ]);

    const res = await GET(req(), ctx());
    const body = await res.json();
    expect(body.eligible).toBe(true);
    // Content rows exist (the surface where creatorEmail would have appeared)…
    expect(body.analytics.content.topVideos.length).toBeGreaterThan(0);
    // …with public identity fields intact…
    expect(body.analytics.content.topVideos[0].username).toBeTruthy();
    // …and not a single email-flavored key in the entire payload.
    const offenders = collectKeyPaths(body).filter(({ key }) =>
      key.includes("email"),
    );
    expect(offenders).toEqual([]);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// SCOPING — the cohort's OTHER campaigns never leak in
// ───────────────────────────────────────────────────────────────────────────
describe("campaign analytics · campaign scoping", () => {
  beforeEach(() => {
    authAs(VIEWER);
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();
  });

  it("derives the cohort ONLY from accounts on THIS campaign", async () => {
    await GET(req(), ctx());
    expect(mockPrisma.connectedAccount.findMany).toHaveBeenCalledWith({
      where: { campaignId: CAMPAIGN, disconnectedAt: null },
      select: { userId: true },
      distinct: ["userId"],
    });
  });

  it("posts from the cohort's OTHER campaigns never enter the numbers", async () => {
    // Recent postedAt so the posts also land inside the 30d trend window.
    const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    setPosts([
      // In-scope posts on THIS campaign.
      mkPost("v1", VIEWER, 300, { postedAt: recent }),
      mkPost("o1", OTHER, 700, { likeCount: 7, postedAt: recent }),
      // SAME creators, DIFFERENT campaign — must never leak into any band.
      mkPost("x1", VIEWER, 50000, {
        campaignId: OTHER_CAMPAIGN,
        postedAt: recent,
      }),
      mkPost("x2", OTHER, 80000, {
        campaignId: OTHER_CAMPAIGN,
        postedAt: recent,
        manualEarningsOverride: 500,
      }),
    ]);

    const res = await GET(req(), ctx());
    const body = await res.json();

    // Hero: only this campaign's reach/videos.
    expect(body.analytics.hero.totalViews).toBe(1000);
    expect(body.analytics.hero.totalVideos).toBe(2);
    // Viewer earnings: only the in-scope video pays ($10) — the out-of-scope
    // override ($500) belongs to another campaign's ledger.
    expect(body.analytics.hero.viewerEarnings).toBe(10);
    // Content: only the two in-scope videos rank.
    expect(body.analytics.content.topVideos).toHaveLength(2);
    expect(
      body.analytics.content.topVideos.map((v: { views: number }) => v.views),
    ).toEqual([700, 300]);
    // Trends: the stacked series totals only in-scope views.
    const seriesTotal = body.analytics.trends.viewsByPlatform.reduce(
      (s: number, p: { total: number }) => s + p.total,
      0,
    );
    expect(seriesTotal).toBe(1000);
    // Roster health: per-creator views are the in-scope slice.
    const viewerRow = body.analytics.creators.avgViews.find(
      (r: { creatorId: string }) => r.creatorId === VIEWER,
    );
    expect(viewerRow.totalViews).toBe(300);
  });

  it("filters EVERY post read to this campaign (never widened to a brand scope)", async () => {
    setPosts([mkPost("v1", VIEWER, 10), mkPost("o1", OTHER, 5)]);
    await GET(req(), ctx());
    expect(mockPrisma.platformPost.findMany.mock.calls.length).toBeGreaterThan(0);
    for (const call of mockPrisma.platformPost.findMany.mock.calls) {
      const where = call[0].where as {
        connectedAccount: { campaignId?: string; campaign?: unknown };
      };
      // Scoped to the single campaign id…
      expect(where.connectedAccount.campaignId).toBe(CAMPAIGN);
      // …and NEVER widened to a brand scope.
      expect(where.connectedAccount.campaign).toBeUndefined();
    }
  });
});
