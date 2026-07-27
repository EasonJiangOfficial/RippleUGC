/**
 * PATCH /api/campaigns/[id] — budgetCap CRUD validation + ownership gate.
 *
 * budgetCap is an ORG-only PLANNING number: an optional $ cap on the
 * campaign's current pay-cycle spend. Positive when set, clearable to null,
 * never a hard stop (no posting/payout gate reads it). Validation shape
 * mirrors paymentPerVideo (nullable().optional(), MAX_PAY_RATE cap) —
 * those rules apply to ANY row regardless of ownership, since zod validation
 * runs before the ownership strip.
 *
 * Owner 2026-07-23 widening (#981 originally scoped the write-side strip to
 * BRAND-sponsored campaigns only): "budget cap is a brand campaign type
 * thing it shouldn't appear on open campaigns or campaigns you create
 * yourself... budget cap is for brands." A creator-session PATCH now strips
 * budgetCap from EVERY creator-owned row — self-serve, COMMUNITY-org
 * replica, AND brand-sponsored replica alike. It is settable ONLY on the
 * org's own MASTER row (`isMaster: true`), proving org-side management is
 * unaffected by the widening.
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

// A creator-owned, non-master row (self-serve — brandId null, isMaster
// false/absent). Under the widened rule this NEVER persists budgetCap.
const CREATOR_OWN_CAMPAIGN = {
  id: CAMPAIGN_ID,
  userId: USER_ID,
  brandId: null,
  isMaster: false,
  name: "My campaign",
  paymentPerVideo: new Prisma.Decimal(25),
  cpmRate: null,
  budgetCap: null,
};

// The org's OWN master row — userId === brandId, isMaster true (see
// app/api/admin/campaigns/route.ts). The only row this route can ever
// return whose budgetCap genuinely belongs to the acting session.
const ORG_MASTER_CAMPAIGN = {
  id: CAMPAIGN_ID,
  userId: "brand-1",
  brandId: "brand-1",
  brand: { orgType: "BRAND" },
  isMaster: true,
  name: "Acme Master Campaign",
  paymentPerVideo: new Prisma.Decimal(25),
  cpmRate: null,
  budgetCap: null,
};

function mockUpdateEcho(base: Record<string, unknown>) {
  mocks.prisma.campaign.update.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
    Promise.resolve({
      ...base,
      ...data,
      budgetCap:
        data.budgetCap === undefined
          ? base.budgetCap
          : data.budgetCap === null
            ? null
            : new Prisma.Decimal(data.budgetCap as number),
      connectedAccounts: [],
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.prisma.campaign.findFirst.mockResolvedValue(CREATOR_OWN_CAMPAIGN);
  mockUpdateEcho(CREATOR_OWN_CAMPAIGN);
});

describe("PATCH /api/campaigns/[id] — budgetCap validation", () => {
  it("rejects zero (must be POSITIVE, not merely non-negative) — validation runs before the ownership strip, on any row", async () => {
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

  it("is OPTIONAL — omitting it from the payload is a no-op (other fields still save)", async () => {
    const res = await PATCH(patchReq({ name: "Renamed" }), params());
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.budgetCap).toBeUndefined();
  });

  it("WIDENED RULE: a self-serve creator's OWN campaign (no brandId, not master) now STRIPS budgetCap from the write — owner: budget cap is for brands, not campaigns you create yourself", async () => {
    const res = await PATCH(patchReq({ budgetCap: 10_500 }), params());
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.budgetCap).toBeUndefined();
    const body = await res.json();
    expect(body).not.toHaveProperty("budgetCap");
  });

  it("WIDENED RULE: a self-serve creator's OWN campaign CANNOT clear a pre-existing cap value either — the whole field is stripped, not merely rejected", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...CREATOR_OWN_CAMPAIGN,
      budgetCap: new Prisma.Decimal(10_500),
    });
    mockUpdateEcho({ ...CREATOR_OWN_CAMPAIGN, budgetCap: new Prisma.Decimal(10_500) });
    const res = await PATCH(patchReq({ budgetCap: null }), params());
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.budgetCap).toBeUndefined();
  });

  it("BRAND campaign (replica, not master): budgetCap is STRIPPED from a creator's PATCH (mirrors dailyVideos/defaultHashtags)", async () => {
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
  // for a creator-owned row must also OMIT budgetCap, otherwise a creator's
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

  it("WIDENED RULE: COMMUNITY-org replica — the PATCH response now OMITS budgetCap too (creator-owned, but budget cap is brand/org-only per the 2026-07-23 widening)", async () => {
    const COMMUNITY_ROW_WITH_CAP = {
      ...CREATOR_OWN_CAMPAIGN,
      brandId: "brand-1",
      brand: { orgType: "COMMUNITY" },
      budgetCap: new Prisma.Decimal(500),
    };
    mocks.prisma.campaign.findFirst.mockResolvedValue(COMMUNITY_ROW_WITH_CAP);
    mockUpdateEcho(COMMUNITY_ROW_WITH_CAP);

    const res = await PATCH(patchReq({ budgetCap: 750 }), params());
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.budgetCap).toBeUndefined();
    const body = await res.json();
    expect(body).not.toHaveProperty("budgetCap");
  });

  it("ORG-SIDE UNAFFECTED: the org's OWN MASTER campaign accepts a positive budgetCap and persists + returns it", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(ORG_MASTER_CAMPAIGN);
    mockUpdateEcho(ORG_MASTER_CAMPAIGN);
    mocks.requireSession.mockResolvedValue({ userId: "brand-1", error: null });

    const res = await PATCH(patchReq({ budgetCap: 10_500 }), params());
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.budgetCap).toBe(10_500);
    const body = await res.json();
    expect(body.budgetCap).toBe(10_500);
  });

  it("ORG-SIDE UNAFFECTED: the org's OWN MASTER campaign can CLEAR its cap to null", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...ORG_MASTER_CAMPAIGN,
      budgetCap: new Prisma.Decimal(10_500),
    });
    mockUpdateEcho({ ...ORG_MASTER_CAMPAIGN, budgetCap: new Prisma.Decimal(10_500) });
    mocks.requireSession.mockResolvedValue({ userId: "brand-1", error: null });

    const res = await PATCH(patchReq({ budgetCap: null }), params());
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.budgetCap).toBeNull();
    const body = await res.json();
    expect(body.budgetCap).toBeNull();
  });
});
