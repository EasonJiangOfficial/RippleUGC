/**
 * GET /api/campaigns — dual-account F1: the brand org's ROOT program campaign
 * (userId === brandId) must NEVER appear in the creator-surface campaign list.
 *
 * For an `isCreatorEnabled` brand/community owner the acting userId IS the brand
 * id, so the org-root row (which the DB `where: { userId }` legitimately returns)
 * would otherwise show up as a "personal" creator campaign — and become
 * schedulable/payable. This asserts it is filtered out while the owner's OWN
 * personal campaigns and the replicas they joined in OTHER orgs still list.
 *
 * Mocks mirror list-logo.test.ts (session/community/prisma/money/image helpers)
 * so the wiring is exercised without a DB.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.fn();
const campaignFindManyMock = vi.fn();
const resolveDisplayImageMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => ({ userId: "brand-1", error: null }),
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
    campaign: {
      findMany: (a: unknown) => campaignFindManyMock(a),
    },
  },
}));

import { GET } from "../route";

const BRAND = "brand-1";

function getReq(url = "http://localhost/api/campaigns"): NextRequest {
  return new NextRequest(url, { method: "GET" });
}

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
  // The acting user IS the brand owner (dual-account) — session userId === brandId.
  resolveActingUserIdMock.mockResolvedValue({ actingUserId: BRAND, error: null });
  resolveDisplayImageMock.mockResolvedValue(null);
});

describe("GET /api/campaigns — org-root program campaign excluded (F1)", () => {
  it("drops the org-root row (userId === brandId) but keeps personal + replica campaigns", async () => {
    campaignFindManyMock.mockResolvedValue([
      // ORG-ROOT: userId === brandId → the brand's program campaign. MUST be hidden.
      campaign({ id: "org-root", userId: BRAND, brandId: BRAND, name: "Acme UGC Program" }),
      // PERSONAL: the owner's own creator campaign (brandId null). MUST remain.
      campaign({ id: "personal", userId: BRAND, brandId: null, name: "My Solo Content" }),
      // REPLICA: joined ANOTHER brand's campaign (brandId ≠ userId). MUST remain.
      campaign({ id: "replica", userId: BRAND, brandId: "brand-2", name: "OtherBrand Program" }),
    ]);

    const res = await GET(getReq());
    expect(res.status).toBe(200);
    const body = await res.json();

    const ids = body.map((c: { id: string }) => c.id);
    expect(ids).not.toContain("org-root");
    expect(ids).toContain("personal");
    expect(ids).toContain("replica");
    expect(body).toHaveLength(2);
  });

  it("returns a normal creator's full list unchanged (predicate is a no-op for pure creators)", async () => {
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: "creator-9",
      error: null,
    });
    campaignFindManyMock.mockResolvedValue([
      campaign({ id: "p1", userId: "creator-9", brandId: null, name: "Personal" }),
      campaign({ id: "r1", userId: "creator-9", brandId: "brand-7", name: "Joined" }),
    ]);

    const res = await GET(getReq());
    const body = await res.json();

    expect(body.map((c: { id: string }) => c.id)).toEqual(["p1", "r1"]);
  });
});
