/**
 * GET /api/campaigns — impersonation cross-tenant scope (LANE P1 hotfix).
 *
 * Threat model: leader L runs org A. Member M ALSO belongs to brand B. L uses
 * read-only "View as M". Because the acting id is M, the `where: { userId: M }`
 * query legitimately returns EVERY M campaign — including M's brand-B rows and
 * their per-video pay. WITHOUT the session-scope filter, L reads brand B's
 * confidential campaign + paymentPerVideo. The filter reconciles each row's
 * tenant against the SESSION user (L): only campaigns L's own org owns/manages
 * survive; M's other-brand and personal (brandId-null) campaigns are excluded.
 *
 * Non-impersonated self-access stays byte-identical (the filter is gated on
 * impersonating === true) — asserted here too.
 *
 * Mocks mirror org-root-filter.test.ts (session/community/prisma/money/image),
 * adding prisma.brandTeamMember + an impersonating resolveActingUserId.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.fn();
const campaignFindManyMock = vi.fn();
const brandTeamMemberFindManyMock = vi.fn();
const resolveDisplayImageMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => ({ userId: "leader-L", error: null }),
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
}));

vi.mock("@/lib/plan", () => ({
  canCreateCampaign: vi.fn(),
  incrementCampaignUsage: vi.fn(),
}));

vi.mock("@/lib/guards", () => ({
  requireNonEmptyString: vi.fn(),
}));

vi.mock("@/lib/money", () => ({
  toNumOrNull: (v: unknown) => (v == null ? null : Number(v)),
}));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null | undefined) => resolveDisplayImageMock(v),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findMany: (a: unknown) => campaignFindManyMock(a) },
    brandTeamMember: {
      findMany: (a: unknown) => brandTeamMemberFindManyMock(a),
    },
  },
}));

import { GET } from "../route";

const LEADER = "leader-L";
const MEMBER = "member-M";
const BRAND_A = "brand-A";
const BRAND_B = "brand-B";

function getReq(url = "http://localhost/api/campaigns"): NextRequest {
  return new NextRequest(url, { method: "GET" });
}

/** Campaign fixture shaped as the GET route selects/includes it. */
function campaign(overrides: Record<string, unknown>) {
  return {
    name: "C",
    color: "#000",
    logo: null,
    paymentPerVideo: null,
    connectedAccounts: [],
    brand: null,
    driveWatchFolder: null,
    _count: { scheduledPosts: 0 },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resolveDisplayImageMock.mockResolvedValue(null);
  // Default: leader L is viewing-as member M (read-only impersonation).
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: LEADER,
    impersonating: true,
    error: null,
  });
  // Default: L manages no brand via a team-member row (each test opts in).
  brandTeamMemberFindManyMock.mockResolvedValue([]);
});

describe("GET /api/campaigns — impersonation tenant scope", () => {
  it("excludes M's OTHER-brand campaign (and its paymentPerVideo) from a leader viewing-as M", async () => {
    // L manages brand-A only (team-member row); brand-B is NOT L's.
    brandTeamMemberFindManyMock.mockResolvedValue([{ brandId: BRAND_A }]);
    campaignFindManyMock.mockResolvedValue([
      campaign({
        id: "campA",
        userId: MEMBER,
        brandId: BRAND_A,
        name: "Brand A Program",
        paymentPerVideo: "12.5",
      }),
      // M's brand-B campaign — confidential to B; MUST NOT leak to L.
      campaign({
        id: "campB",
        userId: MEMBER,
        brandId: BRAND_B,
        name: "Brand B Program",
        paymentPerVideo: "999",
      }),
      // M's personal (brandId null) campaign — no org controls it → excluded.
      campaign({
        id: "campPersonal",
        userId: MEMBER,
        brandId: null,
        name: "M Solo",
        paymentPerVideo: "7",
      }),
    ]);

    const res = await GET(getReq());
    expect(res.status).toBe(200);
    const body = await res.json();

    const ids = body.map((c: { id: string }) => c.id);
    expect(ids).toEqual(["campA"]);
    expect(ids).not.toContain("campB");
    expect(ids).not.toContain("campPersonal");

    // Brand-B's confidential pay ($999) appears NOWHERE in the serialized payload.
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("999");
    expect(serialized).not.toContain("Brand B Program");
    expect(body[0].paymentPerVideo).toBe(12.5);

    // The guard keyed on the SESSION user (leader L), not the acting member M —
    // the mutation-smoke tripwire: keying on M would query userId: member-M.
    expect(brandTeamMemberFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: LEADER }),
      }),
    );
  });

  it("allows M's campaign in a brand the SESSION user OWNS (brandId === sessionUserId), no team-member lookup needed", async () => {
    // L IS brand-A (owner login: sessionUserId === brandId). No BrandTeamMember
    // row is required — the owner-id short-circuit authorizes the read.
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: BRAND_A,
      impersonating: true,
      error: null,
    });
    campaignFindManyMock.mockResolvedValue([
      campaign({ id: "campA", userId: MEMBER, brandId: BRAND_A, name: "Owned" }),
      campaign({ id: "campB", userId: MEMBER, brandId: BRAND_B, name: "Foreign" }),
    ]);

    const res = await GET(getReq());
    const body = await res.json();

    expect(body.map((c: { id: string }) => c.id)).toEqual(["campA"]);
    // brand-A resolved by the owner-id short-circuit; only brand-B needed a
    // team-member lookup (and returned none → excluded).
    expect(brandTeamMemberFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: BRAND_A,
          brandId: { in: [BRAND_B] },
        }),
      }),
    );
  });

  it("returns EMPTY when the leader controls NONE of the viewed member's brands", async () => {
    brandTeamMemberFindManyMock.mockResolvedValue([]); // L manages nothing here
    campaignFindManyMock.mockResolvedValue([
      campaign({ id: "campB", userId: MEMBER, brandId: BRAND_B, name: "Foreign" }),
    ]);

    const res = await GET(getReq());
    const body = await res.json();
    expect(body).toEqual([]);
  });

  it("does NOT scope when not impersonating — a normal creator sees ALL their own campaigns unchanged", async () => {
    // Byte-identical self-access rail: filter is gated on impersonating === true.
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      impersonating: false,
      error: null,
    });
    campaignFindManyMock.mockResolvedValue([
      campaign({ id: "campA", userId: MEMBER, brandId: BRAND_A, name: "A", paymentPerVideo: "12.5" }),
      campaign({ id: "campB", userId: MEMBER, brandId: BRAND_B, name: "B", paymentPerVideo: "999" }),
      campaign({ id: "campPersonal", userId: MEMBER, brandId: null, name: "Solo", paymentPerVideo: "7" }),
    ]);

    const res = await GET(getReq());
    const body = await res.json();

    // The creator sees BOTH brands' data + their personal campaign, unchanged.
    expect(body.map((c: { id: string }) => c.id)).toEqual([
      "campA",
      "campB",
      "campPersonal",
    ]);
    expect(body[1].paymentPerVideo).toBe(999);
    // The session-scope guard never runs off-impersonation → no team lookup.
    expect(brandTeamMemberFindManyMock).not.toHaveBeenCalled();
  });
});
