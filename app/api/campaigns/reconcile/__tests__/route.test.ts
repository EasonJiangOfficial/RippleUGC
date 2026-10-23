/**
 * Tests for the downgrade reconcile API:
 *   GET  /api/campaigns/reconcile — status + enriched active campaigns
 *   POST /api/campaigns/reconcile — keep N, archive the rest (server-authoritative)
 *
 * Mocks the session + the campaign-archive service so we test the route's
 * wiring (auth, validation, status codes) without a DB. The service's own
 * logic is covered in lib/__tests__/campaign-archive.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const getReconcileStatusMock = vi.fn();
const reconcileDowngradeMock = vi.fn();
const campaignFindManyMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/campaign-archive", () => ({
  getReconcileStatus: (...a: unknown[]) => getReconcileStatusMock(...a),
  reconcileDowngrade: (...a: unknown[]) => reconcileDowngradeMock(...a),
  ownActiveCampaignWhere: (userId: string) => ({
    userId, archivedAt: null, masterCampaignId: null,
    AND: [
      { NOT: { isMaster: true, isJoinable: true } },
      { OR: [
        { brandId: null },
        { brandId: { not: userId }, brand: { orgType: { not: "COMMUNITY" } } },
      ] },
    ],
  }),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { campaign: { findMany: (a: unknown) => campaignFindManyMock(a) } },
}));

import { GET, POST } from "../route";

const USER_ID = "user-1";

function postReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/campaigns/reconcile", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
});

describe("GET /api/campaigns/reconcile", () => {
  it("returns the reconcile status plus enriched active campaigns", async () => {
    getReconcileStatusMock.mockResolvedValue({
      needsReconcile: true,
      plan: "FREE",
      campaignLimit: 1,
      activeCount: 2,
      mustArchive: 1,
    });
    campaignFindManyMock.mockResolvedValue([
      {
        id: "c1",
        name: "Alpha",
        color: "#fff",
        description: null,
        createdAt: new Date("2026-01-01"),
        connectedAccounts: [{ id: "a1", platform: "TIKTOK", username: "x" }],
        _count: { scheduledPosts: 5 },
        scheduledPosts: [{ scheduledAt: new Date("2026-02-01") }],
      },
    ]);

    const res = await GET(
      new NextRequest("http://localhost/api/campaigns/reconcile"),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.needsReconcile).toBe(true);
    expect(json.campaignLimit).toBe(1);
    expect(json.campaigns).toHaveLength(1);
    expect(json.campaigns[0]).toMatchObject({
      id: "c1",
      name: "Alpha",
      postCount: 5,
      accountCount: 1,
    });
    // Only ACTIVE campaigns are queried (archivedAt: null).
    expect(campaignFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: USER_ID, archivedAt: null, masterCampaignId: null }),
      }),
    );
  });

  it("401s when unauthenticated", async () => {
    requireSessionMock.mockResolvedValue({
      userId: null,
      error: new Response("no", { status: 401 }),
    });
    const res = await GET(
      new NextRequest("http://localhost/api/campaigns/reconcile"),
    );
    expect(res.status).toBe(401);
  });
});

describe("GET /api/campaigns/reconcile — org-root display filter (task #75 D3 + D6)", () => {
  beforeEach(() => {
    getReconcileStatusMock.mockResolvedValue({
      needsReconcile: true,
      plan: "FREE",
      campaignLimit: 1,
      activeCount: 3,
      mustArchive: 2,
    });
  });

  function enrichedRow(over: Record<string, unknown>) {
    return {
      name: "n",
      color: "#fff",
      description: null,
      createdAt: new Date("2026-01-01"),
      connectedAccounts: [],
      _count: { scheduledPosts: 0 },
      scheduledPosts: [],
      ...over,
    };
  }

  // D3: the org-root program row must not appear as a keep-candidate.
  it("filters the org-root program campaign (userId === brandId) out of the chooser", async () => {
    campaignFindManyMock.mockResolvedValue([
      enrichedRow({ id: "personal", brandId: null }),
      enrichedRow({ id: "org-root", brandId: USER_ID }), // userId === brandId
      enrichedRow({ id: "replica", brandId: "brand-OTHER" }),
    ]);

    const res = await GET(
      new NextRequest("http://localhost/api/campaigns/reconcile"),
    );
    const json = await res.json();

    const ids = json.campaigns.map((c: { id: string }) => c.id);
    expect(ids).toEqual(["personal", "replica"]);
    expect(ids).not.toContain("org-root");
    // brandId is stripped from the enriched shape (never on the wire).
    expect(json.campaigns[0]).not.toHaveProperty("brandId");
  });

  // D6 (integration-style): drive the REAL query shape. The mock findMany
  // APPLIES the route's WHERE clause to a realistic seeded dataset rather than
  // returning a hand-filtered array — proving the org-root row genuinely MATCHES
  // the SQL filter (userId + archivedAt:null + masterCampaignId:null) and is
  // excluded ONLY by the route's JS guard, not by the query.
  it("returns the org-root row from the WHERE-filtered query, then excludes it in the response", async () => {
    // Realistic table: every row as Prisma would store it. Two rows are removed
    // by the WHERE (archived + a joined-brand replica), one by the JS guard.
    const table = [
      { id: "personal", userId: USER_ID, brandId: null, archivedAt: null, masterCampaignId: null },
      { id: "org-root", userId: USER_ID, brandId: USER_ID, archivedAt: null, masterCampaignId: null },
      { id: "replica", userId: USER_ID, brandId: "brand-OTHER", archivedAt: null, masterCampaignId: null },
      { id: "archived", userId: USER_ID, brandId: null, archivedAt: new Date("2026-03-01"), masterCampaignId: null },
      { id: "joined", userId: USER_ID, brandId: "brand-OTHER", archivedAt: null, masterCampaignId: "master-1" },
      { id: "other-user", userId: "someone-else", brandId: null, archivedAt: null, masterCampaignId: null },
    ];

    let whereMatched: string[] = [];
    campaignFindManyMock.mockImplementation((args: { where: Record<string, unknown> }) => {
      const w = args.where;
      const rows = table.filter(
        (r) =>
          r.userId === w.userId &&
          r.archivedAt === (w.archivedAt as null) &&
          r.masterCampaignId === (w.masterCampaignId as null),
      );
      whereMatched = rows.map((r) => r.id);
      // Return the enriched-select shape the route reads (incl. brandId).
      return Promise.resolve(
        rows.map((r) => enrichedRow({ id: r.id, brandId: r.brandId })),
      );
    });

    const res = await GET(
      new NextRequest("http://localhost/api/campaigns/reconcile"),
    );
    const json = await res.json();

    // PROOF 1: the SQL WHERE genuinely RETURNS the org-root row (it is not the
    // query that excludes it). If someone "fixed" this by adding a brandId
    // where-clause instead, this assertion documents the actual query behavior.
    expect(whereMatched).toContain("org-root");
    expect(whereMatched).toEqual(["personal", "org-root", "replica"]);

    // PROOF 2: the response has excluded the org-root row via the JS guard.
    const ids = json.campaigns.map((c: { id: string }) => c.id);
    expect(ids).toEqual(["personal", "replica"]);
    expect(ids).not.toContain("org-root");
  });
});

describe("POST /api/campaigns/reconcile", () => {
  it("keeps the selected campaigns and reports the archive count", async () => {
    reconcileDowngradeMock.mockResolvedValue({
      ok: true,
      archivedCount: 1,
      keptCount: 1,
    });
    const res = await POST(postReq({ keepIds: ["c1"] }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json).toEqual({ ok: true, archivedCount: 1, keptCount: 1 });
    expect(reconcileDowngradeMock).toHaveBeenCalledWith(USER_ID, ["c1"]);
  });

  it("returns 400 with the service error when the keep set is invalid", async () => {
    reconcileDowngradeMock.mockResolvedValue({
      ok: false,
      error: "You can keep at most 1 campaign on this plan. You selected 2.",
    });
    const res = await POST(postReq({ keepIds: ["c1", "c2"] }));
    const json = await res.json();
    expect(res.status).toBe(400);
    expect(json.error).toMatch(/at most 1 campaign/i);
  });

  it("returns 400 (no-op) when the user is NOT over the cap — nothing to reconcile", async () => {
    // The service gates on the user actually being over their effective cap.
    // A signed-in, under-cap user must not be able to archive (+ DOWNGRADE-stamp)
    // their own campaigns by calling this endpoint.
    reconcileDowngradeMock.mockResolvedValue({
      ok: false,
      error:
        "You're within your plan's campaign limit — there's nothing to reconcile.",
    });
    const res = await POST(postReq({ keepIds: ["c1", "c2"] }));
    const json = await res.json();
    expect(res.status).toBe(400);
    expect(json.error).toMatch(/nothing to reconcile/i);
  });

  it("returns 400 (no-op) when keepIds is empty while over cap — can't over-archive", async () => {
    reconcileDowngradeMock.mockResolvedValue({
      ok: false,
      error: "You must keep 1 campaign on this plan. You selected 0.",
    });
    const res = await POST(postReq({ keepIds: [] }));
    const json = await res.json();
    expect(res.status).toBe(400);
    expect(json.error).toMatch(/must keep 1 campaign/i);
  });

  it("rejects a malformed body (keepIds not an array)", async () => {
    const res = await POST(postReq({ keepIds: "c1" }));
    expect(res.status).toBe(400);
    expect(reconcileDowngradeMock).not.toHaveBeenCalled();
  });
});
