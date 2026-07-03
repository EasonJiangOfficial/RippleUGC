/**
 * Tests for POST /api/admin/campaigns/group — the admin fuzzy-merge grouping
 * route, focused on the two production fixes for the owner's "Grouping failed"
 * report (2026-07-02):
 *
 *   1. Post-tx side effects are BEST-EFFORT. The grouping tx has already
 *      committed by the time syncGroupInspirationForCreator /
 *      stampCreatorNicheFromCampaign run — a throw there must NEVER 500 the
 *      request (that surfaced as "Grouping failed" on a cluster that was, in
 *      fact, already grouped). Both branches (standalone + brand) and the niche
 *      stamp must swallow-and-continue.
 *
 *   2. Standalone master-owner name collision returns a clean 409, NOT a 500.
 *      A standalone master is created under the admin (userId = auth.userId).
 *      If the admin already holds an active campaign with the master name (e.g.
 *      the cluster name is the admin's OWN manual campaign, so it's one of the
 *      rows being grouped), the create hits the (userId, name) partial unique →
 *      P2002 aborts the WHOLE tx → 500 and nothing gets grouped. The route must
 *      reject up front with a 409 and never enter the transaction.
 *
 * These are negative tests: with the fixes reverted, case 1/2 reject out of
 * POST (unhandled) and case 3 falls through to a 200, so each FAILS loudly.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Auth ────────────────────────────────────────────────────────────────────
const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

// ─── Inspiration + niche side effects ────────────────────────────────────────
const syncBrandInspirationMock = vi.hoisted(() => vi.fn());
const syncGroupInspirationMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-inspiration", () => ({
  syncBrandInspirationForCreator: (...a: unknown[]) => syncBrandInspirationMock(...a),
  syncGroupInspirationForCreator: (...a: unknown[]) => syncGroupInspirationMock(...a),
}));

const stampNicheMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampCreatorNicheFromCampaign: (...a: unknown[]) => stampNicheMock(...a),
}));

// ─── Pay consensus (pure helpers; no seed in these tests) ────────────────────
vi.mock("@/lib/campaign/pay-consensus", () => ({
  PAY_LANE_SELECT: {},
  payConsensus: vi.fn(() => null),
  paySnapshot: vi.fn(() => ({})),
}));

// ─── Prisma ──────────────────────────────────────────────────────────────────
type Camp = {
  id: string;
  name: string;
  userId: string;
  brandId: string | null;
  masterCampaignId: string | null;
};

const cfg = vi.hoisted(() => ({
  // group candidates returned by the id-scoped findMany
  campaigns: [] as Camp[],
  // rows returned by the nameCollisions scan (grouped-creator conflicts)
  nameCollisions: [] as Array<{ user: { name: string | null; email: string } }>,
  // the standalone master-owner precheck findFirst result (null = no conflict)
  ownerConflict: null as { id: string } | null,
  // brand lookup result (brand-path only)
  brand: { id: "brand-1", orgType: "STANDARD" } as { id: string; orgType: string } | null,
  masterId: "master-1",
}));

const txMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findFirst: vi.fn(async () => cfg.brand),
    },
    niche: {
      findUnique: vi.fn(async () => null),
    },
    campaign: {
      findMany: vi.fn(async ({ where }: { where: any }) => {
        // id-scoped fetch of the group candidates
        if (where?.id && "in" in where.id) return cfg.campaigns;
        // nameCollisions scan (has a `name` + id.notIn)
        if (where?.name) return cfg.nameCollisions;
        return [];
      }),
      // Only the standalone master-owner precheck hits prisma.campaign.findFirst
      // (the in-tx lookup uses the tx client, and the tx callback is stubbed).
      findFirst: vi.fn(async () => cfg.ownerConflict),
    },
    // Never invoke the callback — we assert on post-tx behavior only, and the
    // committed grouping is represented by the returned masterId.
    $transaction: (...a: unknown[]) => txMock(...a),
  },
}));

import { POST } from "../route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/campaigns/group", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const STANDALONE_CLUSTER: Camp[] = [
  { id: "camp-a", name: "Liftoff", userId: "creator-a", brandId: null, masterCampaignId: null },
  { id: "camp-b", name: "Liftoff", userId: "creator-b", brandId: null, masterCampaignId: null },
];

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  cfg.campaigns = STANDALONE_CLUSTER.map((c) => ({ ...c }));
  cfg.nameCollisions = [];
  cfg.ownerConflict = null;
  cfg.brand = { id: "brand-1", orgType: "STANDARD" };
  cfg.masterId = "master-1";
  txMock.mockResolvedValue("master-1");
  syncBrandInspirationMock.mockResolvedValue(undefined);
  syncGroupInspirationMock.mockResolvedValue(undefined);
  stampNicheMock.mockResolvedValue(undefined);
});

describe("POST /api/admin/campaigns/group — post-tx side effects are best-effort", () => {
  it("standalone grouping STILL returns 200 + masterId when the group inspiration sync THROWS", async () => {
    // The tx committed; this post-tx throw must be swallowed, not 500'd.
    syncGroupInspirationMock.mockRejectedValue(new Error("inspiration DB blip"));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-a", "camp-b"],
        brandId: null,
        masterName: "Liftoff",
        color: "#6366f1",
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.masterId).toBe("master-1");
    expect(json.grouped).toBe(2);

    // It threw for BOTH creators yet the loop continued — the niche stamp still
    // ran once per creator (proof the throw didn't abort the loop).
    expect(syncGroupInspirationMock).toHaveBeenCalledTimes(2);
    expect(stampNicheMock).toHaveBeenCalledTimes(2);
    expect(stampNicheMock).toHaveBeenCalledWith("camp-a", "creator-a");
    expect(stampNicheMock).toHaveBeenCalledWith("camp-b", "creator-b");
  });

  it("standalone grouping STILL returns 200 when the niche stamp THROWS", async () => {
    stampNicheMock.mockRejectedValue(new Error("niche stamp write failed"));

    const res = await POST(
      makeReq({ campaignIds: ["camp-a", "camp-b"], brandId: null, masterName: "Liftoff" }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.masterId).toBe("master-1");
    expect(json.grouped).toBe(2);
    expect(stampNicheMock).toHaveBeenCalledTimes(2);
  });

  it("brand grouping STILL returns 200 when the brand inspiration sync THROWS (branch parity)", async () => {
    syncBrandInspirationMock.mockRejectedValue(new Error("brand inspiration blip"));

    const res = await POST(
      makeReq({ campaignIds: ["camp-a", "camp-b"], brandId: "brand-1", masterName: "Liftoff" }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.masterId).toBe("master-1");
    expect(syncBrandInspirationMock).toHaveBeenCalledTimes(2);
    // The standalone group sync must NOT run on the brand path.
    expect(syncGroupInspirationMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/campaigns/group — standalone master-owner name collision", () => {
  it("returns 409 (NOT 500) and never enters the transaction when the admin already owns that name", async () => {
    // The admin (masterOwnerId) already holds an active campaign named "Liftoff"
    // — the create would P2002 the (userId, name) partial unique and roll back
    // the whole grouping. Reject up front instead.
    cfg.ownerConflict = { id: "admin-own-liftoff" };

    const res = await POST(
      makeReq({ campaignIds: ["camp-a", "camp-b"], brandId: null, masterName: "Liftoff" }),
    );

    expect(res.status).toBe(409);
    const json = await res.json();
    expect(String(json.error)).toContain("Liftoff");
    // Crucially: the tx never ran, and no side effects fired.
    expect(txMock).not.toHaveBeenCalled();
    expect(syncGroupInspirationMock).not.toHaveBeenCalled();
    expect(stampNicheMock).not.toHaveBeenCalled();
  });

  it("does NOT apply the owner-name precheck on the BRAND path (brand reuse handles same-name rows)", async () => {
    // Even with a conflicting row configured, a brand grouping must proceed:
    // the precheck is gated on `!brandId`, and prisma.campaign.findFirst must
    // never be consulted for the brand path.
    cfg.ownerConflict = { id: "would-conflict" };
    const { prisma } = (await import("@/lib/prisma")) as unknown as {
      prisma: { campaign: { findFirst: ReturnType<typeof vi.fn> } };
    };

    const res = await POST(
      makeReq({ campaignIds: ["camp-a", "camp-b"], brandId: "brand-1", masterName: "Liftoff" }),
    );

    expect(res.status).toBe(200);
    expect(prisma.campaign.findFirst).not.toHaveBeenCalled();
    expect(txMock).toHaveBeenCalledTimes(1);
  });
});
