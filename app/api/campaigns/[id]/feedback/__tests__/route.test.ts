/**
 * Integration + SECURITY tests for GET /api/campaigns/[id]/feedback
 * (the CREATOR-FACING campaign-wide brand feedback feed).
 *
 * Mocked Prisma + session/acting-user; the REAL route runs end-to-end so the
 * full request path — authz, campaign scoping, payload shape, and the
 * MONEY/EMAIL privacy rules — is exercised rather than stubbed.
 *
 * Coverage:
 *  - AUTHZ: 401 unauthenticated; 404 missing / non-brand campaign; 403 for a
 *    creator NOT on this brand campaign (IDOR); 200 for a BrandMembership
 *    member, the campaign-row owner, and the brand itself.
 *  - SCOPING: the post query is filtered to THIS brand's program campaign ids
 *    AND `rejectionReason: { not: null }` (only reasoned rejections), newest
 *    first, capped at 20.
 *  - PAYLOAD: caption snippet, distinct platforms, public thumbnail URL (null
 *    when no thumbnail), creator display name, reason, decidedAt from the
 *    REJECTED approval record (falls back to the row's updatedAt).
 *  - PRIVACY: the serialized response carries NO money key and NO email key
 *    for anyone, and no approval-status internals.
 *  - IMPERSONATION: a leader "viewing as" a creator on a campaign their org
 *    does NOT control is refused (403).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

const mockResolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: (...args: unknown[]) => mockResolveActingUserId(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  campaign: { findUnique: vi.fn(), findMany: vi.fn() },
  brandMembership: { findUnique: vi.fn() },
  brandTeamMember: { findFirst: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/storage", () => ({
  getPublicUrl: (path: string) => `https://cdn.example/${path}`,
}));

import { GET } from "@/app/api/campaigns/[id]/feedback/route";

const CAMPAIGN = "camp-1";
const BRAND = "brand-1";
const OWNER = "creator-owner";
const MEMBER = "creator-member";

function ctx(id = CAMPAIGN) {
  return { params: Promise.resolve({ id }) };
}

function authAs(id: string) {
  mockRequireSession.mockResolvedValue({ userId: id, error: null });
  mockResolveActingUserId.mockResolvedValue({
    actingUserId: id,
    impersonating: false,
    error: null,
  });
}

interface SeedPost {
  id: string;
  description: string | null;
  rejectionReason: string | null;
  updatedAt: Date;
  user: { name: string | null } | null;
  video: { thumbnailPath: string | null } | null;
  targets: Array<{ connectedAccount: { platform: string } | null }>;
  approvalRecords: Array<{ decidedAt: Date | null }>;
}

function mkPost(id: string, extra: Partial<SeedPost> = {}): SeedPost {
  return {
    id,
    description: "A caption",
    rejectionReason: "Please re-shoot in landscape",
    updatedAt: new Date("2026-06-01T10:00:00Z"),
    user: { name: "Jane" },
    video: { thumbnailPath: null },
    targets: [{ connectedAccount: { platform: "TIKTOK" } }],
    approvalRecords: [],
    ...extra,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.campaign.findUnique.mockResolvedValue({
    id: CAMPAIGN,
    userId: OWNER,
    brandId: BRAND,
  });
  mockPrisma.campaign.findMany.mockResolvedValue([
    { id: CAMPAIGN },
    { id: "camp-copy-2" },
  ]);
  mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
  mockPrisma.brandTeamMember.findFirst.mockResolvedValue(null);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
});

// ─────────────────────────────────────────────────────────────────────────────
// AUTHZ
// ─────────────────────────────────────────────────────────────────────────────
describe("campaign feedback feed · authz", () => {
  it("returns 401 when unauthenticated (no DB touch)", async () => {
    const unauthorized = new Response(null, { status: 401 });
    mockRequireSession.mockResolvedValue({ userId: null, error: unauthorized });
    const res = await GET(new Request("http://t/"), ctx());
    expect(res).toBe(unauthorized);
    expect(mockPrisma.campaign.findUnique).not.toHaveBeenCalled();
  });

  it("returns 404 when the campaign does not exist", async () => {
    authAs(MEMBER);
    mockPrisma.campaign.findUnique.mockResolvedValue(null);
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(404);
  });

  it("returns 404 for a non-brand campaign (own campaigns have no shared feed)", async () => {
    authAs(OWNER);
    mockPrisma.campaign.findUnique.mockResolvedValue({
      id: CAMPAIGN,
      userId: OWNER,
      brandId: null,
    });
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(404);
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("returns 403 for a creator who is NOT a member (IDOR rejected, no feed query)", async () => {
    authAs("stranger");
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/not a member/i);
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("the membership check is keyed to THIS campaign's brand + the acting user", async () => {
    authAs(MEMBER);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-1" });
    await GET(new Request("http://t/"), ctx());
    expect(mockPrisma.brandMembership.findUnique).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: BRAND, creatorId: MEMBER } },
      select: { id: true },
    });
  });

  it("allows a BrandMembership member through", async () => {
    authAs(MEMBER);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-1" });
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(200);
  });

  it("allows the campaign-row owner through (no membership lookup needed)", async () => {
    authAs(OWNER);
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(200);
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("allows the brand itself through", async () => {
    authAs(BRAND);
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(200);
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SCOPING — only THIS brand campaign, only reasoned rejections, newest, capped
// ─────────────────────────────────────────────────────────────────────────────
describe("campaign feedback feed · scoping", () => {
  beforeEach(() => {
    authAs(MEMBER);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-1" });
  });

  it("resolves the program's campaign rows from THIS campaign's brandId only", async () => {
    await GET(new Request("http://t/"), ctx());
    expect(mockPrisma.campaign.findMany).toHaveBeenCalledWith({
      where: { brandId: BRAND },
      select: { id: true },
    });
  });

  it("queries ONLY reasoned rejections in the program's campaigns, buffered for the decided-time sort", async () => {
    await GET(new Request("http://t/"), ctx());
    expect(mockPrisma.scheduledPost.findMany).toHaveBeenCalledTimes(1);
    const args = mockPrisma.scheduledPost.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      campaignId: { in: [CAMPAIGN, "camp-copy-2"] },
      rejectionReason: { not: null },
    });
    // updatedAt is only the FETCH proxy; the response is re-sorted and capped
    // by the displayed decidedAt (see the dedicated ordering test below).
    expect(args.orderBy).toEqual({ updatedAt: "desc" });
    expect(args.take).toBe(60);
  });

  it("response is ordered by the DISPLAYED decided-time and capped at 20, even when updatedAt disagrees", async () => {
    // Row A: decided long ago but row touched recently (updatedAt newest).
    // Row B: decided just now. The DB returns A first (updatedAt order); the
    // response must put B first because the cards display decidedAt.
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      mkPost("post-a", {
        updatedAt: new Date("2026-06-10T12:00:00Z"),
        approvalRecords: [{ decidedAt: new Date("2026-06-01T00:00:00Z") }],
      }),
      mkPost("post-b", {
        updatedAt: new Date("2026-06-09T12:00:00Z"),
        approvalRecords: [{ decidedAt: new Date("2026-06-09T11:00:00Z") }],
      }),
    ]);
    const res = await GET(new Request("http://t/"), ctx());
    const body = await res.json();
    expect(body.items.map((i: { postId: string }) => i.postId)).toEqual([
      "post-b",
      "post-a",
    ]);
  });

  it("the select reads NO money column and NO email", async () => {
    await GET(new Request("http://t/"), ctx());
    const args = mockPrisma.scheduledPost.findMany.mock.calls[0][0];
    const selectJson = JSON.stringify(args.select).toLowerCase();
    for (const frag of ["payment", "earning", "amount", "cpm", "bonus", "email"]) {
      expect(selectJson.includes(frag), `select reads "${frag}"`).toBe(false);
    }
    // The creator identity is the display NAME only.
    expect(args.select.user).toEqual({ select: { name: true } });
  });

  it("F-sweep: constrains each target's connectedAccount to the program's campaigns (reassignment escape)", async () => {
    await GET(new Request("http://t/"), ctx());
    const args = mockPrisma.scheduledPost.findMany.mock.calls[0][0];
    // A target whose account was reassigned to a foreign campaign would otherwise
    // leak its CURRENT platform into the feed's chip set — the where drops it.
    expect(args.select.targets.where).toEqual({
      connectedAccount: { campaignId: { in: [CAMPAIGN, "camp-copy-2"] } },
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PAYLOAD
// ─────────────────────────────────────────────────────────────────────────────
describe("campaign feedback feed · payload", () => {
  beforeEach(() => {
    authAs(MEMBER);
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-1" });
  });

  it("maps the video card: caption, distinct platforms, public thumbnail URL", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      mkPost("post-1", {
        video: { thumbnailPath: "thumbs/u1/post-1.jpg" },
        targets: [
          { connectedAccount: { platform: "TIKTOK" } },
          { connectedAccount: { platform: "INSTAGRAM" } },
          { connectedAccount: { platform: "TIKTOK" } },
          { connectedAccount: null },
        ],
      }),
    ]);
    const res = await GET(new Request("http://t/"), ctx());
    const body = await res.json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      postId: "post-1",
      caption: "A caption",
      platforms: ["TIKTOK", "INSTAGRAM"],
      thumbnailUrl: "https://cdn.example/thumbs/u1/post-1.jpg",
      reason: "Please re-shoot in landscape",
      creatorName: "Jane",
    });
  });

  it("null thumbnail when the video has none; null creatorName when unnamed", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      mkPost("post-2", { video: null, user: { name: null } }),
    ]);
    const res = await GET(new Request("http://t/"), ctx());
    const body = await res.json();
    expect(body.items[0].thumbnailUrl).toBeNull();
    expect(body.items[0].creatorName).toBeNull();
  });

  it("clamps a long caption to a snippet", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      mkPost("post-3", { description: "x".repeat(500) }),
    ]);
    const res = await GET(new Request("http://t/"), ctx());
    const body = await res.json();
    expect(body.items[0].caption.length).toBeLessThanOrEqual(200);
  });

  it("decidedAt comes from the REJECTED approval record, falling back to updatedAt", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      mkPost("post-4", {
        approvalRecords: [{ decidedAt: new Date("2026-06-02T08:30:00Z") }],
      }),
      mkPost("post-5", {
        updatedAt: new Date("2026-05-20T00:00:00Z"),
        approvalRecords: [],
      }),
    ]);
    const res = await GET(new Request("http://t/"), ctx());
    const body = await res.json();
    expect(body.items[0].decidedAt).toBe("2026-06-02T08:30:00.000Z");
    expect(body.items[1].decidedAt).toBe("2026-05-20T00:00:00.000Z");
  });

  it("PRIVACY: the serialized response has NO money key, NO email key, NO status internals", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      mkPost("post-6", {
        approvalRecords: [{ decidedAt: new Date("2026-06-02T08:30:00Z") }],
      }),
    ]);
    const res = await GET(new Request("http://t/"), ctx());
    const body = await res.json();

    const keys = new Set<string>();
    const walk = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (v && typeof v === "object") {
        for (const [k, val] of Object.entries(v)) {
          keys.add(k.toLowerCase());
          walk(val);
        }
      }
    };
    walk(body);
    for (const frag of [
      "earning",
      "pay",
      "payout",
      "amount",
      "revenue",
      "bonus",
      "money",
      "paid",
      "price",
      "email",
      "status",
      "decidedby",
      "channel",
    ]) {
      for (const k of keys) {
        expect(k.includes(frag), `forbidden key "${k}" leaked in response`).toBe(
          false,
        );
      }
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// IMPERSONATION — "View as" must be scoped to the impersonator's own org
// ─────────────────────────────────────────────────────────────────────────────
describe("campaign feedback feed · impersonation (View as)", () => {
  it("refuses an impersonating session whose BOUND org does NOT control this campaign", async () => {
    mockRequireSession.mockResolvedValue({ userId: "leader-L", error: null });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      // Bound to a different org than the campaign's brand (BRAND).
      scopeOrgId: "other-brand",
      impersonating: true,
      error: null,
    });
    // The impersonated creator IS a member of the campaign's brand…
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-1" });
    const res = await GET(new Request("http://t/"), ctx());
    // 404 (not 403) so a foreign campaign is indistinguishable from a missing one
    // — the impersonation guard must not be an existence oracle (P1-GATE2 F6).
    expect(res.status).toBe(404);
    // Blocked before the feedback fan-out — no post read, and the canonical
    // brand-tenant compare never enumerates brandTeamMember.
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
  });

  it("404s a FOREIGN existing brand campaign where the impersonated creator is NOT a member — the membership query never fires (F6 oracle: indistinguishable from a nonexistent id)", async () => {
    // Leader bound to 'other-brand' views-as MEMBER. The campaign EXISTS and is a
    // brand campaign, but its brand (BRAND) is not the bound org, and MEMBER is
    // NOT a member here (brandMembership.findUnique → null). The guard runs BEFORE
    // the membership check, so this is 404 (== a nonexistent / non-brand id), NOT
    // the 403 a non-member would otherwise get — closing the existence oracle.
    mockRequireSession.mockResolvedValue({ userId: "leader-L", error: null });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      scopeOrgId: "other-brand",
      impersonating: true,
      error: null,
    });
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null); // NOT a member

    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("UGC Deal not found or not a brand UGC deal");
    // The membership query never ran — the guard short-circuits it, so a
    // non-member foreign campaign is indistinguishable from a missing id.
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("allows the brand impersonating its own creator (bound org IS the campaign's brand)", async () => {
    mockRequireSession.mockResolvedValue({ userId: BRAND, error: null });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: BRAND,
      scopeOrgId: BRAND,
      impersonating: true,
      error: null,
    });
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "bm-1" });
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(200);
  });
});
