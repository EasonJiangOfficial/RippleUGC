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
  // Only populated by the add-to-existing-master tests below — the route
  // selects it unconditionally, but the pre-existing tests never read it.
  user?: { name: string | null; email: string };
};

type TargetMaster = {
  id: string;
  userId: string;
  brandId: string | null;
  name: string;
  logo: string | null;
  nicheId: string | null;
  isMaster: boolean;
  archivedAt: Date | null;
};

const cfg = vi.hoisted(() => ({
  // group candidates returned by the id-scoped findMany
  campaigns: [] as Camp[],
  // rows returned by the nameCollisions scan (grouped-creator conflicts)
  nameCollisions: [] as Array<{ user: { name: string | null; email: string } }>,
  // brand lookup result (brand-path only)
  brand: { id: "brand-1", orgType: "STANDARD" } as { id: string; orgType: string } | null,
  masterId: "master-1",
  // add-to-existing-master path: target lookup result
  target: null as TargetMaster | null,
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
      // add-to-existing-master: root-level target lookup.
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        cfg.target && where.id === cfg.target.id ? cfg.target : null,
      ),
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
  cfg.target = null;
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

// ─── Add to an EXISTING master (owner 2026-07-10: "also allow ungrouped
// campaigns to be absorbed into grouped master campaigns") ─────────────────
//
// This mode passes `targetMasterId` instead of masterName/nicheId/color/
// copyPay/brandId. The transaction callback is RUN (like the absorb-route
// suite, unlike the tests above that stub $transaction out) so per-row
// update/upsert payloads can be asserted exactly. The fake tx client mirrors
// the absorb suite's split: `campaign.findFirst` serves BOTH the
// existingInTarget scan (carries an `OR`) and the nameClash scan (carries
// `name`, no `OR`).
describe("POST /api/admin/campaigns/group — add to an EXISTING master", () => {
  type TxState = {
    ownersInTarget?: Set<string>;
    nameClashOwners?: Set<string>;
    replicaCounts?: Record<string, { accounts: number; posts: number }>;
  };

  function makeTargetTxClient(state: TxState = {}) {
    const ownersInTarget = state.ownersInTarget ?? new Set<string>();
    const nameClashOwners = state.nameClashOwners ?? new Set<string>();
    const replicaCounts = state.replicaCounts ?? {};
    return {
      campaign: {
        findFirst: vi.fn(
          async ({ where }: { where: { userId: string; OR?: unknown } }) => {
            if (where.OR) {
              return ownersInTarget.has(where.userId)
                ? { id: `exist-${where.userId}` }
                : null;
            }
            return nameClashOwners.has(where.userId)
              ? { id: `clash-${where.userId}` }
              : null;
          },
        ),
        update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
          id: where.id,
          ...data,
        })),
      },
      connectedAccount: {
        count: vi.fn(
          async ({ where }: { where: { campaignId: string } }) =>
            replicaCounts[where.campaignId]?.accounts ?? 0,
        ),
      },
      platformPost: {
        count: vi.fn(
          async ({ where }: { where: { connectedAccount: { campaignId: string } } }) =>
            replicaCounts[where.connectedAccount.campaignId]?.posts ?? 0,
        ),
      },
      brandMembership: { upsert: vi.fn(async () => ({})) },
    };
  }

  const BRAND_TARGET: TargetMaster = {
    id: "tgt-brand",
    userId: "brand-9",
    brandId: "brand-9",
    name: "Axle Platform",
    logo: "logo-abc",
    nicheId: "niche-9",
    isMaster: true,
    archivedAt: null,
  };
  const STANDALONE_TARGET: TargetMaster = {
    id: "tgt-standalone",
    userId: "admin-1",
    brandId: null,
    name: "Axle Collective",
    logo: null,
    nicheId: null,
    isMaster: true,
    archivedAt: null,
  };
  const SELECTED_ROWS: Camp[] = [
    {
      id: "camp-p",
      name: "Summer Push",
      userId: "creator-p",
      brandId: null,
      masterCampaignId: null,
      user: { name: "Creator P", email: "p@example.com" },
    },
    {
      id: "camp-q",
      name: "Fall Drop",
      userId: "creator-q",
      brandId: null,
      masterCampaignId: null,
      user: { name: "Creator Q", email: "q@example.com" },
    },
  ];

  beforeEach(() => {
    cfg.campaigns = SELECTED_ROWS.map((c) => ({ ...c, user: { ...c.user! } }));
    cfg.nameCollisions = [];
  });

  // ── 1. brand-linked target: exact payload + membership + response ────────
  it("1. brand target + renameReplicas:true — exact per-row payload, membership upsert, response fields", async () => {
    cfg.target = { ...BRAND_TARGET };
    const txClient = makeTargetTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-p", "camp-q"],
        targetMasterId: "tgt-brand",
        renameReplicas: true,
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.masterId).toBe("tgt-brand");
    expect(json.grouped).toBe(2);
    expect(json.renamed).toBe(2);
    expect(json.archivedEmpty).toBe(0);
    expect(json.skipped).toEqual([]);
    expect(json.keptName).toEqual([]);

    expect(txClient.campaign.update).toHaveBeenCalledWith({
      where: { id: "camp-p" },
      data: {
        masterCampaignId: "tgt-brand",
        brandId: "brand-9",
        name: "Axle Platform",
        logo: "logo-abc",
      },
    });
    expect(txClient.campaign.update).toHaveBeenCalledWith({
      where: { id: "camp-q" },
      data: {
        masterCampaignId: "tgt-brand",
        brandId: "brand-9",
        name: "Axle Platform",
        logo: "logo-abc",
      },
    });

    expect(txClient.brandMembership.upsert).toHaveBeenCalledTimes(2);
    expect(txClient.brandMembership.upsert).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: "brand-9", creatorId: "creator-p" } },
      create: { brandId: "brand-9", creatorId: "creator-p" },
      update: {},
    });

    // Post-tx best-effort side effects — brand-linked target, so both fire.
    expect(syncBrandInspirationMock).toHaveBeenCalledWith("brand-9", "creator-p");
    expect(syncBrandInspirationMock).toHaveBeenCalledWith("brand-9", "creator-q");
    expect(stampNicheMock).toHaveBeenCalledWith("camp-p", "creator-p");
    expect(stampNicheMock).toHaveBeenCalledWith("camp-q", "creator-q");
  });

  // ── 2. standalone target: brandId null, no membership ─────────────────────
  it("2. standalone target — brandId written as null, NO membership upsert, NO brand inspiration sync", async () => {
    cfg.target = { ...STANDALONE_TARGET };
    const txClient = makeTargetTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-p", "camp-q"],
        targetMasterId: "tgt-standalone",
        renameReplicas: true,
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.masterId).toBe("tgt-standalone");
    expect(json.grouped).toBe(2);

    expect(txClient.campaign.update).toHaveBeenCalledWith({
      where: { id: "camp-p" },
      data: {
        masterCampaignId: "tgt-standalone",
        brandId: null,
        name: "Axle Collective",
        // no logo key — STANDALONE_TARGET.logo is null
      },
    });
    const dataP = (txClient.campaign.update.mock.calls as any[]).find(
      (c) => c[0].where.id === "camp-p",
    )[0].data;
    expect(dataP).not.toHaveProperty("logo");

    expect(txClient.brandMembership.upsert).not.toHaveBeenCalled();
    // No brand → no membership and no BRAND-scoped inspiration sync. The
    // GROUP-scoped sync DOES run (see 2b); the niche stamp is skipped here only
    // because STANDALONE_TARGET.nicheId is null (see 2c).
    expect(syncBrandInspirationMock).not.toHaveBeenCalled();
    expect(stampNicheMock).not.toHaveBeenCalled();
  });

  // ── 2b/2c. standalone target STILL gets the brandless side effects ────────
  // Mirrors absorb, which mirrors lib/campaign/join-campaign.ts: the
  // inspiration sync branches on target shape (group-scoped when brandless)
  // and the niche stamp is not brand-gated at all. Gating BOTH on
  // targetBrandId dropped them silently; the niche stamp has no reconcile job,
  // so that miss was permanent.
  it("2b. standalone target — GROUP inspiration sync runs per linked creator, keyed on the TARGET MASTER id, and the brand sync never does", async () => {
    cfg.target = { ...STANDALONE_TARGET };
    const txClient = makeTargetTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({ campaignIds: ["camp-p", "camp-q"], targetMasterId: "tgt-standalone" }),
    );
    expect(res.status).toBe(200);

    expect(syncGroupInspirationMock).toHaveBeenCalledTimes(2);
    expect(syncGroupInspirationMock).toHaveBeenCalledWith("tgt-standalone", "creator-p");
    expect(syncGroupInspirationMock).toHaveBeenCalledWith("tgt-standalone", "creator-q");
    expect(syncBrandInspirationMock).not.toHaveBeenCalled();
  });

  it("2c. standalone target WITH a niche — the niche stamp runs for every linked creator (not brand-gated)", async () => {
    cfg.target = { ...STANDALONE_TARGET, nicheId: "niche-standalone" };
    const txClient = makeTargetTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({ campaignIds: ["camp-p", "camp-q"], targetMasterId: "tgt-standalone" }),
    );
    expect(res.status).toBe(200);

    expect(stampNicheMock).toHaveBeenCalledTimes(2);
    expect(stampNicheMock).toHaveBeenCalledWith("camp-p", "creator-p");
    expect(stampNicheMock).toHaveBeenCalledWith("camp-q", "creator-q");
  });

  it("2d. a THROWING standalone side effect never 500s a group that already committed", async () => {
    cfg.target = { ...STANDALONE_TARGET, nicheId: "niche-standalone" };
    const txClient = makeTargetTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));
    syncGroupInspirationMock.mockRejectedValue(new Error("group inspiration blip"));
    stampNicheMock.mockRejectedValue(new Error("niche stamp blip"));

    const res = await POST(
      makeReq({ campaignIds: ["camp-p", "camp-q"], targetMasterId: "tgt-standalone" }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.grouped).toBe(2);
  });

  // ── 3. renameReplicas false → no name/logo keys ────────────────────────────
  it("3a. renameReplicas omitted → link-only payload, no name/logo keys, renamed:0", async () => {
    cfg.target = { ...BRAND_TARGET };
    const txClient = makeTargetTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({ campaignIds: ["camp-p", "camp-q"], targetMasterId: "tgt-brand" }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.renamed).toBe(0);
    expect(json.grouped).toBe(2);
    for (const call of txClient.campaign.update.mock.calls) {
      const data = call[0].data as Record<string, unknown>;
      expect(data).toEqual({ masterCampaignId: "tgt-brand", brandId: "brand-9" });
    }
    // The nameClash scan must never even run when renameReplicas isn't set —
    // findFirst is only reachable via the (skipped) existingInTarget scan.
    for (const call of txClient.campaign.findFirst.mock.calls) {
      expect((call[0] as any).where.OR).toBeDefined();
    }
  });

  it("3b. renameReplicas:false explicitly → same as omitted", async () => {
    cfg.target = { ...BRAND_TARGET };
    const txClient = makeTargetTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-p", "camp-q"],
        targetMasterId: "tgt-brand",
        renameReplicas: false,
      }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.renamed).toBe(0);
    for (const call of txClient.campaign.update.mock.calls) {
      const data = call[0].data as Record<string, unknown>;
      expect("name" in data).toBe(false);
      expect("logo" in data).toBe(false);
    }
  });

  // ── 4. owner-already-in-target: empty → archived; non-empty → skipped ─────
  it("4a. owner already in target, replica EMPTY → archived (ABSORBED_DUPLICATE), not linked", async () => {
    cfg.target = { ...BRAND_TARGET };
    const txClient = makeTargetTxClient({
      ownersInTarget: new Set(["creator-p"]),
      replicaCounts: { "camp-p": { accounts: 0, posts: 0 } },
    });
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-p", "camp-q"],
        targetMasterId: "tgt-brand",
        renameReplicas: true,
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.grouped).toBe(1); // only camp-q linked
    expect(json.archivedEmpty).toBe(1);
    expect(json.skipped).toEqual([]);

    const archiveCall = (txClient.campaign.update.mock.calls as any[]).find(
      (c) => c[0].where.id === "camp-p",
    );
    expect(archiveCall[0].data).toEqual({
      archivedAt: expect.any(Date),
      archiveReason: "ABSORBED_DUPLICATE",
    });
    // camp-p was archived, never re-pointed/renamed.
    const repointCallP = (txClient.campaign.update.mock.calls as any[]).find(
      (c) => c[0].where.id === "camp-p" && "masterCampaignId" in c[0].data,
    );
    expect(repointCallP).toBeUndefined();
    // No membership for the archived owner.
    expect(txClient.brandMembership.upsert).toHaveBeenCalledTimes(1);
    expect(txClient.brandMembership.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: { brandId: "brand-9", creatorId: "creator-q" },
      }),
    );
  });

  it("4b. owner already in target, replica NON-empty → skipped with reason, row untouched", async () => {
    cfg.target = { ...BRAND_TARGET };
    const txClient = makeTargetTxClient({
      ownersInTarget: new Set(["creator-p"]),
      replicaCounts: { "camp-p": { accounts: 1, posts: 3 } },
    });
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-p", "camp-q"],
        targetMasterId: "tgt-brand",
        renameReplicas: true,
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.grouped).toBe(1);
    expect(json.archivedEmpty).toBe(0);
    expect(json.skipped).toHaveLength(1);
    expect(json.skipped[0]).toEqual({
      campaignId: "camp-p",
      ownerName: "Creator P",
      reason: expect.stringMatching(/1 account.*3 post/),
    });
    // camp-p was NEVER touched by any update call.
    const anyCampP = (txClient.campaign.update.mock.calls as any[]).some(
      (c) => c[0].where.id === "camp-p",
    );
    expect(anyCampP).toBe(false);
  });

  // ── 5. per-row name clash with rename → keptName, still linked ────────────
  it("5. name clash on rename → keptName reported, row still linked with its OWN name + logo still applied", async () => {
    cfg.target = { ...BRAND_TARGET };
    const txClient = makeTargetTxClient({
      nameClashOwners: new Set(["creator-p"]),
    });
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-p", "camp-q"],
        targetMasterId: "tgt-brand",
        renameReplicas: true,
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.grouped).toBe(2);
    expect(json.keptName).toEqual([{ campaignId: "camp-p", ownerName: "Creator P" }]);
    expect(json.renamed).toBe(1); // only camp-q actually renamed

    const dataP = (txClient.campaign.update.mock.calls as any[]).find(
      (c) => c[0].where.id === "camp-p",
    )[0].data;
    expect(dataP).toEqual({
      masterCampaignId: "tgt-brand",
      brandId: "brand-9",
      name: "Summer Push", // kept its OWN name
      logo: "logo-abc", // logo still re-branded despite the name clash
    });
    const dataQ = (txClient.campaign.update.mock.calls as any[]).find(
      (c) => c[0].where.id === "camp-q",
    )[0].data;
    expect(dataQ.name).toBe("Axle Platform");
  });

  // ── 6. targetMasterId + a mutually-exclusive field → 400, zero writes ─────
  it.each([
    ["masterName", { masterName: "Custom" }],
    ["nicheId", { nicheId: "niche-1" }],
    ["color", { color: "#123456" }],
    ["copyPay", { copyPay: true }],
    ["brandId", { brandId: "brand-1" }],
  ])("6. targetMasterId + %s → 400, zero writes", async (_label, extra) => {
    cfg.target = { ...BRAND_TARGET };
    const txClient = makeTargetTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    const res = await POST(
      makeReq({
        campaignIds: ["camp-p", "camp-q"],
        targetMasterId: "tgt-brand",
        ...extra,
      }),
    );

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("targetMasterId can't be combined with");
    expect(txMock).not.toHaveBeenCalled();
    expect(txClient.campaign.update).not.toHaveBeenCalled();
  });

  // ── 7. target missing/archived/not-a-master → 404/400, zero writes ───────
  it("7a. target not found → 404, zero writes", async () => {
    cfg.target = null;
    const res = await POST(
      makeReq({ campaignIds: ["camp-p", "camp-q"], targetMasterId: "tgt-ghost" }),
    );
    expect(res.status).toBe(404);
    expect(txMock).not.toHaveBeenCalled();
  });

  it("7b. target archived → 404, zero writes", async () => {
    cfg.target = { ...BRAND_TARGET, archivedAt: new Date() };
    const res = await POST(
      makeReq({ campaignIds: ["camp-p", "camp-q"], targetMasterId: "tgt-brand" }),
    );
    expect(res.status).toBe(404);
    expect(txMock).not.toHaveBeenCalled();
  });

  it("7c. target is a replica (not a master) → 400, zero writes", async () => {
    // A brand-linked REPLICA: brandId set, but userId (the creator) !=
    // brandId, and isMaster false.
    cfg.target = {
      id: "tgt-brand",
      userId: "creator-z",
      brandId: "brand-9",
      name: "Axle Platform",
      logo: null,
      nicheId: null,
      isMaster: false,
      archivedAt: null,
    };
    const res = await POST(
      makeReq({ campaignIds: ["camp-p", "camp-q"], targetMasterId: "tgt-brand" }),
    );
    expect(res.status).toBe(400);
    expect(txMock).not.toHaveBeenCalled();
  });

  // ── 8. existing selection guards still enforced with targetMasterId ──────
  it("8a. a selected row already brand-linked → 409, target never even looked up", async () => {
    cfg.campaigns = [
      { ...SELECTED_ROWS[0], brandId: "brand-other" },
      { ...SELECTED_ROWS[1] },
    ];
    cfg.target = { ...BRAND_TARGET };
    const res = await POST(
      makeReq({ campaignIds: ["camp-p", "camp-q"], targetMasterId: "tgt-brand" }),
    );
    expect(res.status).toBe(409);
    expect(txMock).not.toHaveBeenCalled();
  });

  it("8b. a selected row already grouped → 409, target never even looked up", async () => {
    cfg.campaigns = [
      { ...SELECTED_ROWS[0], masterCampaignId: "some-other-master" },
      { ...SELECTED_ROWS[1] },
    ];
    cfg.target = { ...BRAND_TARGET };
    const res = await POST(
      makeReq({ campaignIds: ["camp-p", "camp-q"], targetMasterId: "tgt-brand" }),
    );
    expect(res.status).toBe(409);
    expect(txMock).not.toHaveBeenCalled();
  });

  // ── 9. no pay-copy keys, even when the target has a configured pay lane ──
  it("9. link payload NEVER carries pay fields, even conceptually — the route never selects/reads the target's pay lane", async () => {
    cfg.target = { ...BRAND_TARGET };
    const txClient = makeTargetTxClient();
    txMock.mockImplementation((cb: (tx: unknown) => unknown) => cb(txClient));

    await POST(
      makeReq({
        campaignIds: ["camp-p", "camp-q"],
        targetMasterId: "tgt-brand",
        renameReplicas: true,
      }),
    );
    const PAY_KEYS = [
      "paymentPerVideo",
      "basePayMinViews",
      "viewBonuses",
      "viewBonusMode",
      "cpmRate",
      "cpmViewUnit",
      "cpmCapViews",
      "cpmTiers",
      "cpmMode",
      "cpmMinViews",
    ];
    for (const call of txClient.campaign.update.mock.calls) {
      const data = call[0].data as Record<string, unknown>;
      for (const k of PAY_KEYS) expect(data).not.toHaveProperty(k);
      expect(Object.keys(data).sort()).toEqual(["brandId", "logo", "masterCampaignId", "name"]);
    }
  });

  // ── target cannot be one of the selected rows ──────────────────────────────
  it("selected campaignIds includes the targetMasterId itself → 400, zero writes", async () => {
    cfg.target = { ...BRAND_TARGET, id: "camp-p" };
    const res = await POST(
      makeReq({ campaignIds: ["camp-p", "camp-q"], targetMasterId: "camp-p" }),
    );
    expect(res.status).toBe(400);
    expect(txMock).not.toHaveBeenCalled();
  });
});
