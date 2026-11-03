/**
 * Plan-cap gating for POST /api/invites/[token]/accept.
 *
 * Regression for the name-reuse `findFirst({ archivedAt: null })` bug: when a
 * creator already has a SOFT-ARCHIVED campaign with the brand campaign's name,
 * the active-only same-name lookup treats it as absent and CREATES a fresh
 * ACTIVE campaign. That create path must enforce the SAME active-campaign cap
 * POST /api/campaigns enforces (canCreateCampaign) — otherwise accepting an
 * invite silently pushes the creator's active campaign count over their plan
 * cap.
 *
 * These mock the session, plan-cap check, and Prisma so we test the route's
 * gating wiring without a DB.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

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

function acceptReq(): NextRequest {
  return new NextRequest(`http://localhost/api/invites/${TOKEN}/accept`, {
    method: "POST",
  });
}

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
      paymentPerVideo: 50,
      viewBonuses: null,
      defaultHashtags: null,
      dailyVideos: 1,
    },
    brand: { id: BRAND_ID, brandName: "Acme", name: "Acme Inc" },
  };
}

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

describe("POST /api/invites/[token]/accept — plan-cap gating on new campaign", () => {
  it("rejects with 403 when the creator is over their active-campaign cap", async () => {
    // No ACTIVE same-name campaign → route would create a new one. A
    // soft-archived same-name campaign is invisible here. The creator is at cap.
    campaignFindFirstMock.mockResolvedValue(null);
    canCreateCampaignMock.mockResolvedValue({
      allowed: false,
      reason: "Campaign limit reached (1 max). Delete a campaign to create a new one.",
    });

    const res = await POST(acceptReq(), {
      params: Promise.resolve({ token: TOKEN }),
    });
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.upgradeRequired).toBe(true);
    expect(json.error).toMatch(/limit reached/i);
    // No campaign created, and the invite was NOT claimed.
    expect(campaignCreateMock).not.toHaveBeenCalled();
    expect(brandInviteUpdateManyMock).not.toHaveBeenCalled();
    // Read inside the deal-cap lock transaction (the tx is the second argument).
    expect(canCreateCampaignMock).toHaveBeenCalledWith(CREATOR_ID, expect.anything());
  });

  it("creates the campaign when under the cap (gate passes)", async () => {
    campaignFindFirstMock.mockResolvedValue(null);
    canCreateCampaignMock.mockResolvedValue({ allowed: true });
    campaignCreateMock.mockResolvedValue({ id: "new-camp-1" });

    const res = await POST(acceptReq(), {
      params: Promise.resolve({ token: TOKEN }),
    });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(campaignCreateMock).toHaveBeenCalledTimes(1);
  });

  it("does NOT cap-check when an ACTIVE same-name campaign already exists (re-link, no new active row)", async () => {
    // Re-linking an existing active campaign adds NO new active campaign, so it
    // must not be blocked by the cap (it doesn't change the active count).
    campaignFindFirstMock.mockResolvedValue({ id: "existing-1" });
    campaignUpdateMock.mockResolvedValue({ id: "existing-1" });

    const res = await POST(acceptReq(), {
      params: Promise.resolve({ token: TOKEN }),
    });

    expect(res.status).toBe(200);
    expect(canCreateCampaignMock).not.toHaveBeenCalled();
    expect(campaignCreateMock).not.toHaveBeenCalled();
    expect(campaignUpdateMock).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/invites/[token]/accept — a COMMUNITY invite is not a UGC deal", () => {
  // Owner, 2026-10-23: joining a community must never hit the UGC deal cap. The
  // row this creates is brand-linked to a COMMUNITY org, which
  // ownActiveCampaignWhere already leaves out of the count.
  it("accepts for a creator AT their UGC deal cap, without running the cap", async () => {
    brandInviteFindUniqueMock.mockResolvedValue({
      ...pendingInvite(),
      brand: { id: BRAND_ID, brandName: "UGM", name: "UGM", orgType: "COMMUNITY" },
    });
    campaignFindFirstMock.mockResolvedValue(null);
    canCreateCampaignMock.mockResolvedValue({ allowed: false, reason: "Free includes 1 UGC Deal" });
    campaignCreateMock.mockResolvedValue({ id: "new-camp-1" });

    const res = await POST(acceptReq(), {
      params: Promise.resolve({ token: TOKEN }),
    });

    expect(res.status).toBe(200);
    expect(canCreateCampaignMock).not.toHaveBeenCalled();
    expect(campaignCreateMock).toHaveBeenCalledTimes(1);
  });
});
