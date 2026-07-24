/**
 * PATCH /api/campaigns/[id] — budgetCap CRUD validation.
 *
 * budgetCap is a brand-only PLANNING number: an optional $ cap on the
 * campaign's current pay-cycle spend. Positive when set, clearable to null,
 * never a hard stop (no posting/payout gate reads it). Mirrors the
 * paymentPerVideo validation shape (nullable().optional(), MAX_PAY_RATE cap)
 * and the dailyVideos brand-strip precedent in patch-validation.test.ts.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/campaign-delete", () => ({
  dissolveCampaign: vi.fn(),
  CampaignDeleteBlockedError: class extends Error {},
}));

import { PATCH } from "@/app/api/campaigns/[id]/route";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";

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

const CREATOR_OWN_CAMPAIGN = {
  id: CAMPAIGN_ID,
  userId: USER_ID,
  brandId: null,
  name: "My campaign",
  paymentPerVideo: new Prisma.Decimal(25),
  cpmRate: null,
  budgetCap: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.prisma.campaign.findFirst.mockResolvedValue(CREATOR_OWN_CAMPAIGN);
  mocks.prisma.campaign.update.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
    Promise.resolve({
      ...CREATOR_OWN_CAMPAIGN,
      ...data,
      budgetCap:
        data.budgetCap === undefined
          ? CREATOR_OWN_CAMPAIGN.budgetCap
          : data.budgetCap === null
            ? null
            : new Prisma.Decimal(data.budgetCap as number),
      connectedAccounts: [],
    }),
  );
});

describe("PATCH /api/campaigns/[id] — budgetCap validation", () => {
  it("accepts a positive budgetCap and persists it", async () => {
    const res = await PATCH(patchReq({ budgetCap: 10_500 }), params());
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.budgetCap).toBe(10_500);
    const body = await res.json();
    expect(body.budgetCap).toBe(10_500);
  });

  it("is OPTIONAL — omitting it from the payload is a no-op (other fields still save)", async () => {
    const res = await PATCH(patchReq({ name: "Renamed" }), params());
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.budgetCap).toBeUndefined();
  });

  it("CLEARS the cap when explicitly set to null", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...CREATOR_OWN_CAMPAIGN,
      budgetCap: new Prisma.Decimal(10_500),
    });
    const res = await PATCH(patchReq({ budgetCap: null }), params());
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.budgetCap).toBeNull();
    const body = await res.json();
    expect(body.budgetCap).toBeNull();
  });

  it("rejects zero (must be POSITIVE, not merely non-negative)", async () => {
    const res = await PATCH(patchReq({ budgetCap: 0 }), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("rejects a negative budgetCap", async () => {
    const res = await PATCH(patchReq({ budgetCap: -500 }), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("rejects a non-finite budgetCap (Infinity / 1e999)", async () => {
    const res = await PATCH(
      new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`, {
        method: "PATCH",
        body: '{"budgetCap":1e999}',
        headers: { "Content-Type": "application/json" },
      }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("rejects an absurd budgetCap over MAX_PAY_RATE", async () => {
    const res = await PATCH(patchReq({ budgetCap: 1e300 }), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("BRAND campaign: budgetCap is STRIPPED from a creator's PATCH (brand-only, mirrors dailyVideos/defaultHashtags)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...CREATOR_OWN_CAMPAIGN,
      brandId: "brand-1",
      brand: { orgType: "BRAND" },
    });
    const res = await PATCH(patchReq({ budgetCap: 10_500 }), params());
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.budgetCap).toBeUndefined();
  });

  // Owner: "Why do I see the budget cap on the creator side?... The creator
  // shouldn't have access or should not be able to view that." Stripping the
  // WRITE (above) is necessary but not sufficient — the PATCH response body
  // for a brand campaign must also OMIT budgetCap, otherwise a creator's
  // Network tab still shows the org's planning number on every save (e.g.
  // saving `notes`, the one field a joiner may set) even though the write
  // itself was a no-op. Mirrors the GET omission in
  // get-budget-cap-visibility.test.ts.
  it("BRAND campaign: the PATCH response OMITS budgetCap entirely, even when the underlying row carries a value and the request touched an unrelated field", async () => {
    const BRAND_ROW_WITH_CAP = {
      ...CREATOR_OWN_CAMPAIGN,
      brandId: "brand-1",
      brand: { orgType: "BRAND" },
      budgetCap: new Prisma.Decimal(10_500),
      notes: null,
    };
    mocks.prisma.campaign.findFirst.mockResolvedValue(BRAND_ROW_WITH_CAP);
    mocks.prisma.campaign.update.mockResolvedValue({
      ...BRAND_ROW_WITH_CAP,
      notes: "hi",
      connectedAccounts: [],
    });

    const res = await PATCH(patchReq({ notes: "hi" }), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).not.toHaveProperty("budgetCap");
    expect(body.notes).toBe("hi");
  });

  it("COMMUNITY-org replica: the PATCH response KEEPS budgetCap present (creator-owned, not org data)", async () => {
    const COMMUNITY_ROW_WITH_CAP = {
      ...CREATOR_OWN_CAMPAIGN,
      brandId: "brand-1",
      brand: { orgType: "COMMUNITY" },
      budgetCap: new Prisma.Decimal(500),
    };
    mocks.prisma.campaign.findFirst.mockResolvedValue(COMMUNITY_ROW_WITH_CAP);
    mocks.prisma.campaign.update.mockResolvedValue({
      ...COMMUNITY_ROW_WITH_CAP,
      budgetCap: new Prisma.Decimal(750),
      connectedAccounts: [],
    });

    const res = await PATCH(patchReq({ budgetCap: 750 }), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.budgetCap).toBe(750);
  });
});
