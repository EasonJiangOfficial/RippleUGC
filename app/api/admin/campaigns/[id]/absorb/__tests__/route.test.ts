/**
 * Tests for POST /api/admin/campaigns/[id]/absorb — fold a master (standalone
 * OR brand-linked, same-brand-restricted) into ANOTHER active master, which
 * may ALSO be standalone OR brand-linked (owner directive 2026-07-10;
 * generalized 2026-07-12 for master-to-master merges under the same brand —
 * "its already a master campaign though I dont see an option to merge"; the
 * TARGET side generalized again 2026-07-24 — "the brand is like a subset of
 * all the master campaigns" — so a standalone master is now a valid absorb
 * target too, not just a source. Cross-brand is still rejected: a brand-linked
 * source may only target a master under ITS OWN brand, never a different
 * brand's master and never a standalone one — see the "standalone TARGET
 * accepted" describe block below for that guard's coverage).
 *
 * The transaction callback is RUN (unlike the group route test, which stubs it
 * out) so the per-replica re-point / archive / membership payloads can be
 * asserted exactly. Prisma is mocked in memory as TWO DISTINCT clients — a root
 * client (only `campaign.findUnique`, `brandMembership.upsert`, `$transaction`)
 * and the transaction client the `$transaction` callback receives (campaign
 * findMany/findFirst/update, counts, brandMembership.upsert). This split lets
 * the tests assert the membership upsert happens on the TX client (i.e. inside
 * the transaction), never on root.
 *
 * CONCERN (sim-vs-live): every assertion runs against the in-memory prisma
 * mock — NOT a real Postgres. The partial unique index (userId, name) WHERE
 * archivedAt IS NULL, the interactive-transaction isolation/timeout/rollback,
 * the ConnectedAccount 1-per-platform unique, and cascade/SetNull FK behavior
 * are therefore NOT exercised here — only the app-level branch logic is.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// ─── Auth ────────────────────────────────────────────────────────────────────
const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

// ─── Post-tx side effects ────────────────────────────────────────────────────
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

// ─── Prisma (in-memory; root vs transaction client split) ────────────────────
type Camp = {
  id: string;
  userId: string;
  brandId: string | null;
  isMaster: boolean;
  archivedAt: Date | null;
  name: string;
  logo?: string | null;
  nicheId?: string | null;
};
type Replica = {
  id: string;
  userId: string;
  name: string;
  user: { name: string | null; email: string };
};

const cfg = vi.hoisted(() => ({
  sourceId: "src-1",
  targetId: "tgt-1",
  source: null as Camp | null,
  target: null as Camp | null,
  replicas: [] as Replica[],
  // owners who ALREADY hold an active campaign under the target master
  ownersInTarget: new Set<string>(),
  // owners who ALREADY hold ANOTHER active campaign named target.name
  nameClashOwners: new Set<string>(),
  // per-replica emptiness: replicaId -> { accounts, posts }
  replicaCounts: {} as Record<string, { accounts: number; posts: number }>,
  // OTHER active campaign rows the owners hold, matched against the ACTUAL
  // where clause the route builds (top-level brandId scope + each OR branch)
  // rather than a coarse "this owner is in the target" flag. This is what lets
  // a test prove WHICH branch matched — specifically that the legacy
  // same-name/unlinked branch does NOT fire on a standalone target, where
  // `brandId: null` would otherwise match every ungrouped campaign.
  otherRows: [] as {
    userId: string;
    masterCampaignId: string | null;
    name: string;
    brandId: string | null;
  }[],
}));

type ExistingWhere = {
  userId: string;
  brandId?: string | null;
  name?: string;
  OR?: { masterCampaignId: string | null; name?: string }[];
};

// root client spies
const rootFindUnique = vi.hoisted(() => vi.fn());
const rootMembershipUpsert = vi.hoisted(() => vi.fn());
// transaction client spies
const txFindMany = vi.hoisted(() => vi.fn());
const txFindFirst = vi.hoisted(() => vi.fn());
const txUpdate = vi.hoisted(() => vi.fn());
const txAccountCount = vi.hoisted(() => vi.fn());
const txPostCount = vi.hoisted(() => vi.fn());
const txMembershipUpsert = vi.hoisted(() => vi.fn());
const txMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => {
  const tx = {
    campaign: {
      findMany: (...a: unknown[]) => txFindMany(...a),
      findFirst: (...a: unknown[]) => txFindFirst(...a),
      update: (...a: unknown[]) => txUpdate(...a),
    },
    connectedAccount: { count: (...a: unknown[]) => txAccountCount(...a) },
    platformPost: { count: (...a: unknown[]) => txPostCount(...a) },
    brandMembership: { upsert: (...a: unknown[]) => txMembershipUpsert(...a) },
  };
  const root = {
    // Root exposes ONLY what the route uses outside the tx. If the route ever
    // calls (e.g.) prisma.campaign.findMany on root, it TypeErrors here —
    // proving those calls belong to the tx client.
    campaign: {
      findUnique: (...a: unknown[]) => rootFindUnique(...a),
    },
    brandMembership: { upsert: (...a: unknown[]) => rootMembershipUpsert(...a) },
    $transaction: (fn: (client: unknown) => unknown) => {
      txMock();
      return fn(tx);
    },
  };
  return { prisma: root };
});

import { POST } from "../route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/campaigns/src-1/absorb", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function call(body: unknown, id = "src-1") {
  return POST(makeReq(body), { params: Promise.resolve({ id }) });
}

const SOURCE: Camp = {
  id: "src-1",
  userId: "admin-1",
  brandId: null,
  isMaster: true,
  archivedAt: null,
  name: "Axle",
};
const TARGET: Camp = {
  id: "tgt-1",
  userId: "brand-1",
  brandId: "brand-1",
  isMaster: true,
  archivedAt: null,
  name: "Axle Platform",
  logo: "logo-abc",
  nicheId: "niche-1",
};
const REPLICAS: Replica[] = [
  { id: "rep-a", userId: "creator-a", name: "Axle", user: { name: "Creator A", email: "a@x.com" } },
  { id: "rep-b", userId: "creator-b", name: "Axle", user: { name: "Creator B", email: "b@x.com" } },
];

// A SECOND active brand-linked master under the SAME brand as TARGET — the
// master-to-master merge case (owner: "its already a master campaign though
// I dont see an option to merge").
const SOURCE_BRANDED: Camp = {
  id: "src-2",
  userId: "brand-1",
  brandId: "brand-1",
  isMaster: true,
  archivedAt: null,
  name: "axle - car health tracker",
};
const REPLICAS_BRANDED: Replica[] = [
  { id: "rep-a", userId: "creator-a", name: "Axle HQ A", user: { name: "Creator A", email: "a@x.com" } },
  { id: "rep-b", userId: "creator-b", name: "Axle HQ B", user: { name: "Creator B", email: "b@x.com" } },
  { id: "rep-c", userId: "creator-c", name: "Axle HQ C", user: { name: "Creator C", email: "c@x.com" } },
  { id: "rep-d", userId: "creator-d", name: "Axle HQ D", user: { name: "Creator D", email: "d@x.com" } },
];

// helpers over txUpdate.mock.calls
type UpdateCall = [{ where: { id: string }; data: Record<string, unknown> }];
const repointOf = (id: string) =>
  (txUpdate.mock.calls as UpdateCall[]).find(
    (c) => c[0].where.id === id && "masterCampaignId" in c[0].data,
  );
const archiveOf = (id: string) =>
  (txUpdate.mock.calls as UpdateCall[]).find(
    (c) => c[0].where.id === id && "archivedAt" in c[0].data,
  );

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  cfg.sourceId = "src-1";
  cfg.targetId = "tgt-1";
  cfg.source = { ...SOURCE };
  cfg.target = { ...TARGET };
  cfg.replicas = REPLICAS.map((r) => ({ ...r }));
  cfg.ownersInTarget = new Set();
  cfg.nameClashOwners = new Set();
  cfg.replicaCounts = {};

  rootFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
    if (where.id === cfg.sourceId) return cfg.source;
    if (where.id === cfg.targetId) return cfg.target;
    return null;
  });
  cfg.otherRows = [];

  txFindMany.mockImplementation(async () => cfg.replicas);
  txFindFirst.mockImplementation(async ({ where }: { where: ExistingWhere }) => {
    // existingInTarget scan (carries an OR + brandId); nameClash scan (carries
    // name, no OR — and NO brandId scope).
    if (where.OR) {
      if (cfg.ownersInTarget.has(where.userId)) return { id: `exist-${where.userId}` };
      // Row-faithful pass: the top-level brandId scope must match AND at least
      // one OR branch must match. Branch 1 is { masterCampaignId } only;
      // branch 2 additionally carries `name`.
      const hit = cfg.otherRows.find(
        (r) =>
          r.userId === where.userId &&
          r.brandId === (where.brandId ?? null) &&
          where.OR!.some((b) =>
            b.name !== undefined
              ? b.masterCampaignId === r.masterCampaignId && b.name === r.name
              : b.masterCampaignId === r.masterCampaignId,
          ),
      );
      return hit ? { id: `exist-row-${hit.userId}` } : null;
    }
    if (cfg.nameClashOwners.has(where.userId)) return { id: `clash-${where.userId}` };
    const clash = cfg.otherRows.find(
      (r) => r.userId === where.userId && r.name === where.name,
    );
    return clash ? { id: `clash-row-${clash.userId}` } : null;
  });
  txAccountCount.mockImplementation(
    async ({ where }: { where: { campaignId: string } }) =>
      cfg.replicaCounts[where.campaignId]?.accounts ?? 0,
  );
  txPostCount.mockImplementation(
    async ({ where }: { where: { connectedAccount: { campaignId: string } } }) =>
      cfg.replicaCounts[where.connectedAccount.campaignId]?.posts ?? 0,
  );
  txUpdate.mockResolvedValue({});
  txMembershipUpsert.mockResolvedValue({});
  rootMembershipUpsert.mockResolvedValue({});
  syncBrandInspirationMock.mockResolvedValue(undefined);
  syncGroupInspirationMock.mockResolvedValue(undefined);
  stampNicheMock.mockResolvedValue(undefined);
});

// The `where` the route handed to the existingInTarget scan for a given owner —
// lets a test assert the QUERY SHAPE (which OR branches were even offered to
// the database), not just the outcome.
const existingScanFor = (userId: string): ExistingWhere | undefined =>
  (txFindFirst.mock.calls as [{ where: ExistingWhere }][])
    .map((c) => c[0].where)
    .find((w) => w.OR !== undefined && w.userId === userId);

describe("POST /api/admin/campaigns/[id]/absorb — happy path (1)", () => {
  it("re-points both replicas with the EXACT brand/master/name/logo payload, upserts membership, archives source", async () => {
    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      absorbed: 2,
      archivedEmpty: 0,
      skipped: [],
      keptName: [],
      sourceArchived: true,
    });

    // EXACT re-point payload — brandId, masterCampaignId, name, logo, and NOTHING
    // else (no pay fields — folded-in creators keep their own lanes).
    expect(repointOf("rep-a")![0].data).toEqual({
      masterCampaignId: "tgt-1",
      brandId: "brand-1",
      name: "Axle Platform",
      logo: "logo-abc",
    });
    expect(repointOf("rep-b")![0].data).toEqual({
      masterCampaignId: "tgt-1",
      brandId: "brand-1",
      name: "Axle Platform",
      logo: "logo-abc",
    });

    // Membership upsert for the TARGET brand, both creators — on the TX client
    // (in the transaction), never on root.
    expect(txMembershipUpsert).toHaveBeenCalledTimes(2);
    expect(txMembershipUpsert).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: "brand-1", creatorId: "creator-a" } },
      create: { brandId: "brand-1", creatorId: "creator-a" },
      update: {},
    });
    expect(txMembershipUpsert).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: "brand-1", creatorId: "creator-b" } },
      create: { brandId: "brand-1", creatorId: "creator-b" },
      update: {},
    });
    expect(rootMembershipUpsert).not.toHaveBeenCalled();

    // Inspiration + niche side effects per re-pointed creator (target has a niche).
    expect(syncBrandInspirationMock).toHaveBeenCalledWith("brand-1", "creator-a");
    expect(syncBrandInspirationMock).toHaveBeenCalledWith("brand-1", "creator-b");
    expect(stampNicheMock).toHaveBeenCalledWith("rep-a", "creator-a");
    expect(stampNicheMock).toHaveBeenCalledWith("rep-b", "creator-b");

    // SOURCE archived (closes it to joins) — archivedAt + isJoinable:false.
    const src = archiveOf("src-1")![0].data;
    expect(src.archivedAt).toBeInstanceOf(Date);
    expect(src.isJoinable).toBe(false);
  });
});

describe("POST /api/admin/campaigns/[id]/absorb — membership is in the transaction (a)", () => {
  it("upserts membership on the TRANSACTION client for each re-pointed creator — never on root prisma", async () => {
    await call({ targetMasterId: "tgt-1" });
    // Reachable ONLY via the tx client the $transaction callback receives, so a
    // call proves the upsert ran INSIDE the interactive transaction.
    expect(txMembershipUpsert).toHaveBeenCalledTimes(2);
    expect(txMembershipUpsert).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: "brand-1", creatorId: "creator-a" } },
      create: { brandId: "brand-1", creatorId: "creator-a" },
      update: {},
    });
    expect(rootMembershipUpsert).not.toHaveBeenCalled();
    expect(txMock).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/admin/campaigns/[id]/absorb — logo re-brand guard (2b)", () => {
  it("target WITH a logo → re-point payload carries logo:target.logo (replace the image)", async () => {
    await call({ targetMasterId: "tgt-1" });
    expect(repointOf("rep-a")![0].data).toHaveProperty("logo", "logo-abc");
  });

  it("target WITHOUT a logo → re-point payload has NO logo key (replica keeps its own)", async () => {
    cfg.target = { ...TARGET, logo: null };
    await call({ targetMasterId: "tgt-1" });
    const data = repointOf("rep-a")![0].data;
    expect(data).not.toHaveProperty("logo");
    // Everything else still re-pointed — only the (absent) logo differs.
    expect(Object.keys(data).sort()).toEqual(["brandId", "masterCampaignId", "name"]);
    expect(data.brandId).toBe("brand-1");
    expect(data.masterCampaignId).toBe("tgt-1");
    expect(data.name).toBe("Axle Platform");
  });
});

describe("POST /api/admin/campaigns/[id]/absorb — name collision (2)", () => {
  it("re-points the clashing replica WITHOUT rename (in keptName); the other still renamed", async () => {
    cfg.nameClashOwners = new Set(["creator-a"]); // creator-a already owns an active "Axle Platform"

    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(200);
    const json = await res.json();

    // creator-a: brand/master/logo re-pointed, but name KEPT (its own "Axle").
    expect(repointOf("rep-a")![0].data).toEqual({
      masterCampaignId: "tgt-1",
      brandId: "brand-1",
      name: "Axle", // original replica name — NOT target.name
      logo: "logo-abc",
    });
    // creator-b: renamed to the master name.
    expect(repointOf("rep-b")![0].data.name).toBe("Axle Platform");

    expect(json.absorbed).toBe(2);
    expect(json.keptName).toEqual([{ campaignId: "rep-a", ownerName: "Creator A" }]);
    expect(json.sourceArchived).toBe(true);
  });
});

describe("POST /api/admin/campaigns/[id]/absorb — owner already in target (3, 4)", () => {
  it("(3) EMPTY duplicate is archived (archivedAt set), NOT re-pointed, counted archivedEmpty", async () => {
    cfg.replicas = [REPLICAS[0]].map((r) => ({ ...r })); // just creator-a
    cfg.ownersInTarget = new Set(["creator-a"]);
    cfg.replicaCounts = { "rep-a": { accounts: 0, posts: 0 } };

    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.absorbed).toBe(0);
    expect(json.archivedEmpty).toBe(1);
    expect(json.skipped).toEqual([]);
    // rep-a archived, NOT re-pointed.
    expect(repointOf("rep-a")).toBeUndefined();
    const archived = archiveOf("rep-a")![0].data;
    expect(archived.archivedAt).toBeInstanceOf(Date);
    expect(archived.archiveReason).toBe("ABSORBED_DUPLICATE");
    // No membership for an archived (not re-pointed) creator.
    expect(txMembershipUpsert).not.toHaveBeenCalled();
    expect(rootMembershipUpsert).not.toHaveBeenCalled();
  });

  it("(4) NON-empty duplicate is untouched (no update), listed in skipped with a reason", async () => {
    cfg.replicas = [REPLICAS[0]].map((r) => ({ ...r }));
    cfg.ownersInTarget = new Set(["creator-a"]);
    cfg.replicaCounts = { "rep-a": { accounts: 1, posts: 5 } };

    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.absorbed).toBe(0);
    expect(json.archivedEmpty).toBe(0);
    expect(json.skipped).toHaveLength(1);
    expect(json.skipped[0].campaignId).toBe("rep-a");
    expect(json.skipped[0].ownerName).toBe("Creator A");
    expect(json.skipped[0].reason).toMatch(/1 account/);
    expect(json.skipped[0].reason).toMatch(/5 post/);

    // The ONLY update is the source archive — the replica was never touched.
    expect(repointOf("rep-a")).toBeUndefined();
    expect(archiveOf("rep-a")).toBeUndefined();
    const updates = (txUpdate.mock.calls as UpdateCall[]).map((c) => c[0].where.id);
    expect(updates).toEqual(["src-1"]);
    expect(txMembershipUpsert).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/campaigns/[id]/absorb — guards (5): 4xx + ZERO writes", () => {
  function assertNoWrites() {
    expect(txUpdate).not.toHaveBeenCalled();
    expect(txMembershipUpsert).not.toHaveBeenCalled();
    expect(rootMembershipUpsert).not.toHaveBeenCalled();
    expect(txMock).not.toHaveBeenCalled();
  }

  it("non-admin → 403, no writes", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(403);
    assertNoWrites();
  });

  it("target === source → 400, no writes", async () => {
    const res = await call({ targetMasterId: "src-1" });
    expect(res.status).toBe(400);
    assertNoWrites();
  });

  it("source not found → 404, no writes", async () => {
    cfg.source = null;
    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(404);
    assertNoWrites();
  });

  it("source brand-linked to a DIFFERENT brand than target → 400 cross-brand, no writes", async () => {
    cfg.source = { ...SOURCE, brandId: "brand-9" };
    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/[Cc]ross-brand master merges are not supported/);
    assertNoWrites();
  });

  it("source brand-linked to a DIFFERENT brand (explicit src-2 id) → 400 cross-brand, no writes, transaction never started", async () => {
    cfg.sourceId = "src-2";
    cfg.source = { ...SOURCE_BRANDED, brandId: "brand-9" }; // different brand than target's brand-1
    const res = await call({ targetMasterId: "tgt-1" }, "src-2");
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/[Cc]ross-brand master merges are not supported/);
    assertNoWrites();
  });

  it("brand-linked source, target missing → 404, no writes", async () => {
    cfg.sourceId = "src-2";
    cfg.source = { ...SOURCE_BRANDED };
    cfg.target = null;
    const res = await call({ targetMasterId: "tgt-1" }, "src-2");
    expect(res.status).toBe(404);
    assertNoWrites();
  });

  it("source is not a master → 400, no writes", async () => {
    cfg.source = { ...SOURCE, isMaster: false };
    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(400);
    assertNoWrites();
  });

  it("source already archived → 404, no writes", async () => {
    cfg.source = { ...SOURCE, archivedAt: new Date() };
    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(404);
    assertNoWrites();
  });

  it("target not found → 404, no writes", async () => {
    cfg.target = null;
    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(404);
    assertNoWrites();
  });

  it("target is standalone but NOT a master (isMaster false) → 400, no writes", async () => {
    cfg.target = { ...TARGET, brandId: null, isMaster: false };
    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(400);
    assertNoWrites();
  });

  it("target brandId set but userId != brandId (not a brand master shape) → 400, no writes", async () => {
    cfg.target = { ...TARGET, userId: "someone-else" };
    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(400);
    assertNoWrites();
  });

  it("target already archived → 404, no writes", async () => {
    cfg.target = { ...TARGET, archivedAt: new Date() };
    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(404);
    assertNoWrites();
  });

  it("missing targetMasterId (zod) → 400, no writes", async () => {
    const res = await call({});
    expect(res.status).toBe(400);
    assertNoWrites();
  });

  it("unknown key (zod .strict) → 400, no writes", async () => {
    const res = await call({ targetMasterId: "tgt-1", extra: true });
    expect(res.status).toBe(400);
    assertNoWrites();
  });
});

describe("POST /api/admin/campaigns/[id]/absorb — pay NOT copied (6)", () => {
  it("the re-point payload carries NO pay fields", async () => {
    await call({ targetMasterId: "tgt-1" });
    const data = repointOf("rep-a")![0].data;
    const PAY = [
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
    for (const k of PAY) expect(data).not.toHaveProperty(k);
    expect(Object.keys(data).sort()).toEqual(["brandId", "logo", "masterCampaignId", "name"]);
  });
});

describe("POST /api/admin/campaigns/[id]/absorb — source archived even when nothing re-pointed (7)", () => {
  it("all replicas skipped/archived → source STILL archived, sourceArchived true", async () => {
    cfg.replicas = [
      { id: "rep-a", userId: "creator-a", name: "Axle", user: { name: "Creator A", email: "a@x.com" } },
      { id: "rep-b", userId: "creator-b", name: "Axle", user: { name: "Creator B", email: "b@x.com" } },
    ];
    cfg.ownersInTarget = new Set(["creator-a", "creator-b"]);
    cfg.replicaCounts = {
      "rep-a": { accounts: 2, posts: 0 }, // non-empty → skipped
      "rep-b": { accounts: 0, posts: 0 }, // empty → archived
    };

    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.absorbed).toBe(0);
    expect(json.archivedEmpty).toBe(1);
    expect(json.skipped).toHaveLength(1);
    expect(json.sourceArchived).toBe(true);

    // The trap master is killed regardless.
    const src = archiveOf("src-1")![0].data;
    expect(src.archivedAt).toBeInstanceOf(Date);
    expect(src.archiveReason).toBe("ABSORBED");
    expect(src.isJoinable).toBe(false);
    expect(txMembershipUpsert).not.toHaveBeenCalled();
  });
});

// ─── NEW: master-to-master merge under the SAME brand ───────────────────────
// The owner's exact scenario: TWO active brand-linked masters under one
// brand ("Axle Platform" + "axle - car health tracker"), no merge option
// visible because neither qualified as a standalone SOURCE. This exercises
// EVERY documented sub-behavior in ONE call against a brand-linked SOURCE:
// re-point (exact fields), name-collision keptName, empty-duplicate archive,
// non-empty-duplicate skip, source archive, and the membership upsert.
describe("POST /api/admin/campaigns/[id]/absorb — same-brand master-to-master merge (NEW)", () => {
  beforeEach(() => {
    cfg.sourceId = "src-2";
    cfg.source = { ...SOURCE_BRANDED }; // brandId: "brand-1" — SAME as target
    cfg.replicas = REPLICAS_BRANDED.map((r) => ({ ...r }));
    // creator-a already holds an active "Axle Platform" → keptName.
    cfg.nameClashOwners = new Set(["creator-a"]);
    // creator-c and creator-d already have an active campaign under TARGET.
    cfg.ownersInTarget = new Set(["creator-c", "creator-d"]);
    cfg.replicaCounts = {
      "rep-c": { accounts: 0, posts: 0 }, // empty duplicate → archived
      "rep-d": { accounts: 2, posts: 3 }, // non-empty duplicate → skipped
    };
  });

  it("re-points, renames/keeps-name, archives empty dup, skips non-empty dup, archives source, upserts membership", async () => {
    const res = await call({ targetMasterId: "tgt-1" }, "src-2");
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.absorbed).toBe(2); // rep-a (kept name) + rep-b (renamed)
    expect(json.archivedEmpty).toBe(1); // rep-c
    expect(json.skipped).toHaveLength(1); // rep-d
    expect(json.skipped[0]).toMatchObject({ campaignId: "rep-d", ownerName: "Creator D" });
    expect(json.keptName).toEqual([{ campaignId: "rep-a", ownerName: "Creator A" }]);
    expect(json.sourceArchived).toBe(true);

    // rep-a: EXACT re-point payload — name KEPT (its own), brand/master/logo re-pointed.
    expect(repointOf("rep-a")![0].data).toEqual({
      masterCampaignId: "tgt-1",
      brandId: "brand-1",
      name: "Axle HQ A", // original replica name — NOT target.name (collision)
      logo: "logo-abc",
    });
    // rep-b: EXACT re-point payload — renamed to target.name.
    expect(repointOf("rep-b")![0].data).toEqual({
      masterCampaignId: "tgt-1",
      brandId: "brand-1",
      name: "Axle Platform",
      logo: "logo-abc",
    });

    // rep-c: archived as an empty duplicate, NOT re-pointed.
    expect(repointOf("rep-c")).toBeUndefined();
    const archivedDup = archiveOf("rep-c")![0].data;
    expect(archivedDup.archivedAt).toBeInstanceOf(Date);
    expect(archivedDup.archiveReason).toBe("ABSORBED_DUPLICATE");

    // rep-d: untouched — no update of any kind.
    expect(repointOf("rep-d")).toBeUndefined();
    expect(archiveOf("rep-d")).toBeUndefined();

    // Membership upsert — SAME no-op-safe shape as the standalone path, ONLY
    // for the two RE-POINTED creators (a, b) — never for the archived/skipped
    // duplicate owners (c, d).
    expect(txMembershipUpsert).toHaveBeenCalledTimes(2);
    expect(txMembershipUpsert).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: "brand-1", creatorId: "creator-a" } },
      create: { brandId: "brand-1", creatorId: "creator-a" },
      update: {},
    });
    expect(txMembershipUpsert).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: "brand-1", creatorId: "creator-b" } },
      create: { brandId: "brand-1", creatorId: "creator-b" },
      update: {},
    });
    expect(rootMembershipUpsert).not.toHaveBeenCalled();

    // SOURCE (the brand-linked master) archived exactly like the standalone path.
    const src = archiveOf("src-2")![0].data;
    expect(src.archivedAt).toBeInstanceOf(Date);
    expect(src.archiveReason).toBe("ABSORBED");
    expect(src.isJoinable).toBe(false);
  });

  it("no pay fields ever appear in a same-brand re-point payload", async () => {
    await call({ targetMasterId: "tgt-1" }, "src-2");
    const data = repointOf("rep-b")![0].data;
    expect(Object.keys(data).sort()).toEqual(["brandId", "logo", "masterCampaignId", "name"]);
  });
});

// ─── NEW: a STANDALONE master (brandId null, isMaster true) is now a valid
// absorb TARGET ("the brand is like a subset of all the master campaigns" —
// grouping/merging anchors to master, not brand). Was a hard 400 before this
// change (target.brandId === null always failed the old brand-linked-only
// check). This block is the "standalone target accepted" case the brief asks
// for, PLUS the reversibility proof (archive semantics identical to the
// brand-linked path — soft archiveReason/archivedAt, never a delete) and the
// still-guarded cross-brand case (a brand-linked source may not lose its
// brand by absorbing into a target with none).
describe("POST /api/admin/campaigns/[id]/absorb — standalone TARGET accepted (NEW)", () => {
  beforeEach(() => {
    cfg.target = { ...TARGET, brandId: null }; // standalone: isMaster true, brandId null
  });

  it("standalone source → standalone target: 200, re-points with brandId:null, NO membership and NO BRAND inspiration, source archived (reversible: soft-archive, not deleted)", async () => {
    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      absorbed: 2,
      archivedEmpty: 0,
      skipped: [],
      keptName: [],
      sourceArchived: true,
    });

    // EXACT re-point payload — brandId is NULL (de-linked, not the target's
    // brand, because the target has none), master/name/logo unchanged.
    expect(repointOf("rep-a")![0].data).toEqual({
      masterCampaignId: "tgt-1",
      brandId: null,
      name: "Axle Platform",
      logo: "logo-abc",
    });
    expect(repointOf("rep-b")![0].data).toEqual({
      masterCampaignId: "tgt-1",
      brandId: null,
      name: "Axle Platform",
      logo: "logo-abc",
    });

    // No brand to join — membership upsert never fires (guarded on targetBrandId).
    expect(txMembershipUpsert).not.toHaveBeenCalled();
    expect(rootMembershipUpsert).not.toHaveBeenCalled();
    // Same guard covers the BRAND-scoped inspiration sync — but NOT the
    // group-scoped one or the niche stamp, which a standalone target does get
    // (see the "standalone-target side effects" block below).
    expect(syncBrandInspirationMock).not.toHaveBeenCalled();

    // REVERSIBILITY: the source row is soft-archived (archivedAt +
    // archiveReason), never deleted — identical mechanics to the
    // brand-linked-target path (happy-path (1) test above).
    const src = archiveOf("src-1")![0].data;
    expect(src.archivedAt).toBeInstanceOf(Date);
    expect(src.archiveReason).toBe("ABSORBED");
    expect(src.isJoinable).toBe(false);
  });

  it("REVERSIBILITY (duplicate path): an empty duplicate under a standalone target is archived (archivedAt+reason), never deleted, and never re-pointed", async () => {
    cfg.replicas = [REPLICAS[0]].map((r) => ({ ...r })); // creator-a only
    cfg.ownersInTarget = new Set(["creator-a"]);
    cfg.replicaCounts = { "rep-a": { accounts: 0, posts: 0 } };

    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.absorbed).toBe(0);
    expect(json.archivedEmpty).toBe(1);
    expect(repointOf("rep-a")).toBeUndefined();
    const archived = archiveOf("rep-a")![0].data;
    expect(archived.archivedAt).toBeInstanceOf(Date);
    expect(archived.archiveReason).toBe("ABSORBED_DUPLICATE");
    expect(txMembershipUpsert).not.toHaveBeenCalled();

    // Source itself still soft-archived (reversible), not deleted.
    const src = archiveOf("src-1")![0].data;
    expect(src.archivedAt).toBeInstanceOf(Date);
    expect(src.archiveReason).toBe("ABSORBED");
  });

  it("brand-linked source → standalone target (no brand at all) still 400s cross-brand, no writes", async () => {
    cfg.sourceId = "src-2";
    cfg.source = { ...SOURCE_BRANDED }; // brandId "brand-1"
    const res = await call({ targetMasterId: "tgt-1" }, "src-2");
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/[Cc]ross-brand master merges are not supported/);
    expect(txUpdate).not.toHaveBeenCalled();
    expect(txMembershipUpsert).not.toHaveBeenCalled();
    expect(rootMembershipUpsert).not.toHaveBeenCalled();
    expect(txMock).not.toHaveBeenCalled();
  });
});

// ─── M2: the legacy same-name duplicate fallback must NOT apply to a
// STANDALONE target. On a brand-linked target the sibling `brandId: <brand>`
// scopes that OR branch narrowly. On a standalone target targetBrandId is
// null, and `brandId: null` is the DEFAULT state of every ungrouped creator
// campaign — so the branch would match ANY active ungrouped campaign of the
// owner that merely shares the target master's NAME, soft-archiving an
// unrelated campaign as ABSORBED_DUPLICATE (reported as `archivedEmpty`, i.e.
// "cleaned up a duplicate") while its owner never joins the target.
describe("POST /api/admin/campaigns/[id]/absorb — same-name fallback is brand-linked-only (M2)", () => {
  it("standalone target: an owner's UNRELATED ungrouped campaign with the SAME NAME does NOT make the replica a duplicate — it is re-pointed, keeping its own name via the nameClash path", async () => {
    cfg.target = { ...TARGET, brandId: null }; // standalone target, name "Axle Platform"
    cfg.replicas = [REPLICAS[0]].map((r) => ({ ...r })); // creator-a / rep-a only
    // creator-a happens to own a totally unrelated ACTIVE, UNGROUPED campaign
    // that is also called "Axle Platform" — brandId null and masterCampaignId
    // null, the default state of every ungrouped creator campaign.
    cfg.otherRows = [
      {
        userId: "creator-a",
        masterCampaignId: null,
        name: "Axle Platform",
        brandId: null,
      },
    ];

    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(200);
    const json = await res.json();

    // The creator JOINS the target — not archived, not dropped.
    expect(json.absorbed).toBe(1);
    expect(json.archivedEmpty).toBe(0);
    expect(json.skipped).toEqual([]);
    expect(archiveOf("rep-a")).toBeUndefined();

    // Re-pointed, and the name collision is handled by the path DESIGNED for
    // it (keep your own name) rather than being pre-empted by the archive.
    expect(repointOf("rep-a")![0].data).toEqual({
      masterCampaignId: "tgt-1",
      brandId: null,
      name: "Axle", // kept its own — target.name is taken by the unrelated row
      logo: "logo-abc",
    });
    expect(json.keptName).toEqual([{ campaignId: "rep-a", ownerName: "Creator A" }]);
  });

  it("standalone target: the duplicate scan offers the database ONLY the masterCampaignId branch — the same-name branch is absent", async () => {
    cfg.target = { ...TARGET, brandId: null };
    cfg.replicas = [REPLICAS[0]].map((r) => ({ ...r }));

    await call({ targetMasterId: "tgt-1" });

    const where = existingScanFor("creator-a")!;
    expect(where.brandId).toBeNull();
    expect(where.OR).toEqual([{ masterCampaignId: "tgt-1" }]);
  });

  it("standalone target: a REAL duplicate (owner already LINKED to the target master) is still detected and archived when empty", async () => {
    cfg.target = { ...TARGET, brandId: null };
    cfg.replicas = [REPLICAS[0]].map((r) => ({ ...r }));
    cfg.replicaCounts = { "rep-a": { accounts: 0, posts: 0 } };
    // Branch 1 material: an active row already pointing at the target master.
    cfg.otherRows = [
      {
        userId: "creator-a",
        masterCampaignId: "tgt-1",
        name: "Whatever Else",
        brandId: null,
      },
    ];

    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.absorbed).toBe(0);
    expect(json.archivedEmpty).toBe(1);
    expect(repointOf("rep-a")).toBeUndefined();
    expect(archiveOf("rep-a")![0].data.archiveReason).toBe("ABSORBED_DUPLICATE");
  });

  it("BRAND-LINKED target: behavior unchanged — the same-name/unlinked branch is still sent AND still archives a legacy empty duplicate under that brand", async () => {
    // Default TARGET: brandId "brand-1", name "Axle Platform".
    cfg.replicas = [REPLICAS[0]].map((r) => ({ ...r }));
    cfg.replicaCounts = { "rep-a": { accounts: 0, posts: 0 } };
    // The legacy shape this fallback exists for: a row already under the
    // brand, same name as the master, but never linked by masterCampaignId.
    cfg.otherRows = [
      {
        userId: "creator-a",
        masterCampaignId: null,
        name: "Axle Platform",
        brandId: "brand-1",
      },
    ];

    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(200);
    const json = await res.json();

    // The query shape is byte-identical to before this change: BOTH branches.
    const where = existingScanFor("creator-a")!;
    expect(where.brandId).toBe("brand-1");
    expect(where.OR).toEqual([
      { masterCampaignId: "tgt-1" },
      { masterCampaignId: null, name: "Axle Platform" },
    ]);

    // ...and it still resolves as a duplicate, archived because it is empty.
    expect(json.absorbed).toBe(0);
    expect(json.archivedEmpty).toBe(1);
    expect(repointOf("rep-a")).toBeUndefined();
    expect(archiveOf("rep-a")![0].data.archiveReason).toBe("ABSORBED_DUPLICATE");
  });
});

// ─── M1: a standalone target must still get its post-tx side effects. The
// canonical lifecycle (lib/campaign/join-campaign.ts) runs the GROUP-scoped
// inspiration sync in its brandless branch and stamps the niche on both
// shapes. Group inspiration self-heals at the 04:00 reconcile; the niche stamp
// has NO reconcile job, so a creator skipped here whose accounts are already
// connected keeps popularNicheId null permanently.
describe("POST /api/admin/campaigns/[id]/absorb — standalone-target side effects (M1)", () => {
  beforeEach(() => {
    cfg.target = { ...TARGET, brandId: null }; // standalone, nicheId "niche-1"
  });

  it("runs GROUP inspiration sync (never the brand one) for every re-pointed creator, keyed on the TARGET MASTER id", async () => {
    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(200);

    expect(syncGroupInspirationMock).toHaveBeenCalledTimes(2);
    expect(syncGroupInspirationMock).toHaveBeenCalledWith("tgt-1", "creator-a");
    expect(syncGroupInspirationMock).toHaveBeenCalledWith("tgt-1", "creator-b");
    expect(syncBrandInspirationMock).not.toHaveBeenCalled();
  });

  it("stamps the niche for every re-pointed creator — the stamp is NOT brand-gated (no reconcile job would ever fix a miss)", async () => {
    await call({ targetMasterId: "tgt-1" });

    expect(stampNicheMock).toHaveBeenCalledTimes(2);
    expect(stampNicheMock).toHaveBeenCalledWith("rep-a", "creator-a");
    expect(stampNicheMock).toHaveBeenCalledWith("rep-b", "creator-b");
  });

  it("target without a niche → no stamp, but group inspiration still syncs", async () => {
    cfg.target = { ...TARGET, brandId: null, nicheId: null };
    await call({ targetMasterId: "tgt-1" });

    expect(stampNicheMock).not.toHaveBeenCalled();
    expect(syncGroupInspirationMock).toHaveBeenCalledTimes(2);
  });

  it("side effects fire ONLY for re-pointed creators — never for archived/skipped duplicates", async () => {
    cfg.ownersInTarget = new Set(["creator-b"]);
    cfg.replicaCounts = { "rep-b": { accounts: 0, posts: 0 } }; // empty dup → archived

    await call({ targetMasterId: "tgt-1" });

    expect(syncGroupInspirationMock).toHaveBeenCalledTimes(1);
    expect(syncGroupInspirationMock).toHaveBeenCalledWith("tgt-1", "creator-a");
    expect(stampNicheMock).toHaveBeenCalledTimes(1);
    expect(stampNicheMock).toHaveBeenCalledWith("rep-a", "creator-a");
  });

  it("a THROWING side effect never 500s an absorb that already committed", async () => {
    syncGroupInspirationMock.mockRejectedValue(new Error("group inspiration blip"));
    stampNicheMock.mockRejectedValue(new Error("niche stamp blip"));

    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.absorbed).toBe(2);
    expect(json.sourceArchived).toBe(true);
  });

  it("BRAND-LINKED target still uses the BRAND sync, never the group one", async () => {
    cfg.target = { ...TARGET }; // brandId "brand-1"
    await call({ targetMasterId: "tgt-1" });

    expect(syncBrandInspirationMock).toHaveBeenCalledTimes(2);
    expect(syncBrandInspirationMock).toHaveBeenCalledWith("brand-1", "creator-a");
    expect(syncGroupInspirationMock).not.toHaveBeenCalled();
    expect(stampNicheMock).toHaveBeenCalledTimes(2);
  });
});

// ─── m1: `isMaster` is required on BOTH target shapes. The brand-linked
// branch used to check only (brandId !== null && userId === brandId), so a
// brand-OWNED non-master row was accepted and written to while the error
// string claimed "Target must be an active master UGC deal." It is reachable
// from the UI: app/api/admin/campaigns/route.ts surfaces
// `isMaster || (brandId !== null && userId === brandId)` as "masters".
describe("POST /api/admin/campaigns/[id]/absorb — isMaster required on BOTH target shapes (m1)", () => {
  function assertNoWrites() {
    expect(txUpdate).not.toHaveBeenCalled();
    expect(txMembershipUpsert).not.toHaveBeenCalled();
    expect(rootMembershipUpsert).not.toHaveBeenCalled();
    expect(txMock).not.toHaveBeenCalled();
  }

  it("brand-owned target (userId === brandId) with isMaster FALSE → 400, no writes", async () => {
    cfg.target = { ...TARGET, isMaster: false }; // brandId "brand-1", userId "brand-1"
    const res = await call({ targetMasterId: "tgt-1" });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/Target must be an active master UGC deal/);
    assertNoWrites();
  });

  it("brand-owned target with isMaster FALSE reached by a BRAND-LINKED source → 400, no writes", async () => {
    cfg.sourceId = "src-2";
    cfg.source = { ...SOURCE_BRANDED }; // same brand as target
    cfg.target = { ...TARGET, isMaster: false };
    const res = await call({ targetMasterId: "tgt-1" }, "src-2");
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/Target must be an active master UGC deal/);
    assertNoWrites();
  });

  it("both shapes with isMaster TRUE are still accepted (the guard rejects only non-masters)", async () => {
    expect((await call({ targetMasterId: "tgt-1" })).status).toBe(200);
    vi.clearAllMocks();
    // re-arm after clearAllMocks
    requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
    rootFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === cfg.sourceId ? cfg.source : where.id === cfg.targetId ? cfg.target : null,
    );
    txFindMany.mockImplementation(async () => cfg.replicas);
    txFindFirst.mockResolvedValue(null);
    txUpdate.mockResolvedValue({});
    cfg.target = { ...TARGET, brandId: null };
    expect((await call({ targetMasterId: "tgt-1" })).status).toBe(200);
  });
});
