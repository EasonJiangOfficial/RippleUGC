/**
 * POST /api/invites/[token]/accept copies the brand campaign's FULL pay
 * config (paymentPerVideo/cpmRate/basePayMinViews/etc — see route.ts's
 * payment-copy comments) onto the creator's own campaign row, whether
 * creating it fresh or re-linking an existing one. This is a genuine
 * plan/pay-rate write the brief's STEP 1 definition covers, and it was
 * MISSED by the original 10-route list because the route uses the
 * `routeHandler(...)` export wrapper — found by extending
 * __tests__/admin-impersonation-money-guard-coverage.test.ts to scan that
 * shape (it was previously blind to it). An admin "viewing as" a creator
 * must not be able to accept a brand invite (and set that creator's pay
 * rate) on their behalf.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  guardAdminImpersonation: vi.fn(),
  canCreateCampaign: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    brandInvite: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    brandMembership: { upsert: vi.fn() },
    user: { findUnique: vi.fn(), updateMany: vi.fn() },
    $executeRaw: vi.fn(async () => 1),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(mocks.prisma)),
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mocks.guardAdminImpersonation(),
}));
vi.mock("@/lib/plan", () => ({
  canCreateCampaign: (...a: unknown[]) => mocks.canCreateCampaign(...a),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  autoAddBrandCreatorsAsInspirationSources: vi.fn(),
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ id: "notif" })),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { POST } from "@/app/api/invites/[token]/accept/route";

const CREATOR_ID = "creator-1";
const BRAND_ID = "brand-1";
const TOKEN = "tok-123";

function req(): NextRequest {
  return new NextRequest(`http://localhost/api/invites/${TOKEN}/accept`, {
    method: "POST",
  });
}
function ctx() {
  return { params: Promise.resolve({ token: TOKEN }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: CREATOR_ID, error: null });
  mocks.guardAdminImpersonation.mockResolvedValue(null);
  mocks.canCreateCampaign.mockResolvedValue({ allowed: true });
  mocks.prisma.brandInvite.findUnique.mockResolvedValue({
    id: "invite-1",
    token: TOKEN,
    status: "PENDING",
    email: "jane@example.com",
    expiresAt: new Date(Date.now() + 60_000),
    brandId: BRAND_ID,
    campaign: {
      id: "camp-master",
      name: "Acme Program",
      description: null,
      color: "#000",
      paymentPerVideo: null,
      basePayMinViews: 0,
      viewBonuses: null,
      viewBonusMode: "REPLACE",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmTiers: null,
      cpmMode: "ADD",
      cpmMinViews: null,
      tierEvaluationMode: "PER_VIDEO",
      defaultHashtags: null,
      dailyVideos: 1,
    },
    brand: { id: BRAND_ID, brandName: "Acme", name: "Acme", orgType: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "CREATOR",
    email: "jane@example.com",
    isCreatorEnabled: true,
  });
  mocks.prisma.campaign.findFirst.mockResolvedValue(null);
  mocks.prisma.campaign.create.mockResolvedValue({ id: "camp-new" });
  mocks.prisma.brandMembership.upsert.mockResolvedValue({});
  mocks.prisma.user.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.brandInvite.updateMany.mockResolvedValue({ count: 1 });
});

describe("POST /api/invites/[token]/accept — admin act-as guard", () => {
  it("refuses (403) while an admin is acting as this creator", async () => {
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    const res = await POST(req(), ctx());

    expect(res.status).toBe(403);
    expect(mocks.prisma.campaign.create).not.toHaveBeenCalled();
  });

  it("proceeds when not impersonating", async () => {
    const res = await POST(req(), ctx());

    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.create).toHaveBeenCalledTimes(1);
  });
});
