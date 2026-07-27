/**
 * joinBrandCampaign — graceful concurrent FIRST join (verifier finding F2).
 *
 * Two parallel first-joins (two browser tabs) both read the pre-create
 * `existing` lookup as null, then race prisma.campaign.create against the
 * partial unique Campaign_userId_name_active_key. The data invariant already
 * holds either way — Postgres refuses the loser's duplicate row — but before
 * this fix the loser's P2002 propagated raw to the JSON boundary as a generic
 * 500 ("Couldn't join"). This suite pins the recovery: on P2002 from THAT
 * create only, re-run the same existing-replica lookup the alreadyLinked
 * branch uses and hand back its row with alreadyLinked ("linked") semantics —
 * no second create, no re-run of the winner's inspiration/niche side effects
 * (those already ran on the winning call). The BrandMembership upsert DOES
 * re-run on the loser path (PR #1120 repair): it is idempotent by design, and
 * a brand-linked master's redirect (e.g. /community-view/{brandId}) 404s for
 * a non-member, so the loser must still end up a member.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const userFindUniqueMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const campaignCreateMock = vi.fn();
const brandMembershipUpsertMock = vi.fn();
const autoAddInspirationMock = vi.fn();
const syncGroupInspirationMock = vi.fn();
const stampNicheMock = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (a: unknown) => userFindUniqueMock(a) },
    campaign: {
      findFirst: (a: unknown) => campaignFindFirstMock(a),
      create: (a: unknown) => campaignCreateMock(a),
    },
    brandMembership: { upsert: (a: unknown) => brandMembershipUpsertMock(a) },
  },
}));
vi.mock("@/lib/plan", () => ({
  canCreateCampaign: vi.fn(async () => ({ allowed: true })),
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

import { joinBrandCampaign } from "@/lib/campaign/join-campaign";

const CREATOR = "creator-1";
const MASTER_ID = "master-a";
const BRAND_ID = "brand-7";

/** A brand-linked, unarchived, non-replica master — the FIRST-join path. */
function master(over: Record<string, unknown> = {}) {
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
    ...over,
  };
}

function p2002(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    "Unique constraint failed on the fields: (`userId`,`name`)",
    { code: "P2002", clientVersion: "test" },
  );
}

/** Route findFirst: master lookup (where.id) vs the userId same-name lookup. */
function wireFindFirst(userIdLookupResults: ReadonlyArray<unknown>) {
  let call = 0;
  campaignFindFirstMock.mockImplementation(
    (args: { where?: Record<string, unknown> }) => {
      if (args?.where && "id" in args.where) return Promise.resolve(master());
      const result = userIdLookupResults[Math.min(call, userIdLookupResults.length - 1)];
      call += 1;
      return Promise.resolve(result ?? null);
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  userFindUniqueMock.mockResolvedValue({
    role: "CREATOR",
    isCreatorEnabled: false,
  });
  brandMembershipUpsertMock.mockResolvedValue({});
  autoAddInspirationMock.mockResolvedValue(undefined);
  syncGroupInspirationMock.mockResolvedValue(undefined);
  stampNicheMock.mockResolvedValue(undefined);
});

describe("joinBrandCampaign — graceful concurrent first-join (F2)", () => {
  it("create throws P2002; re-lookup finds the racer's replica → alreadyLinked result shape, NO second create", async () => {
    const racerReplica = {
      id: "replica-winner",
      userId: CREATOR,
      brandId: BRAND_ID,
      masterCampaignId: MASTER_ID,
      name: "Acme Open",
      archivedAt: null,
    };
    // 1st userId-shaped lookup (pre-create `existing` check) → null: both tabs
    // raced past this. 2nd (post-P2002 recovery) → the winner's already-linked row.
    wireFindFirst([null, racerReplica]);
    campaignCreateMock.mockRejectedValue(p2002());

    const r = await joinBrandCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.status).toBe("linked");
      expect(r.campaign).toEqual(racerReplica);
    }
    // The loser must not retry the create — the winner's row is authoritative.
    expect(campaignCreateMock).toHaveBeenCalledTimes(1);
    // BrandMembership is idempotent by design, so the loser re-running it is
    // safe and required — it's what makes the loser an actual member (PR
    // #1120 repair: a brand-scoped redirect otherwise 404s a non-member).
    expect(brandMembershipUpsertMock).toHaveBeenCalledTimes(1);
    expect(brandMembershipUpsertMock).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: BRAND_ID, creatorId: CREATOR } },
      create: { brandId: BRAND_ID, creatorId: CREATOR },
      update: {},
    });
    // The winner's own call already ran these best-effort side effects — the
    // loser must NOT duplicate them (would race the still-in-flight winner).
    expect(autoAddInspirationMock).not.toHaveBeenCalled();
    expect(stampNicheMock).not.toHaveBeenCalled();
  });

  it("create throws a NON-P2002 error → propagates untouched (surfaces as a real 500)", async () => {
    wireFindFirst([null]);
    const dbErr = new Error("connection reset by peer");
    campaignCreateMock.mockRejectedValue(dbErr);

    await expect(
      joinBrandCampaign({ creatorId: CREATOR, masterCampaignId: MASTER_ID }),
    ).rejects.toThrow("connection reset by peer");
    // Only the ORIGINAL failing create attempt happened — no recovery lookup
    // triggered on a non-P2002 error path (asserted implicitly by the reject).
    expect(campaignCreateMock).toHaveBeenCalledTimes(1);
  });

  it("P2002 but the race re-lookup finds NOTHING (pathological) → the original P2002 is rethrown", async () => {
    // Every userId-shaped lookup — including the post-catch recovery — is null.
    wireFindFirst([null, null]);
    const err = p2002();
    campaignCreateMock.mockRejectedValue(err);

    await expect(
      joinBrandCampaign({ creatorId: CREATOR, masterCampaignId: MASTER_ID }),
    ).rejects.toBe(err);
    expect(campaignCreateMock).toHaveBeenCalledTimes(1);
  });

  it("CONTROL — happy path (no race): create succeeds normally, status 'created', side effects run once", async () => {
    wireFindFirst([null]);
    campaignCreateMock.mockImplementation(
      (args: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: "replica-1", ...args.data }),
    );

    const r = await joinBrandCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.status).toBe("created");
      expect(r.campaign.id).toBe("replica-1");
    }
    expect(campaignCreateMock).toHaveBeenCalledTimes(1);
    expect(brandMembershipUpsertMock).toHaveBeenCalledTimes(1);
    expect(autoAddInspirationMock).toHaveBeenCalledTimes(1);
    expect(stampNicheMock).toHaveBeenCalledTimes(1);
  });
});
