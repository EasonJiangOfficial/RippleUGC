/**
 * GET /api/campaigns/joinable — the creator "Join a campaign" picker.
 *
 * Locks the visibility contract that drives whether the tab shows cards or the
 * "No open campaigns" empty state (owner report: the tab was always empty).
 * The list is the set of admin-flagged OPEN masters MINUS the ones the viewing
 * creator already holds:
 *   - a joinable master the creator hasn't joined            → DOES appear
 *   - a master the creator already joined (exact link)       → hidden
 *   - a master whose same name the creator already GROUPED    → hidden
 *   - a same-name UNLINKED manual campaign                    → still appears
 *     (join relinks it — regression from the 2026-07-02 fix)
 *   - a non-master branded row (a replica)                    → never appears
 *   - the DB query is scoped to isJoinable:true (+ not archived, master-only),
 *     so non-joinable / archived campaigns can never surface.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSessionMock = vi.fn();
const userFindUniqueMock = vi.fn();
const campaignFindManyMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (a: unknown) => userFindUniqueMock(a) },
    campaign: { findMany: (a: unknown) => campaignFindManyMock(a) },
  },
}));

// toNumOrNull: Decimal → number at the API boundary (passthrough for tests).
vi.mock("@/lib/money", () => ({
  toNumOrNull: (v: unknown) => (v == null ? null : Number(v)),
}));

// Logo signing is best-effort; keep it deterministic + offline.
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(async (p: string) => `signed://${p}`),
}));

import { GET } from "../route";

const CREATOR_ID = "creator-1";
const ADMIN_ID = "admin-1";

/** A standalone, admin-flagged OPEN master the creator can join. */
function openMaster(over: Record<string, unknown> = {}) {
  return {
    id: "master-a",
    userId: ADMIN_ID,
    brandId: null,
    isMaster: true,
    name: "Lift Off",
    description: null,
    color: "#111111",
    logo: null,
    paymentPerVideo: 50,
    basePayMinViews: 0,
    viewBonuses: null,
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    requiredPlatforms: [],
    niche: null,
    brand: null,
    ...over,
  };
}

/**
 * Route the two findMany calls the handler fires in Promise.all: the OPEN-master
 * scan (where.isJoinable) vs. the viewer's own campaigns (where.userId).
 */
function wireFindMany(
  openMasters: unknown[],
  mine: { name: string; masterCampaignId: string | null }[],
) {
  campaignFindManyMock.mockImplementation((args: { where?: Record<string, unknown> }) => {
    if (args?.where && "isJoinable" in args.where) return Promise.resolve(openMasters);
    return Promise.resolve(mine);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: CREATOR_ID, error: null });
  userFindUniqueMock.mockResolvedValue({ role: "CREATOR" });
});

describe("GET /api/campaigns/joinable — visibility contract", () => {
  it("shows a joinable master the creator hasn't joined", async () => {
    wireFindMany([openMaster()], []);

    const res = await GET();
    const json = await res.json();

    expect(json.campaigns).toHaveLength(1);
    expect(json.campaigns[0].id).toBe("master-a");
  });

  it("surfaces the master's requiredPlatforms on the joinable card", async () => {
    wireFindMany(
      [openMaster({ requiredPlatforms: ["INSTAGRAM", "TIKTOK"] })],
      [],
    );

    const res = await GET();
    const json = await res.json();

    expect(json.campaigns[0].requiredPlatforms).toEqual([
      "INSTAGRAM",
      "TIKTOK",
    ]);
  });

  it("hides a master the creator already joined (exact masterCampaignId link)", async () => {
    wireFindMany([openMaster()], [{ name: "Lift Off", masterCampaignId: "master-a" }]);

    const res = await GET();
    const json = await res.json();

    expect(json.campaigns).toEqual([]);
  });

  it("hides a master whose same name the creator already GROUPED under another master", async () => {
    // A creator with a same-name campaign that is ALREADY grouped (linked) must
    // not see the open master — joining would collide with their grouped row.
    wireFindMany([openMaster()], [{ name: "Lift Off", masterCampaignId: "some-other-master" }]);

    const res = await GET();
    const json = await res.json();

    expect(json.campaigns).toEqual([]);
  });

  it("STILL shows the master when the creator's same-name campaign is UNLINKED", async () => {
    // Regression guard for the 2026-07-02 fix: a creator who made their own
    // "Lift Off" (ungrouped, masterCampaignId null) must still see the open
    // master so joining can LINK it. An unlinked same-name row must NOT hide it.
    wireFindMany([openMaster()], [{ name: "Lift Off", masterCampaignId: null }]);

    const res = await GET();
    const json = await res.json();

    expect(json.campaigns).toHaveLength(1);
    expect(json.campaigns[0].id).toBe("master-a");
  });

  it("never shows a non-master branded row (a replica), even if flagged joinable", async () => {
    // A brand-linked replica (brandId set, userId != brandId, isMaster false)
    // must be filtered out — only true masters are open-joinable.
    const replica = openMaster({
      id: "replica-x",
      userId: "creator-9",
      brandId: "brand-7",
      isMaster: false,
      name: "Rogue Replica",
    });
    wireFindMany([replica], []);

    const res = await GET();
    const json = await res.json();

    expect(json.campaigns).toEqual([]);
  });

  it("scopes the DB query to open (isJoinable), active masters only", async () => {
    // Non-joinable / archived / non-master rows can never surface because the
    // query filters them at the DB layer — proven by the where clause shape.
    wireFindMany([openMaster()], []);

    await GET();

    expect(campaignFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isJoinable: true,
          archivedAt: null,
          OR: [{ brandId: { not: null } }, { isMaster: true }],
        }),
      }),
    );
  });

  it("excludes a COMMUNITY-org master from the open list (communities are reachable only via the nav section, not the campaigns-page joinable picker)", async () => {
    const communityMaster = openMaster({
      id: "master-community",
      brandId: "community-org-1",
      userId: "community-org-1",
      name: "Creator Catalyst",
      brand: { brandName: "Creator Catalyst", name: null, orgType: "COMMUNITY" },
    });
    wireFindMany([communityMaster], []);

    const res = await GET();
    const json = await res.json();

    expect(json.campaigns).toEqual([]);
  });

  it("still shows a BRAND-org (non-community) master alongside a filtered-out community one", async () => {
    const brandMaster = openMaster({
      id: "master-brand",
      brandId: "brand-org-1",
      userId: "brand-org-1",
      name: "Lift Off",
      brand: { brandName: "Acme", name: null, orgType: "BRAND" },
    });
    const communityMaster = openMaster({
      id: "master-community",
      brandId: "community-org-1",
      userId: "community-org-1",
      name: "Creator Catalyst",
      brand: { brandName: "Creator Catalyst", name: null, orgType: "COMMUNITY" },
    });
    wireFindMany([brandMaster, communityMaster], []);

    const res = await GET();
    const json = await res.json();

    expect(json.campaigns).toHaveLength(1);
    expect(json.campaigns[0].id).toBe("master-brand");
  });

  it("returns an empty list (not an error) for a non-CREATOR viewer", async () => {
    userFindUniqueMock.mockResolvedValue({ role: "BRAND" });

    const res = await GET();
    const json = await res.json();

    expect(json.campaigns).toEqual([]);
    // Short-circuits before touching the campaign table.
    expect(campaignFindManyMock).not.toHaveBeenCalled();
  });
});
