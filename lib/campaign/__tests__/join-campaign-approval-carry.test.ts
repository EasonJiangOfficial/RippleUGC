/**
 * joinBrandCampaign — brand-approval-carry (task #53, owner 2026-07-18:
 * "Approval before posting should only be on brand Campaigns"). The legacy
 * join path (invite-code connect, admin link-creators/fuzzy-merge) gets the
 * SAME carry as the FINISH wizard path — same shared helper
 * (lib/campaign/brand-approval-carry.ts).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const userFindUniqueMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const campaignCreateMock = vi.fn();
const campaignUpdateMock = vi.fn();
const brandMembershipUpsertMock = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (a: unknown) => userFindUniqueMock(a) },
    campaign: {
      findFirst: (a: unknown) => campaignFindFirstMock(a),
      create: (a: unknown) => campaignCreateMock(a),
      update: (a: unknown) => campaignUpdateMock(a),
    },
    brandMembership: { upsert: (a: unknown) => brandMembershipUpsertMock(a) },
  },
}));
vi.mock("@/lib/plan", () => ({ canCreateCampaign: vi.fn(async () => ({ allowed: true })) }));
vi.mock("@/lib/brand-inspiration", () => ({
  autoAddBrandCreatorsAsInspirationSources: vi.fn(async () => undefined),
  syncGroupInspirationForCreator: vi.fn(async () => undefined),
}));
vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampCreatorNicheFromCampaign: vi.fn(async () => undefined),
}));

import { joinBrandCampaign } from "@/lib/campaign/join-campaign";

const CREATOR = "creator-1";
const MASTER_ID = "master-a";
const BRAND_ID = "brand-7";

/** A brand-linked master with brand.orgType loaded (as `include` now fetches). */
function brandMaster(over: Record<string, unknown> = {}) {
  return {
    id: MASTER_ID,
    userId: "admin-9",
    brandId: BRAND_ID,
    isMaster: false,
    masterCampaignId: null,
    archivedAt: null,
    name: "Acme Open",
    description: "desc",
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

function standaloneMaster(over: Record<string, unknown> = {}) {
  return brandMaster({
    brandId: null,
    brand: null,
    requireApproval: false,
    approvalMode: "NONE",
    postIntervalMin: null,
    ...over,
  });
}

function communityMaster(over: Record<string, unknown> = {}) {
  return brandMaster({
    brandId: "community-org-1",
    brand: { orgType: "COMMUNITY" },
    ...over,
  });
}

/** Route the two findFirst calls: master lookup vs the creator's existing row. */
function wire(master: Record<string, unknown>, existing: Record<string, unknown> | null) {
  campaignFindFirstMock.mockImplementation((args: { where?: Record<string, unknown> }) => {
    if (args?.where && "userId" in args.where) return Promise.resolve(existing);
    return Promise.resolve(master);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  userFindUniqueMock.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false });
  brandMembershipUpsertMock.mockResolvedValue({});
  campaignCreateMock.mockImplementation((args: { data: Record<string, unknown> }) =>
    Promise.resolve({ id: "replica-new", ...args.data }),
  );
  campaignUpdateMock.mockImplementation((args: { data: Record<string, unknown> }) =>
    Promise.resolve({ id: "replica-1", brandId: BRAND_ID, ...args.data }),
  );
});

describe("joinBrandCampaign — brand-approval-carry (CREATE path)", () => {
  it("(happy) brand master → create data includes requireApproval/approvalMode/postIntervalMin copied EXACTLY", async () => {
    wire(brandMaster(), null);

    const r = await joinBrandCampaign({ creatorId: CREATOR, masterCampaignId: MASTER_ID });

    expect(r.ok).toBe(true);
    const data = campaignCreateMock.mock.calls[0][0].data;
    expect(data.requireApproval).toBe(true);
    expect(data.approvalMode).toBe("ON_SITE");
    expect(data.postIntervalMin).toBe(90);
  });

  it("(negative) standalone master → the three keys are ABSENT from create data", async () => {
    wire(standaloneMaster(), null);

    const r = await joinBrandCampaign({ creatorId: CREATOR, masterCampaignId: MASTER_ID });

    expect(r.ok).toBe(true);
    const data = campaignCreateMock.mock.calls[0][0].data;
    expect("requireApproval" in data).toBe(false);
    expect("approvalMode" in data).toBe(false);
    expect("postIntervalMin" in data).toBe(false);
  });

  it("(negative) COMMUNITY-org master → the three keys are ABSENT from create data", async () => {
    wire(communityMaster(), null);

    const r = await joinBrandCampaign({ creatorId: CREATOR, masterCampaignId: MASTER_ID });

    expect(r.ok).toBe(true);
    const data = campaignCreateMock.mock.calls[0][0].data;
    expect("requireApproval" in data).toBe(false);
    expect("approvalMode" in data).toBe(false);
    expect("postIntervalMin" in data).toBe(false);
  });

  it("(negative) orgType not loaded (brand relation missing) → FAIL CLOSED, keys ABSENT", async () => {
    wire(brandMaster({ brand: undefined }), null);

    const r = await joinBrandCampaign({ creatorId: CREATOR, masterCampaignId: MASTER_ID });

    expect(r.ok).toBe(true);
    const data = campaignCreateMock.mock.calls[0][0].data;
    expect("requireApproval" in data).toBe(false);
    expect("approvalMode" in data).toBe(false);
    expect("postIntervalMin" in data).toBe(false);
  });

  it("copyPay=false (admin group flow) does NOT suppress the approval carry — approval fields are not pay fields", async () => {
    wire(brandMaster(), null);

    const r = await joinBrandCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
      copyPay: false,
    });

    expect(r.ok).toBe(true);
    const data = campaignCreateMock.mock.calls[0][0].data;
    // Pay was NOT copied (copyPay:false)…
    expect(data.paymentPerVideo).toBeUndefined();
    // …but approval config still carries — it isn't gated by copyPay.
    expect(data.requireApproval).toBe(true);
    expect(data.approvalMode).toBe("ON_SITE");
    expect(data.postIntervalMin).toBe(90);
  });
});

describe("joinBrandCampaign — brand-approval-carry (LINK/UPDATE path)", () => {
  it("(happy) existing replica re-linked (first link, unlinked row) to a brand master → requireApproval/approvalMode/postIntervalMin ALIGNED", async () => {
    wire(brandMaster(), {
      id: "replica-1",
      brandId: null,
      masterCampaignId: null, // alreadyLinked === false
    });

    const r = await joinBrandCampaign({ creatorId: CREATOR, masterCampaignId: MASTER_ID });

    expect(r.ok).toBe(true);
    const data = campaignUpdateMock.mock.calls[0][0].data;
    expect(data.requireApproval).toBe(true);
    expect(data.approvalMode).toBe("ON_SITE");
    expect(data.postIntervalMin).toBe(90);
  });

  it("(happy) RE-link of an ALREADY-linked row still aligns approval fields EVERY time (unlike payFields, which is deliberately skipped once alreadyLinked)", async () => {
    wire(brandMaster({ requireApproval: true, approvalMode: "DISCORD", postIntervalMin: 120 }), {
      id: "replica-1",
      brandId: BRAND_ID,
      masterCampaignId: MASTER_ID, // alreadyLinked === true
    });

    const r = await joinBrandCampaign({ creatorId: CREATOR, masterCampaignId: MASTER_ID });

    expect(r.ok).toBe(true);
    const data = campaignUpdateMock.mock.calls[0][0].data;
    // Pay fields were NOT re-copied (existing alreadyLinked behavior)…
    expect(data.paymentPerVideo).toBeUndefined();
    // …but approval/cadence DID align — "a re-link is a fresh join event".
    expect(data.requireApproval).toBe(true);
    expect(data.approvalMode).toBe("DISCORD");
    expect(data.postIntervalMin).toBe(120);
  });

  it("(edge) master.postIntervalMin=null + replica already has 90 → replica KEEPS 90 (key omitted); requireApproval still aligns", async () => {
    wire(brandMaster({ postIntervalMin: null }), {
      id: "replica-1",
      brandId: null,
      masterCampaignId: null,
    });

    const r = await joinBrandCampaign({ creatorId: CREATOR, masterCampaignId: MASTER_ID });

    expect(r.ok).toBe(true);
    const data = campaignUpdateMock.mock.calls[0][0].data;
    expect(data.requireApproval).toBe(true);
    expect(data.approvalMode).toBe("ON_SITE");
    expect("postIntervalMin" in data).toBe(false);
  });

  it("(negative) standalone master link → no approval/cadence keys added to the update payload", async () => {
    wire(standaloneMaster(), {
      id: "replica-1",
      brandId: null,
      masterCampaignId: null,
    });

    const r = await joinBrandCampaign({ creatorId: CREATOR, masterCampaignId: MASTER_ID });

    expect(r.ok).toBe(true);
    const data = campaignUpdateMock.mock.calls[0][0].data;
    expect("requireApproval" in data).toBe(false);
    expect("approvalMode" in data).toBe(false);
    expect("postIntervalMin" in data).toBe(false);
  });
});
