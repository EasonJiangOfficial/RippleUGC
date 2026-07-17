/**
 * joinBrandCampaign — re-join idempotency (JOIN wizard T8).
 *
 * The join wizard does its join at flow entry. Re-entering it for a campaign
 * the creator ALREADY joined must NOT re-copy the master's defaults over the
 * creator's own edits (pay/hashtags/limit) — the alreadyLinked guard preserves
 * them. This suite pins that:
 *   - RE-JOIN (existing row already linked to THIS master) → the update writes
 *     ONLY the link keys; NO pay/hashtag/limit fields are re-copied.
 *   - FIRST link (unlinked same-name row) → the update DOES seed the defaults
 *     (control: proves the payFields copy is real, only skipped on re-join).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const userFindUniqueMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const campaignUpdateMock = vi.fn();
const brandMembershipUpsertMock = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (a: unknown) => userFindUniqueMock(a) },
    campaign: {
      findFirst: (a: unknown) => campaignFindFirstMock(a),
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

/** A brand-linked master carrying non-default pay + hashtag + limit values. */
function master(over: Record<string, unknown> = {}) {
  return {
    id: MASTER_ID,
    userId: "admin-9",
    brandId: BRAND_ID,
    isMaster: false,
    masterCampaignId: null,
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
    ...over,
  };
}

/** Route the two findFirst calls: master lookup vs the creator's existing row. */
function wire(existing: Record<string, unknown> | null) {
  campaignFindFirstMock.mockImplementation((args: { where?: Record<string, unknown> }) => {
    if (args?.where && "userId" in args.where) return Promise.resolve(existing);
    return Promise.resolve(master());
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  userFindUniqueMock.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false });
  brandMembershipUpsertMock.mockResolvedValue({});
  campaignUpdateMock.mockImplementation((args: { data: Record<string, unknown> }) =>
    Promise.resolve({ id: "replica-1", brandId: BRAND_ID, ...args.data }),
  );
});

describe("joinBrandCampaign — re-join idempotency (T8)", () => {
  it("does NOT re-copy master defaults when the row is ALREADY linked to this master", async () => {
    // The creator already joined: same brand, already grouped under THIS master,
    // and they have since edited nothing brand-owned — the re-join must leave
    // their row's pay/hashtags/limit untouched.
    wire({
      id: "replica-1",
      brandId: BRAND_ID,
      masterCampaignId: MASTER_ID, // alreadyLinked === true
    });

    const r = await joinBrandCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("linked");
    const data = campaignUpdateMock.mock.calls[0][0].data;
    // ONLY the link keys are written — the defaults are NOT re-copied.
    expect(data.brandId).toBe(BRAND_ID);
    expect(data.masterCampaignId).toBe(MASTER_ID);
    expect(data.paymentPerVideo).toBeUndefined();
    expect(data.basePayMinViews).toBeUndefined();
    expect(data.defaultHashtags).toBeUndefined();
    expect(data.dailyVideos).toBeUndefined();
    expect(data.cpmRate).toBeUndefined();
  });

  it("R2 #2 — same-name row is a MASTER the creator OWNS → NAME_CONFLICT, NEVER linked (no master corruption)", async () => {
    // The creator's own standalone master shares the joined master's name. Masters
    // are exempt from the active-name unique, so this is valid input — linking it
    // would set masterCampaignId on the master itself and orphan its replicas.
    wire({
      id: "my-own-master",
      brandId: null,
      masterCampaignId: null,
      isMaster: true,
    });

    const r = await joinBrandCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe("NAME_CONFLICT");
      expect(r.message).toMatch(/master campaign/i);
    }
    // The master is NEVER re-pointed — zero update.
    expect(campaignUpdateMock).not.toHaveBeenCalled();
    expect(brandMembershipUpsertMock).not.toHaveBeenCalled();
  });

  it("CONTROL — first link of an UNLINKED same-name row DOES seed the master defaults", async () => {
    // masterCampaignId null → not yet linked → the payFields copy runs (this is
    // the behavior the re-join case above deliberately skips).
    wire({
      id: "replica-1",
      brandId: null,
      masterCampaignId: null, // alreadyLinked === false
    });

    const r = await joinBrandCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(true);
    const data = campaignUpdateMock.mock.calls[0][0].data;
    expect(data.masterCampaignId).toBe(MASTER_ID);
    // The master's non-default values ARE copied on the first link.
    expect(data.paymentPerVideo).toBe(25);
    expect(data.defaultHashtags).toBe("#brand #fixed");
    expect(data.dailyVideos).toBe(4);
  });
});
