/**
 * finishJoinOpenCampaign — brand-approval-carry at FINISH (task #53, owner
 * 2026-07-18: "Approval before posting should only be on brand Campaigns").
 * A dedicated file (not folded into finish-join-campaign.test.ts, which is
 * already 1000+ lines) pinning the CREATE-path and LINK-path carry
 * behaviour this PR adds to lib/campaign/finish-join-campaign.ts.
 *
 * Reuses the SAME mocked-Prisma tx scaffolding as finish-join-campaign.test.ts
 * (kept in lockstep deliberately — a genuine copy, not an import, so this file
 * stays self-contained and readable standalone).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const txUserFindUniqueMock = vi.fn();
const txMasterFindFirstMock = vi.fn();
const txReplicaByMasterFindFirstMock = vi.fn();
const txExistingFindFirstMock = vi.fn();
const txCampaignCreateMock = vi.fn();
const txCampaignUpdateMock = vi.fn();
const txBrandMembershipUpsertMock = vi.fn();
const canCreateCampaignMock = vi.fn();
const autoAddInspirationMock = vi.fn();
const syncGroupInspirationMock = vi.fn();
const stampNicheMock = vi.fn();

const txMock = {
  user: { findUnique: (a: unknown) => txUserFindUniqueMock(a) },
  campaign: {
    findFirst: (a: {
      where?: { id?: unknown; name?: unknown; masterCampaignId?: unknown };
    }) => {
      if (a?.where?.name !== undefined) return txExistingFindFirstMock(a);
      if (a?.where?.masterCampaignId !== undefined)
        return txReplicaByMasterFindFirstMock(a);
      return txMasterFindFirstMock(a);
    },
    create: (a: unknown) => txCampaignCreateMock(a),
    update: (a: unknown) => txCampaignUpdateMock(a),
  },
  brandMembership: { upsert: (a: unknown) => txBrandMembershipUpsertMock(a) },
};

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => unknown) => Promise.resolve(fn(txMock)),
    campaign: { findFirst: (a: unknown) => a },
  },
}));
vi.mock("@/lib/plan", () => ({
  canCreateCampaign: (userId: string, db?: unknown) =>
    canCreateCampaignMock(userId, db),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  autoAddBrandCreatorsAsInspirationSources: (...a: unknown[]) =>
    autoAddInspirationMock(...a),
  syncGroupInspirationForCreator: (...a: unknown[]) =>
    syncGroupInspirationMock(...a),
}));
vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampCreatorNicheFromCampaign: (...a: unknown[]) => stampNicheMock(...a),
}));

import { finishJoinOpenCampaign } from "@/lib/campaign/finish-join-campaign";

const CREATOR = "creator-1";
const MASTER_ID = "master-a";
const BRAND_ID = "brand-7";

/** A brand-linked, unarchived, joinable, non-replica master with orgType loaded. */
function brandMaster(over: Record<string, unknown> = {}) {
  return {
    id: MASTER_ID,
    userId: "admin-9",
    brandId: BRAND_ID,
    isMaster: true,
    masterCampaignId: null,
    archivedAt: null,
    isJoinable: true,
    name: "Acme Open",
    description: "brand desc",
    color: "#111111",
    logo: null,
    paymentPerVideo: 25,
    basePayMinViews: 1000,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
    defaultHashtags: "#brand #fixed",
    dailyVideos: 4,
    requireApproval: true,
    approvalMode: "ON_SITE",
    postIntervalMin: 90,
    brand: { orgType: "BRAND" },
    ...over,
  };
}

/** A STANDALONE master — brandId null, fully editable, no brand relation. */
function standaloneMaster(over: Record<string, unknown> = {}) {
  return brandMaster({
    id: "master-b",
    brandId: null,
    brand: null,
    name: "Solo Run",
    requireApproval: false,
    approvalMode: "NONE",
    postIntervalMin: null,
    ...over,
  });
}

/** A COMMUNITY-org master — brandId set, but brand.orgType is COMMUNITY. */
function communityMaster(over: Record<string, unknown> = {}) {
  return brandMaster({
    id: "master-c",
    brandId: "community-org-1",
    brand: { orgType: "COMMUNITY" },
    name: "Community Run",
    ...over,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  txUserFindUniqueMock.mockResolvedValue({
    role: "CREATOR",
    isCreatorEnabled: false,
  });
  txReplicaByMasterFindFirstMock.mockResolvedValue(null);
  txExistingFindFirstMock.mockResolvedValue(null);
  txBrandMembershipUpsertMock.mockResolvedValue({});
  canCreateCampaignMock.mockResolvedValue({ allowed: true });
  autoAddInspirationMock.mockResolvedValue(undefined);
  syncGroupInspirationMock.mockResolvedValue(undefined);
  stampNicheMock.mockResolvedValue(undefined);
  txCampaignCreateMock.mockImplementation((args: { data: Record<string, unknown> }) =>
    Promise.resolve({ id: "replica-new", ...args.data }),
  );
  txCampaignUpdateMock.mockImplementation(
    (args: { where: { id: string }; data: Record<string, unknown> }) =>
      Promise.resolve({ id: args.where.id, ...args.data }),
  );
});

describe("finishJoinOpenCampaign — brand-approval-carry (CREATE path)", () => {
  it("(happy) brand master → replica create data includes requireApproval/approvalMode/postIntervalMin copied EXACTLY from the master", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(true);
    const data = txCampaignCreateMock.mock.calls[0][0].data;
    expect(data.requireApproval).toBe(true);
    expect(data.approvalMode).toBe("ON_SITE");
    expect(data.postIntervalMin).toBe(90);
  });

  it("(negative) standalone master (brandId null) → the three keys are ABSENT from create data, not just falsy", async () => {
    txMasterFindFirstMock.mockResolvedValue(standaloneMaster());

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
    });

    expect(r.ok).toBe(true);
    const data = txCampaignCreateMock.mock.calls[0][0].data;
    expect("requireApproval" in data).toBe(false);
    expect("approvalMode" in data).toBe(false);
    expect("postIntervalMin" in data).toBe(false);
  });

  it("(negative) COMMUNITY-org master → the three keys are ABSENT from create data even though the master's own values are truthy", async () => {
    txMasterFindFirstMock.mockResolvedValue(
      communityMaster({ requireApproval: true, approvalMode: "SLACK", postIntervalMin: 30 }),
    );

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-c",
    });

    expect(r.ok).toBe(true);
    const data = txCampaignCreateMock.mock.calls[0][0].data;
    expect("requireApproval" in data).toBe(false);
    expect("approvalMode" in data).toBe(false);
    expect("postIntervalMin" in data).toBe(false);
  });

  it("(negative) brand master but brand.orgType NOT loaded (relation missing) → FAIL CLOSED, keys ABSENT", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster({ brand: null }));

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(true);
    const data = txCampaignCreateMock.mock.calls[0][0].data;
    expect("requireApproval" in data).toBe(false);
    expect("approvalMode" in data).toBe(false);
    expect("postIntervalMin" in data).toBe(false);
  });

  it("(negative) JoinEdits cannot set/override the carried fields — they don't exist on the JoinEdits type and are never read by buildReplicaData; master's carried values win", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());

    // A JoinEdits object can't even express requireApproval/approvalMode/
    // postIntervalMin at the type level (see JoinEdits in
    // finish-join-campaign.ts). We simulate a client that tries anyway by
    // widening past the type — the server-side data flow must ignore it.
    const tamperedEdits = {
      notes: "my note",
      requireApproval: false,
      approvalMode: "NONE",
      postIntervalMin: 5,
    } as unknown as Parameters<typeof finishJoinOpenCampaign>[0]["edits"];

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
      edits: tamperedEdits,
    });

    expect(r.ok).toBe(true);
    const data = txCampaignCreateMock.mock.calls[0][0].data;
    // The master's carried values win — the tampered edit fields never reach
    // the data object's approval/cadence fields.
    expect(data.requireApproval).toBe(true);
    expect(data.approvalMode).toBe("ON_SITE");
    expect(data.postIntervalMin).toBe(90);
    expect(data.notes).toBe("my note"); // notes IS honoured (creator's own field)
  });

  it("gate integration: a brand replica created via the carry needs approval; a standalone replica never does", async () => {
    const { postNeedsApproval } = await import("@/lib/approval/gate");

    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    const brandResult = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });
    expect(brandResult.ok).toBe(true);
    if (brandResult.ok) {
      expect(
        postNeedsApproval({
          brandId: brandResult.campaign.brandId,
          brand: { orgType: "BRAND" },
          requireApproval: brandResult.campaign.requireApproval,
          approvalMode: brandResult.campaign.approvalMode,
        }),
      ).toBe(true);
    }

    vi.clearAllMocks();
    txUserFindUniqueMock.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false });
    txReplicaByMasterFindFirstMock.mockResolvedValue(null);
    txExistingFindFirstMock.mockResolvedValue(null);
    canCreateCampaignMock.mockResolvedValue({ allowed: true });
    txCampaignCreateMock.mockImplementation((args: { data: Record<string, unknown> }) =>
      Promise.resolve({ id: "replica-standalone", ...args.data }),
    );

    txMasterFindFirstMock.mockResolvedValue(standaloneMaster());
    const standaloneResult = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
    });
    expect(standaloneResult.ok).toBe(true);
    if (standaloneResult.ok) {
      expect(
        postNeedsApproval({
          brandId: standaloneResult.campaign.brandId,
          brand: null,
          requireApproval: standaloneResult.campaign.requireApproval,
          approvalMode: standaloneResult.campaign.approvalMode,
        }),
      ).toBe(false);
    }
  });
});

describe("finishJoinOpenCampaign — brand-approval-carry (LINK/UPDATE path)", () => {
  it("(happy) existing replica re-linked to a brand master → requireApproval/approvalMode/postIntervalMin ALIGNED to the master", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    txExistingFindFirstMock.mockResolvedValue({
      id: "own-standalone",
      userId: CREATOR,
      name: "Acme Open",
      brandId: null,
      masterCampaignId: null,
      isMaster: false,
      archivedAt: null,
      requireApproval: false,
      approvalMode: "NONE",
      postIntervalMin: 15,
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("linked");
    const upd = txCampaignUpdateMock.mock.calls[0][0];
    expect(upd.data.requireApproval).toBe(true);
    expect(upd.data.approvalMode).toBe("ON_SITE");
    expect(upd.data.postIntervalMin).toBe(90);
  });

  it("refuseLink: an eligible same-name row is refused with NAME_CONFLICT, never re-pointed", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    txExistingFindFirstMock.mockResolvedValue({
      id: "own-standalone",
      userId: CREATOR,
      name: "Acme Open",
      brandId: null,
      masterCampaignId: null,
      isMaster: false,
      archivedAt: null,
      requireApproval: false,
      approvalMode: "NONE",
      postIntervalMin: 15,
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
      refuseLink: true,
    });

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("NAME_CONFLICT");
    expect(txCampaignUpdateMock).not.toHaveBeenCalled();
  });

  it("(edge) master.postIntervalMin=null + replica already has 90 → replica KEEPS 90 (key omitted, not nulled); requireApproval/approvalMode still align", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster({ postIntervalMin: null }));
    txExistingFindFirstMock.mockResolvedValue({
      id: "own-standalone",
      userId: CREATOR,
      name: "Acme Open",
      brandId: null,
      masterCampaignId: null,
      isMaster: false,
      archivedAt: null,
      requireApproval: false,
      approvalMode: "NONE",
      postIntervalMin: 90,
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(true);
    const upd = txCampaignUpdateMock.mock.calls[0][0];
    expect(upd.data.requireApproval).toBe(true);
    expect(upd.data.approvalMode).toBe("ON_SITE");
    // postIntervalMin key must be ABSENT from the update payload — Prisma
    // never touches the column, so the pre-existing 90 survives untouched.
    expect("postIntervalMin" in upd.data).toBe(false);
  });

  it("(negative) standalone master link → no approval/cadence keys added to the update payload", async () => {
    txMasterFindFirstMock.mockResolvedValue(standaloneMaster());
    txExistingFindFirstMock.mockResolvedValue({
      id: "own-standalone",
      userId: CREATOR,
      name: "Solo Run",
      brandId: null,
      masterCampaignId: null,
      isMaster: false,
      archivedAt: null,
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
    });

    expect(r.ok).toBe(true);
    const upd = txCampaignUpdateMock.mock.calls[0][0];
    expect("requireApproval" in upd.data).toBe(false);
    expect("approvalMode" in upd.data).toBe(false);
    expect("postIntervalMin" in upd.data).toBe(false);
  });
});
