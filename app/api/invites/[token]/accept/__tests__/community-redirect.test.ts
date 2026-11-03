/**
 * POST /api/invites/[token]/accept — `redirectTo` destination.
 *
 * A community-link creator must land on the community's own member view
 * (/community-view/{communityId}) after accepting, not the generic campaign
 * detail — that's the surface the magic-link invite actually pointed them at
 * (see app/community-view/[communityId]/page.tsx). A regular UGC-program
 * brand invite is unaffected: it keeps the existing /campaigns/{id}
 * destination.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const canCreateCampaignMock = vi.fn();

const campaignFindFirstMock = vi.fn();
const campaignCreateMock = vi.fn();
const brandInviteFindUniqueMock = vi.fn();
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
    },
    brandInvite: {
      findUnique: (a: unknown) => brandInviteFindUniqueMock(a),
      update: vi.fn(),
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
const TOKEN = "tok-123";

function acceptReq(): NextRequest {
  return new NextRequest(`http://localhost/api/invites/${TOKEN}/accept`, {
    method: "POST",
  });
}

function pendingInvite(brandFields: Record<string, unknown>, brandId: string) {
  return {
    id: "invite-1",
    token: TOKEN,
    status: "PENDING",
    email: "jane@example.com",
    expiresAt: new Date(Date.now() + 60_000),
    brandId,
    campaign: {
      id: "brand-camp-1",
      name: "Program",
      description: "",
      color: "#fff",
      paymentPerVideo: 50,
      viewBonuses: null,
      defaultHashtags: null,
      dailyVideos: 1,
    },
    brand: { id: brandId, ...brandFields },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({
    userId: CREATOR_ID,
    session: { user: { id: CREATOR_ID, role: "CREATOR", email: "jane@example.com" } },
    error: null,
  });
  brandInviteUpdateManyMock.mockResolvedValue({ count: 1 });
  brandMembershipUpsertMock.mockResolvedValue({});
  userFindUniqueMock.mockResolvedValue({ role: "CREATOR", name: "Jane", email: "jane@example.com" });
  canCreateCampaignMock.mockResolvedValue({ allowed: true });
  campaignFindFirstMock.mockResolvedValue(null);
  campaignCreateMock.mockResolvedValue({ id: "new-camp-1" });
});

describe("POST /api/invites/[token]/accept — redirectTo", () => {
  it("routes a COMMUNITY-org accept straight to its member view", async () => {
    brandInviteFindUniqueMock.mockResolvedValue(
      pendingInvite({ brandName: "Creator Collective", name: "CC Inc", orgType: "COMMUNITY" }, "community-1"),
    );

    const res = await POST(acceptReq(), { params: Promise.resolve({ token: TOKEN }) });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.redirectTo).toBe("/community-view/community-1");
  });

  it("routes a regular UGC-program brand accept to the campaign detail (unchanged)", async () => {
    brandInviteFindUniqueMock.mockResolvedValue(
      pendingInvite({ brandName: "Acme", name: "Acme Inc", orgType: null }, "brand-1"),
    );

    const res = await POST(acceptReq(), { params: Promise.resolve({ token: TOKEN }) });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.redirectTo).toBe("/campaigns/new-camp-1");
  });
});
