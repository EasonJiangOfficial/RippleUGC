/**
 * Tests for POST /api/admin/campaigns/group — the admin fuzzy-merge grouping
 * route. Covers the corrected "Grouping failed" behavior (owner report
 * 2026-07-02/03):
 *
 *   1. Post-tx side effects are BEST-EFFORT. The grouping tx has already
 *      committed by the time syncGroupInspirationForCreator /
 *      stampCreatorNicheFromCampaign run — a throw there must NEVER 500 the
 *      request (that surfaced as "Grouping failed" on a cluster that was, in
 *      fact, already grouped). Both branches (standalone + brand) and the niche
 *      stamp must swallow-and-continue.
 *
 *   2. Masters are EXEMPT from the same-name block. A standalone master is
 *      created under the admin (userId = auth.userId), and the admin is
 *      frequently ONE OF THE GROUPED CREATORS — so they already own an active
 *      campaign with the master name. That is EXPECTED (it's how a cluster
 *      forms) and must NOT block grouping. The DB now exempts masters from the
 *      active (userId, name) partial unique (migration 20260703120000), and the
 *      wrong app-level 409 precheck has been REMOVED — grouping just proceeds.
 *      (The earlier 409 build blocked the owner's real use case; this asserts it
 *      is gone.)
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
      // The route must NOT call a top-level owner-name precheck anymore (the
      // in-tx master lookup uses the tx client, and the tx callback is stubbed).
      // Kept as a spy so tests can assert it's never consulted.
      findFirst: vi.fn(async () => null),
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

describe("POST /api/admin/campaigns/group — masters are exempt from the same-name block", () => {
  it("PROCEEDS (200 + enters the tx) for a standalone group even though the admin/creators own that active name", async () => {
    // The admin (masterOwnerId=admin-1) and the grouped creators all legitimately
    // hold an active "Liftoff" campaign — that's how the cluster is formed. There
    // must be NO app-level owner-name precheck blocking it; the DB exempts masters
    // from the active (userId,name) unique (migration 20260703120000).
    const { prisma } = (await import("@/lib/prisma")) as unknown as {
      prisma: { campaign: { findFirst: ReturnType<typeof vi.fn> } };
    };

    const res = await POST(
      makeReq({ campaignIds: ["camp-a", "camp-b"], brandId: null, masterName: "Liftoff" }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.masterId).toBe("master-1");
    expect(json.grouped).toBe(2);
    // The transaction ran (grouping proceeded) and NO owner-name precheck fired.
    expect(txMock).toHaveBeenCalledTimes(1);
    expect(prisma.campaign.findFirst).not.toHaveBeenCalled();
  });

  it("brand grouping also proceeds (200 + tx), unchanged", async () => {
    const { prisma } = (await import("@/lib/prisma")) as unknown as {
      prisma: { campaign: { findFirst: ReturnType<typeof vi.fn> } };
    };
    const res = await POST(
      makeReq({ campaignIds: ["camp-a", "camp-b"], brandId: "brand-1", masterName: "Liftoff" }),
    );
    expect(res.status).toBe(200);
    expect(txMock).toHaveBeenCalledTimes(1);
    expect(prisma.campaign.findFirst).not.toHaveBeenCalled();
  });
});

// ─── "Group ANY campaigns" — arbitrary selection + opt-in rename ───────────
//
// The tests above stub $transaction to return a bare masterId WITHOUT ever
// invoking the callback — fine for asserting post-tx side-effect behavior,
// but useless for the rename feature, which writes `name` INSIDE the tx.
// These tests instead let $transaction actually invoke its callback against
// a small fake `tx` client so the campaign.update() calls (and their `name`
// field) can be inspected directly.
describe("POST /api/admin/campaigns/group — group ANY campaigns (arbitrary names) + renameReplicas", () => {
  // Three DIFFERENTLY-NAMED manual campaigns from three distinct creators —
  // exactly the owner's "combine whatever campaigns I want... even if they
  // don't have the same name" case.
  const DISSIMILAR_TRIO: Camp[] = [
    { id: "camp-x", name: "Summer Push", userId: "creator-x", brandId: null, masterCampaignId: null },
    { id: "camp-y", name: "Fall Drop v2", userId: "creator-y", brandId: null, masterCampaignId: null },
    { id: "camp-z", name: "misc campaign", userId: "creator-z", brandId: null, masterCampaignId: null },
  ];

  function makeTxClient() {
    return {
      campaign: {
        // No pre-existing master under this name — a fresh one is created.
        findFirst: vi.fn(async () => null),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "master-new",
          ...data,
        })),
        update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
          id: where.id,
          ...data,
        })),
        findUnique: vi.fn(async () => null),
      },
      brandMembership: { upsert: vi.fn(async () => ({})) },
    };
  }

  beforeEach(() => {
    cfg.campaigns = DISSIMILAR_TRIO.map((c) => ({ ...c }));
    cfg.nameCollisions = [];
  });

  it("1. renameReplicas:true + masterName renames ALL THREE dissimilar-named rows to the master name, and the response reports the renamed count", async () => {
    const txClient = makeTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-x", "camp-y", "camp-z"],
        brandId: null,
        masterName: "Axle Platform",
        renameReplicas: true,
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.masterId).toBe("master-new");
    expect(json.grouped).toBe(3);
    expect(json.renamed).toBe(3);

    // The master itself was created with the master name.
    expect(txClient.campaign.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ name: "Axle Platform" }) }),
    );
    // Every grouped row's update carries brandId/masterCampaignId AND name.
    expect(txClient.campaign.update).toHaveBeenCalledTimes(3);
    for (const id of ["camp-x", "camp-y", "camp-z"]) {
      expect(txClient.campaign.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id },
          data: expect.objectContaining({
            brandId: null,
            masterCampaignId: "master-new",
            name: "Axle Platform",
          }),
        }),
      );
    }
  });

  it("2a. renameReplicas omitted → member names are UNCHANGED (no `name` key written)", async () => {
    const txClient = makeTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-x", "camp-y", "camp-z"],
        brandId: null,
        masterName: "Axle Platform",
        // renameReplicas omitted entirely
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.renamed).toBe(0);
    expect(txClient.campaign.update).toHaveBeenCalledTimes(3);
    for (const call of txClient.campaign.update.mock.calls) {
      const data = call[0].data as Record<string, unknown>;
      expect("name" in data).toBe(false);
    }
  });

  it("2b. renameReplicas:false explicitly → member names are UNCHANGED (no `name` key written)", async () => {
    const txClient = makeTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-x", "camp-y", "camp-z"],
        brandId: null,
        masterName: "Axle Platform",
        renameReplicas: false,
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.renamed).toBe(0);
    for (const call of txClient.campaign.update.mock.calls) {
      const data = call[0].data as Record<string, unknown>;
      expect("name" in data).toBe(false);
    }
  });

  it("3. name collision (a selected creator already owns another active campaign named the master name) → 409 BEFORE any write", async () => {
    // creator-x also owns "camp-other" already named "Axle Platform".
    cfg.nameCollisions = [{ user: { name: "Creator X", email: "x@example.com" } }];
    const txClient = makeTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-x", "camp-y", "camp-z"],
        brandId: null,
        masterName: "Axle Platform",
        renameReplicas: true,
      }),
    );

    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toContain("Axle Platform");

    // No write happened at all — the transaction was never entered, so no
    // row was re-pointed OR renamed.
    expect(txMock).not.toHaveBeenCalled();
    expect(txClient.campaign.update).not.toHaveBeenCalled();
    expect(txClient.campaign.create).not.toHaveBeenCalled();
  });

  it("4a. brand-linked row still 409s with renameReplicas:true (no write)", async () => {
    cfg.campaigns = [
      { id: "camp-x", name: "Summer Push", userId: "creator-x", brandId: "brand-9", masterCampaignId: null },
      { id: "camp-y", name: "Fall Drop v2", userId: "creator-y", brandId: null, masterCampaignId: null },
    ];
    const txClient = makeTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-x", "camp-y"],
        brandId: null,
        masterName: "Axle Platform",
        renameReplicas: true,
      }),
    );

    expect(res.status).toBe(409);
    expect(txMock).not.toHaveBeenCalled();
  });

  it("4b. already-grouped row still 409s with renameReplicas:true (no write)", async () => {
    cfg.campaigns = [
      { id: "camp-x", name: "Summer Push", userId: "creator-x", brandId: null, masterCampaignId: "master-old" },
      { id: "camp-y", name: "Fall Drop v2", userId: "creator-y", brandId: null, masterCampaignId: null },
    ];
    const txClient = makeTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-x", "camp-y"],
        brandId: null,
        masterName: "Axle Platform",
        renameReplicas: true,
      }),
    );

    expect(res.status).toBe(409);
    expect(txMock).not.toHaveBeenCalled();
  });

  it("4c. same-creator-twice still 409s with renameReplicas:true (no write)", async () => {
    cfg.campaigns = [
      { id: "camp-x", name: "Summer Push", userId: "creator-x", brandId: null, masterCampaignId: null },
      { id: "camp-y", name: "Fall Drop v2", userId: "creator-x", brandId: null, masterCampaignId: null },
    ];
    const txClient = makeTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-x", "camp-y"],
        brandId: null,
        masterName: "Axle Platform",
        renameReplicas: true,
      }),
    );

    expect(res.status).toBe(409);
    expect(txMock).not.toHaveBeenCalled();
  });

  it("5. archived selected row → 404, unchanged by renameReplicas", async () => {
    // Only 2 of the 3 requested ids come back (the 3rd is archived, filtered
    // out by the route's `archivedAt: null` query).
    cfg.campaigns = DISSIMILAR_TRIO.slice(0, 2).map((c) => ({ ...c }));
    const txClient = makeTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-x", "camp-y", "camp-z"],
        brandId: null,
        masterName: "Axle Platform",
        renameReplicas: true,
      }),
    );

    expect(res.status).toBe(404);
    expect(txMock).not.toHaveBeenCalled();
  });
});
