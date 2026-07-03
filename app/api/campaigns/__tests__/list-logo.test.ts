/**
 * Tests for GET /api/campaigns — the campaign card needs the campaign's OWN
 * logo (Campaign.logo, a Supabase storage path set in the admin editor) as a
 * RENDERABLE URL. The admin logo GET is admin-only, so the creator-facing card
 * can't fetch it directly; the list route signs it into `logoUrl`.
 *
 * These tests assert the real behaviour (not "returns 200"):
 *   - a storage-path logo is signed and surfaced as `logoUrl`;
 *   - a campaign with NO logo yields `logoUrl: null` (card falls back to dot);
 *   - an http(s) logo passes through untouched;
 *   - signing is scoped to the ACTING user's own campaigns (no cross-tenant
 *     leak — the findMany is `where: { userId }` and only those paths are
 *     signed);
 *   - the Decimal paymentPerVideo is still serialized to a plain number.
 *
 * Mocks the session/community resolver, prisma, money + image helpers so the
 * route wiring is tested without a DB or real Supabase signing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.fn();
const campaignFindManyMock = vi.fn();
const resolveDisplayImageMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => ({ userId: "user-1", error: null }),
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

const USER_ID = "user-1";

function getReq(url = "http://localhost/api/campaigns"): NextRequest {
  return new NextRequest(url, { method: "GET" });
}

/** Simulates lib/resolve-image: http(s) passthrough, storage path → signed, null → null. */
function fakeSign(v: string | null | undefined): Promise<string | null> {
  if (!v) return Promise.resolve(null);
  if (v.startsWith("http://") || v.startsWith("https://")) return Promise.resolve(v);
  return Promise.resolve(`https://signed.example/${v}?token=abc`);
}

beforeEach(() => {
  vi.clearAllMocks();
  resolveActingUserIdMock.mockResolvedValue({ actingUserId: USER_ID, error: null });
  resolveDisplayImageMock.mockImplementation(fakeSign);
});

describe("GET /api/campaigns — campaign logo resolved to a renderable URL", () => {
  it("signs a storage-path logo into logoUrl and scopes the query to the acting user", async () => {
    campaignFindManyMock.mockResolvedValue([
      {
        id: "c-1",
        name: "Phrasly",
        color: "#2563eb",
        logo: "campaign-logos/c-1/logo.jpg",
        paymentPerVideo: "12.5", // Decimal serialized as a string by Prisma
        connectedAccounts: [],
        brand: null,
      },
    ]);

    const res = await GET(getReq());
    expect(res.status).toBe(200);
    const body = await res.json();

    // The card gets a ready-to-render signed URL, not the raw storage path.
    expect(body).toHaveLength(1);
    expect(body[0].logoUrl).toBe(
      "https://signed.example/campaign-logos/c-1/logo.jpg?token=abc",
    );
    // Decimal money column serialized to a plain number.
    expect(body[0].paymentPerVideo).toBe(12.5);

    // Cross-tenant safety: the list is scoped to the ACTING user's own
    // campaigns, and only that campaign's own logo path was ever signed.
    const findManyArg = campaignFindManyMock.mock.calls[0][0];
    expect(findManyArg.where.userId).toBe(USER_ID);
    expect(findManyArg.where.isMaster).toBe(false);
    expect(resolveDisplayImageMock).toHaveBeenCalledTimes(1);
    expect(resolveDisplayImageMock).toHaveBeenCalledWith("campaign-logos/c-1/logo.jpg");
  });

  it("yields logoUrl: null when the campaign has no logo (card falls back to the color dot)", async () => {
    campaignFindManyMock.mockResolvedValue([
      {
        id: "c-2",
        name: "No Logo Co",
        color: "#10b981",
        logo: null,
        paymentPerVideo: null,
        connectedAccounts: [],
        brand: null,
      },
    ]);

    const res = await GET(getReq());
    const body = await res.json();

    expect(body[0].logoUrl).toBeNull();
    expect(resolveDisplayImageMock).toHaveBeenCalledWith(null);
  });

  it("passes an http(s) logo through untouched (external brand mark)", async () => {
    campaignFindManyMock.mockResolvedValue([
      {
        id: "c-3",
        name: "External",
        color: "#8b5cf6",
        logo: "https://cdn.example.com/logo.png",
        paymentPerVideo: null,
        connectedAccounts: [],
        brand: null,
      },
    ]);

    const res = await GET(getReq());
    const body = await res.json();

    expect(body[0].logoUrl).toBe("https://cdn.example.com/logo.png");
  });

  it("resolves a logo per campaign across a multi-campaign list", async () => {
    campaignFindManyMock.mockResolvedValue([
      { id: "a", name: "A", color: null, logo: "campaign-logos/a/logo.jpg", paymentPerVideo: null, connectedAccounts: [], brand: null },
      { id: "b", name: "B", color: null, logo: null, paymentPerVideo: null, connectedAccounts: [], brand: null },
    ]);

    const res = await GET(getReq());
    const body = await res.json();

    expect(body[0].logoUrl).toBe("https://signed.example/campaign-logos/a/logo.jpg?token=abc");
    expect(body[1].logoUrl).toBeNull();
    // One signing call per campaign — every card gets its own resolution.
    expect(resolveDisplayImageMock).toHaveBeenCalledTimes(2);
  });

  it("returns the community/acting-user error without querying when resolveActingUserId fails", async () => {
    const denied = new Response("forbidden", { status: 403 });
    resolveActingUserIdMock.mockResolvedValue({ actingUserId: null, error: denied });

    const res = await GET(getReq());
    expect(res.status).toBe(403);
    expect(campaignFindManyMock).not.toHaveBeenCalled();
    expect(resolveDisplayImageMock).not.toHaveBeenCalled();
  });
});
