/**
 * PATCH /api/campaigns/[id] — the JOIN-wizard money + actor rails.
 *
 * The join wizard renders a brand replica's pay/hashtags/limit READ-ONLY and
 * never PATCHes them (belt). This suite pins the SERVER-SIDE backstop
 * (suspenders): even if a joiner forged a pay-lane PATCH on a brand replica,
 * the route's brand strip drops it, so the persisted pay stays the master's.
 *
 *  - T3 (money rail): an upward paymentPerVideo/basePayMinViews/name/hashtags/
 *    limit PATCH on a brand replica is a silent 200 no-op — none of those keys
 *    reach prisma.campaign.update.data. A standalone (creator-owned) replica is
 *    the control: the same pay write DOES reach the DB.
 *  - T9 (actor invariant): PATCH resolves the writer via requireSession (the raw
 *    session user), NOT resolveActingUserId — the join flow is never made
 *    impersonation-aware.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), update: vi.fn() },
  },
  syncDrive: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/campaign-delete", () => ({
  dissolveCampaign: vi.fn(),
  CampaignDeleteBlockedError: class extends Error {},
}));
vi.mock("@/lib/drive/custom-times", () => ({
  syncDriveCustomTimesForCampaigns: (...a: unknown[]) => mocks.syncDrive(...a),
}));

import { PATCH } from "@/app/api/campaigns/[id]/route";

const USER_ID = "creator-1";
const CAMPAIGN_ID = "replica-1";

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}
function patchReq(body: unknown) {
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

/** A brand-SPONSORED replica: master pay = $25/video, brand-controlled
 *  (brandId set AND brand.orgType a real non-COMMUNITY org). */
const BRAND_REPLICA = {
  id: CAMPAIGN_ID,
  userId: USER_ID,
  brandId: "brand-7",
  brand: { orgType: "BRAND" },
  name: "Acme Open",
  color: "#111111",
  defaultHashtags: "#brand #fixed",
  dailyVideos: 4,
  paymentPerVideo: new Prisma.Decimal(25),
  basePayMinViews: 1000,
  cpmRate: null,
};

/** A standalone replica: creator-owned, pay is editable. */
const OWN_REPLICA = {
  ...BRAND_REPLICA,
  id: CAMPAIGN_ID,
  brandId: null,
  brand: null,
  paymentPerVideo: new Prisma.Decimal(10),
};

/**
 * A COMMUNITY-org replica: brandId SET (community membership) but brand.orgType
 * is COMMUNITY → NOT brand-sponsored → creator-owned, pay/daily/hashtags/name
 * are editable (the joiner controls steps 2-4). The route now loads brand.orgType
 * and gates the strip on isBrandSponsoredReplica, so this is NOT stripped.
 */
const COMMUNITY_REPLICA = {
  ...BRAND_REPLICA,
  brand: { orgType: "COMMUNITY" },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: USER_ID,
    error: null,
  });
  mocks.syncDrive.mockResolvedValue(undefined);
  // update echoes the row back with whatever data it was given merged on.
  mocks.prisma.campaign.update.mockImplementation((args: { data: Record<string, unknown> }) =>
    Promise.resolve({
      ...BRAND_REPLICA,
      ...args.data,
      connectedAccounts: [],
    }),
  );
});

describe("PATCH /api/campaigns/[id] — brand-replica money rail (T3)", () => {
  it("strips an UPWARD pay + brand-field PATCH on a brand replica (silent 200 no-op)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(BRAND_REPLICA);

    const res = await PATCH(
      patchReq({
        paymentPerVideo: 999, // attempted UPWARD raise
        basePayMinViews: 0, // attempted lowering of the gate
        name: "Renamed by joiner",
        color: "#ff0000",
        defaultHashtags: "#mine",
        dailyVideos: 10,
        notes: "my private note", // the ONE field a joiner may set
      }),
      params(),
    );

    expect(res.status).toBe(200);
    const data = mocks.prisma.campaign.update.mock.calls[0][0].data;
    // Every brand-controlled key was stripped BEFORE the write — the joiner
    // cannot raise pay, rename, recolor, or change hashtags/limit.
    expect(data.paymentPerVideo).toBeUndefined();
    expect(data.basePayMinViews).toBeUndefined();
    expect(data.name).toBeUndefined();
    expect(data.color).toBeUndefined();
    expect(data.defaultHashtags).toBeUndefined();
    expect(data.dailyVideos).toBeUndefined();
    // Notes survive — the creator's own field is never brand-owned.
    expect(data.notes).toBe("my private note");
  });

  it("CONTROL — standalone replica: the same pay write DOES persist", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(OWN_REPLICA);
    mocks.prisma.campaign.update.mockImplementation((args: { data: Record<string, unknown> }) =>
      Promise.resolve({ ...OWN_REPLICA, ...args.data, connectedAccounts: [] }),
    );

    const res = await PATCH(
      patchReq({ paymentPerVideo: 20, defaultHashtags: "#seed #more" }),
      params(),
    );

    expect(res.status).toBe(200);
    const data = mocks.prisma.campaign.update.mock.calls[0][0].data;
    expect(data.paymentPerVideo).toBe(20);
    expect(data.defaultHashtags).toBe("#seed #more");
  });

  it("COMMUNITY-org replica (brandId set, orgType COMMUNITY): pay/daily/hashtags/name PATCH DOES persist (not brand-sponsored)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(COMMUNITY_REPLICA);
    mocks.prisma.campaign.update.mockImplementation((args: { data: Record<string, unknown> }) =>
      Promise.resolve({ ...COMMUNITY_REPLICA, ...args.data, connectedAccounts: [] }),
    );

    const res = await PATCH(
      patchReq({
        paymentPerVideo: 20,
        defaultHashtags: "#seed #more",
        dailyVideos: 5, // the reported bug: a community joiner raises their own limit
        name: "My Community Run",
      }),
      params(),
    );

    expect(res.status).toBe(200);
    const data = mocks.prisma.campaign.update.mock.calls[0][0].data;
    // A COMMUNITY-org replica is creator-owned → NOTHING is stripped.
    expect(data.paymentPerVideo).toBe(20);
    expect(data.defaultHashtags).toBe("#seed #more");
    expect(data.dailyVideos).toBe(5);
    expect(data.name).toBe("My Community Run");
  });

  it("FAIL CLOSED: brandId set but the brand relation is ABSENT (undefined, e.g. a load failure) — treated as sponsored, dailyVideos + pay stripped", async () => {
    // Destructure `brand` OUT entirely — the row carries a brandId but the
    // include never resolved a `brand` key at all (undefined, not null).
    // isBrandSponsoredReplica must still read this as sponsored (fail closed)
    // so a load failure can never silently unlock brand-owned fields.
    const { brand: _brand, ...campaignNoBrandRelation } = BRAND_REPLICA;
    mocks.prisma.campaign.findFirst.mockResolvedValue(campaignNoBrandRelation);

    const res = await PATCH(
      patchReq({ dailyVideos: 20, paymentPerVideo: 999 }),
      params(),
    );

    expect(res.status).toBe(200);
    const data = mocks.prisma.campaign.update.mock.calls[0][0].data;
    expect(data.dailyVideos).toBeUndefined();
    expect(data.paymentPerVideo).toBeUndefined();
  });
});

describe("PATCH /api/campaigns/[id] — actor invariant (T9)", () => {
  it("uses requireSession (session user), NOT resolveActingUserId", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(BRAND_REPLICA);

    await PATCH(patchReq({ notes: "hi" }), params());

    expect(mocks.requireSession).toHaveBeenCalledTimes(1);
    // The write path must never resolve an IMPERSONATED acting user — that
    // would be a new authz decision the join flow deliberately avoids.
    expect(mocks.resolveActingUserId).not.toHaveBeenCalled();
  });
});
