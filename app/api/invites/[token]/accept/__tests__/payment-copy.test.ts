/**
 * Payment-field copy fidelity for POST /api/invites/[token]/accept.
 *
 * Mirrors app/api/campaigns/connect/__tests__/payment-copy.test.ts: the
 * creator's replicated campaign is what lib/sync/campaign-pay-snapshot.ts
 * snapshots from, so BOTH the create and the re-link paths must copy the
 * FULL payment field set from the brand master — the original code omitted
 * basePayMinViews and viewBonusMode, so invited joiners snapshotted
 * creator-copy defaults instead of the brand's deal terms (Codex HIGH,
 * PR #280).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const requireSessionMock = vi.fn();
const canCreateCampaignMock = vi.fn();

const campaignFindFirstMock = vi.fn();
const campaignCreateMock = vi.fn();
const campaignUpdateMock = vi.fn();
const brandInviteFindUniqueMock = vi.fn();
const brandInviteUpdateMock = vi.fn();
const brandInviteUpdateManyMock = vi.fn();
const brandMembershipUpsertMock = vi.fn();
const userFindUniqueMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/plan", () => ({
  canCreateCampaign: (...a: unknown[]) => canCreateCampaignMock(...a),
}));

vi.mock("@/lib/brand-inspiration", () => ({
  autoAddBrandCreatorsAsInspirationSources: vi.fn(),
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ id: "notif" })),
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    // A counted create runs under the deal-cap lock in a transaction.
    $executeRaw: async () => 1,
    $transaction: async (fn: (tx: unknown) => unknown) => fn(prisma),
    campaign: {
      findFirst: (a: unknown) => campaignFindFirstMock(a),
      create: (a: unknown) => campaignCreateMock(a),
      update: (a: unknown) => campaignUpdateMock(a),
    },
    brandInvite: {
      findUnique: (a: unknown) => brandInviteFindUniqueMock(a),
      update: (a: unknown) => brandInviteUpdateMock(a),
      updateMany: (a: unknown) => brandInviteUpdateManyMock(a),
    },
    brandMembership: {
      upsert: (a: unknown) => brandMembershipUpsertMock(a),
    },
    user: {
      findUnique: (a: unknown) => userFindUniqueMock(a),
      updateMany: async () => ({ count: 1 }),
    },
  };
  return { prisma };
});

import { POST } from "../route";

const CREATOR_ID = "creator-1";
const BRAND_ID = "brand-1";
const TOKEN = "tok-123";

const VIEW_BONUSES = [{ views: 100_000, bonus: 150 }];
const CPM_TIERS = [{ views: 500_000, ratePerUnit: 1.5 }];

function acceptReq(): NextRequest {
  return new NextRequest(`http://localhost/api/invites/${TOKEN}/accept`, {
    method: "POST",
  });
}

/** Pending invite whose campaign has EVERY payment component configured. */
function pendingInvite() {
  return {
    id: "invite-1",
    token: TOKEN,
    status: "PENDING",
    email: "jane@example.com",
    expiresAt: new Date(Date.now() + 60_000),
    brandId: BRAND_ID,
    campaign: {
      id: "brand-camp-1",
      name: "Acme UGC Program",
      description: "",
      color: "#fff",
      paymentPerVideo: new Prisma.Decimal(50),
      basePayMinViews: 10_000,
      viewBonuses: VIEW_BONUSES,
      viewBonusMode: "ADD",
      cpmRate: new Prisma.Decimal("2.5"),
      cpmViewUnit: 1000,
      cpmCapViews: 500_000,
      cpmTiers: CPM_TIERS,
      defaultHashtags: null,
      dailyVideos: 1,
    },
    brand: { id: BRAND_ID, brandName: "Acme", name: "Acme Inc" },
  };
}

/** Every payment field the creator copy must receive from the brand master. */
const FULL_PAYMENT_COPY = {
  paymentPerVideo: new Prisma.Decimal(50),
  basePayMinViews: 10_000,
  viewBonuses: VIEW_BONUSES,
  viewBonusMode: "ADD",
  cpmRate: new Prisma.Decimal("2.5"),
  cpmViewUnit: 1000,
  cpmCapViews: 500_000,
  cpmTiers: CPM_TIERS,
};

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({
    userId: CREATOR_ID,
    session: {
      user: { id: CREATOR_ID, role: "CREATOR", email: "jane@example.com" },
    },
    error: null,
  });
  brandInviteFindUniqueMock.mockResolvedValue(pendingInvite());
  brandInviteUpdateManyMock.mockResolvedValue({ count: 1 });
  brandMembershipUpsertMock.mockResolvedValue({});
  userFindUniqueMock.mockResolvedValue({ role: "CREATOR", name: "Jane", email: "jane@example.com" });
  canCreateCampaignMock.mockResolvedValue({ allowed: true });
});

describe("POST /api/invites/[token]/accept — full payment field copy", () => {
  it("create path copies ALL payment fields (incl. basePayMinViews + viewBonusMode)", async () => {
    campaignFindFirstMock.mockResolvedValue(null);
    campaignCreateMock.mockResolvedValue({ id: "new-camp-1" });

    const res = await POST(acceptReq(), {
      params: Promise.resolve({ token: TOKEN }),
    });

    expect(res.status).toBe(200);
    expect(campaignCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining(FULL_PAYMENT_COPY),
      }),
    );
  });

  it("re-link path copies ALL payment fields (incl. basePayMinViews + viewBonusMode)", async () => {
    campaignFindFirstMock.mockResolvedValue({ id: "existing-1" });
    campaignUpdateMock.mockResolvedValue({ id: "existing-1" });

    const res = await POST(acceptReq(), {
      params: Promise.resolve({ token: TOKEN }),
    });

    expect(res.status).toBe(200);
    expect(campaignUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining(FULL_PAYMENT_COPY),
      }),
    );
  });
});
