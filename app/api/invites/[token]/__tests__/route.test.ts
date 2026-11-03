/**
 * Integration tests for /api/invites/[token] (public GET) and
 * /api/invites/[token]/accept (POST).
 * Mocks Prisma, session, brand-inspiration, and notification service.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock session ───────────────────────────────────────────────────────────
const mockRequireSession = vi.hoisted(() => vi.fn());

vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  brandInvite: {
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  campaign: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  brandMembership: {
    upsert: vi.fn(),
  },
  user: {
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
  $executeRaw: vi.fn(async (_sql: unknown) => 1),
  $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(mockPrisma)),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

// Prisma client exports Prisma.JsonNull — stub it
vi.mock("@prisma/client", () => ({
  Prisma: {
    JsonNull: Symbol("JsonNull"),
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ text: strings.join("?"), values }),
  },
}));

// ── Mock side-effect services ──────────────────────────────────────────────
const mockAutoAdd = vi.hoisted(() => vi.fn());
const mockCreateNotification = vi.hoisted(() => vi.fn());
// The accept route plan-cap-gates new-campaign creation. Default to allow;
// individual tests override to exercise the over-cap rejection.
type LimitCheck = { allowed: boolean; reason?: string };
const mockCanCreateCampaign = vi.hoisted(() =>
  vi.fn(async (_userId: string): Promise<LimitCheck> => ({ allowed: true })),
);

vi.mock("@/lib/plan", () => ({
  canCreateCampaign: (userId: string) => mockCanCreateCampaign(userId),
}));

vi.mock("@/lib/brand-inspiration", () => ({
  autoAddBrandCreatorsAsInspirationSources: (...args: unknown[]) =>
    mockAutoAdd(...args),
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
}));

import { GET } from "@/app/api/invites/[token]/route";
import { POST } from "@/app/api/invites/[token]/accept/route";

function ctx(token: string) {
  return { params: Promise.resolve({ token }) };
}

function req() {
  return new NextRequest("http://localhost/api/invites/tok", {
    method: "GET",
  });
}

const baseBrand = {
  id: "brand-1",
  brandName: "Acme",
  brandLogo: null,
  brandColors: null,
  name: "Acme Inc",
};

const baseCampaign = {
  id: "camp-1",
  userId: "brand-1",
  brandId: "brand-1",
  name: "UGC Program",
  description: "Make cool videos",
  color: "#7c3aed",
  paymentPerVideo: 50,
  viewBonuses: null,
  inviteCode: "ACME-42",
};

// ───────────────────────────────────────────────────────────────────────────
// GET /api/invites/[token]
// ───────────────────────────────────────────────────────────────────────────
describe("GET /api/invites/[token]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns invite with brand + campaign for a valid pending token", async () => {
    mockPrisma.brandInvite.findUnique.mockResolvedValue({
      id: "inv-1",
      email: "creator@test.com",
      status: "PENDING",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      brand: baseBrand,
      campaign: baseCampaign,
    });

    const res = await GET(req(), ctx("tok_valid_12345678"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.invite).toMatchObject({
      id: "inv-1",
      status: "PENDING",
      expired: false,
      brand: { id: "brand-1", brandName: "Acme" },
      campaign: { id: "camp-1", name: "UGC Program" },
    });
  });

  it("flags invite as expired when expiresAt is in the past", async () => {
    mockPrisma.brandInvite.findUnique.mockResolvedValue({
      id: "inv-1",
      email: "creator@test.com",
      status: "PENDING",
      expiresAt: new Date(Date.now() - 60 * 1000),
      brand: baseBrand,
      campaign: baseCampaign,
    });

    const res = await GET(req(), ctx("tok_expired_1234"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invite.expired).toBe(true);
  });

  it("returns 404 for unknown token", async () => {
    mockPrisma.brandInvite.findUnique.mockResolvedValue(null);

    const res = await GET(req(), ctx("tok_unknown_abc"));
    expect(res.status).toBe(404);
  });

  it("works without authentication (public endpoint)", async () => {
    // requireSession is NOT called by this route — verify no session lookup occurs.
    mockPrisma.brandInvite.findUnique.mockResolvedValue({
      id: "inv-1",
      email: "creator@test.com",
      status: "PENDING",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      brand: baseBrand,
      campaign: baseCampaign,
    });

    const res = await GET(req(), ctx("tok_public_abcd"));
    expect(res.status).toBe(200);
    expect(mockRequireSession).not.toHaveBeenCalled();
  });
});

// ───────────────────────────────────────────────────────────────────────────
// POST /api/invites/[token]/accept
// ───────────────────────────────────────────────────────────────────────────
describe("POST /api/invites/[token]/accept", () => {
  const creatorSession = {
    userId: "creator-1",
    session: {
      user: { id: "creator-1", role: "CREATOR", email: "creator@test.com" },
    },
    error: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSession.mockResolvedValue(creatorSession);

    mockPrisma.brandInvite.findUnique.mockResolvedValue({
      id: "inv-1",
      email: "creator@test.com",
      status: "PENDING",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      brandId: "brand-1",
      campaign: baseCampaign,
      brand: { id: "brand-1", brandName: "Acme", name: "Acme Inc" },
    });

    mockPrisma.campaign.findUnique.mockResolvedValue(null); // no existing creator-side copy
    // The same-name lookup is now findFirst scoped to ACTIVE rows (archivedAt: null).
    mockPrisma.campaign.findFirst.mockResolvedValue(null);
    mockPrisma.campaign.create.mockResolvedValue({
      id: "creator-camp-1",
      name: baseCampaign.name,
    });
    mockPrisma.brandMembership.upsert.mockResolvedValue({ id: "mem-1" });
    mockPrisma.brandInvite.update.mockResolvedValue({ id: "inv-1" });
    mockPrisma.brandInvite.updateMany.mockResolvedValue({ count: 1 });
    // The accept route re-reads role + email from the DB (not the JWT session)
    // for its creator/email gate, then again for the brand notification — one
    // flat mock serves both.
    mockPrisma.user.findUnique.mockResolvedValue({
      role: "CREATOR",
      name: "Casey Creator",
      email: "creator@test.com",
    });
    mockCreateNotification.mockResolvedValue(undefined);
    mockAutoAdd.mockResolvedValue(undefined);
    mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
    // clearAllMocks wipes the hoisted default impl — restore allow-by-default.
    mockCanCreateCampaign.mockResolvedValue({ allowed: true });
  });

  function postReq() {
    return new NextRequest(
      "http://localhost/api/invites/tok_valid_abcd/accept",
      { method: "POST" },
    );
  }

  it("creates BrandMembership and marks invite ACCEPTED for matching creator", async () => {
    const res = await POST(postReq(), ctx("tok_valid_abcd"));
    expect(res.status).toBe(200);

    expect(mockPrisma.brandMembership.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          brandId_creatorId: { brandId: "brand-1", creatorId: "creator-1" },
        },
      }),
    );
    expect(mockPrisma.brandInvite.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "inv-1", status: "PENDING" },
        data: expect.objectContaining({
          status: "ACCEPTED",
          acceptedBy: "creator-1",
        }),
      }),
    );
  });

  it("completes the creator's Ripple onboarding on accept (idempotent flip)", async () => {
    await POST(postReq(), ctx("tok_valid_abcd"));
    // The org invite IS onboarding — skip the wizard so the org roadmap can
    // co-render on the dashboard. Guarded to only flip a false flag.
    expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: "creator-1", onboardingCompleted: false },
      data: { onboardingCompleted: true },
    });
  });

  it("creates a creator-side Campaign copy (mirrors /api/campaigns/connect)", async () => {
    await POST(postReq(), ctx("tok_valid_abcd"));

    expect(mockPrisma.campaign.create).toHaveBeenCalledTimes(1);
    const data = mockPrisma.campaign.create.mock.calls[0]![0].data;
    expect(data).toMatchObject({
      userId: "creator-1",
      name: baseCampaign.name,
      description: baseCampaign.description,
      brandId: "brand-1",
      paymentPerVideo: 50,
    });
  });

  it("creates a BRAND_INVITE_ACCEPTED notification for the brand owner", async () => {
    await POST(postReq(), ctx("tok_valid_abcd"));

    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "brand-1",
        type: "BRAND_INVITE_ACCEPTED",
      }),
    );
  });

  it("rejects with 403 (no campaign created, invite NOT claimed) when over the plan cap", async () => {
    // Regression: a soft-archived same-name campaign makes the active-only
    // findFirst return null, so the route would create a NEW active campaign.
    // That create must honor the same plan cap POST /api/campaigns enforces.
    mockPrisma.campaign.findFirst.mockResolvedValue(null);
    mockCanCreateCampaign.mockResolvedValue({
      allowed: false,
      reason: "Campaign limit reached (1 max). Delete a campaign to create a new one.",
    });

    const res = await POST(postReq(), ctx("tok_valid_abcd"));
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.upgradeRequired).toBe(true);
    expect(json.error).toMatch(/limit reached/i);
    // No active campaign created and the invite is left PENDING (not claimed).
    expect(mockPrisma.campaign.create).not.toHaveBeenCalled();
    expect(mockPrisma.brandInvite.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.brandMembership.upsert).not.toHaveBeenCalled();
    expect(mockCanCreateCampaign).toHaveBeenCalledWith("creator-1");
  });

  it("a counted (brand-org) create takes the student's deal-cap lock, then checks the cap, then creates, in one transaction", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue(null);
    mockPrisma.campaign.create.mockResolvedValue({ id: "new-camp" });
    const order: string[] = [];
    mockPrisma.$executeRaw.mockImplementationOnce(async (sql: unknown) => {
      order.push(`lock:${(sql as { values: unknown[] }).values.join(",")}`);
      return 1;
    });
    mockCanCreateCampaign.mockImplementationOnce(async () => {
      order.push("cap");
      return { allowed: true };
    });
    mockPrisma.campaign.create.mockImplementationOnce(async () => {
      order.push("create");
      return { id: "new-camp" };
    });

    const res = await POST(postReq(), ctx("tok_valid_abcd"));

    expect(res.status).toBe(200);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["lock:deal-create:creator-1", "cap", "create"]);
  });

  it("does NOT cap-check when re-linking an existing ACTIVE same-name campaign", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue({ id: "existing-camp" });
    mockPrisma.campaign.update.mockResolvedValue({ id: "existing-camp" });

    const res = await POST(postReq(), ctx("tok_valid_abcd"));
    expect(res.status).toBe(200);
    expect(mockCanCreateCampaign).not.toHaveBeenCalled();
    expect(mockPrisma.campaign.create).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      session: null,
      error: new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
      }),
    });

    const res = await POST(postReq(), ctx("tok_valid_abcd"));
    expect(res.status).toBe(401);
    expect(mockPrisma.brandMembership.upsert).not.toHaveBeenCalled();
  });

  it("returns 403 when logged-in user's email does not match invite email", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "creator-2",
      session: {
        user: {
          id: "creator-2",
          role: "CREATOR",
          email: "someone-else@test.com",
        },
      },
      error: null,
    });
    // The gate reads the DB user, so the mismatch must be on the DB row.
    mockPrisma.user.findUnique.mockResolvedValue({
      role: "CREATOR",
      email: "someone-else@test.com",
    });

    const res = await POST(postReq(), ctx("tok_valid_abcd"));
    expect(res.status).toBe(403);
    expect(mockPrisma.brandMembership.upsert).not.toHaveBeenCalled();
  });

  it("returns 403 when a BRAND account tries to accept", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "brand-9",
      session: {
        user: { id: "brand-9", role: "BRAND", email: "creator@test.com" },
      },
      error: null,
    });
    // The gate reads role from the DB, so the BRAND role must be on the DB row.
    mockPrisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      email: "creator@test.com",
    });

    const res = await POST(postReq(), ctx("tok_valid_abcd"));
    expect(res.status).toBe(403);
    expect(mockPrisma.brandMembership.upsert).not.toHaveBeenCalled();
  });

  it("returns 410 when token is expired", async () => {
    mockPrisma.brandInvite.findUnique.mockResolvedValue({
      id: "inv-1",
      email: "creator@test.com",
      status: "PENDING",
      expiresAt: new Date(Date.now() - 60 * 1000),
      brandId: "brand-1",
      campaign: baseCampaign,
      brand: { id: "brand-1", brandName: "Acme", name: "Acme Inc" },
    });

    const res = await POST(postReq(), ctx("tok_expired_abcd"));
    expect(res.status).toBe(410);
    // Bookkeeping: marks it EXPIRED
    expect(mockPrisma.brandInvite.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "EXPIRED" }),
      }),
    );
    expect(mockPrisma.brandMembership.upsert).not.toHaveBeenCalled();
  });

  it("returns 410 when token is cancelled", async () => {
    mockPrisma.brandInvite.findUnique.mockResolvedValue({
      id: "inv-1",
      email: "creator@test.com",
      status: "CANCELLED",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      brandId: "brand-1",
      campaign: baseCampaign,
      brand: { id: "brand-1", brandName: "Acme", name: "Acme Inc" },
    });

    const res = await POST(postReq(), ctx("tok_cancelled"));
    expect(res.status).toBe(410);
    expect(mockPrisma.brandMembership.upsert).not.toHaveBeenCalled();
  });

  it("returns 410 when token is already accepted", async () => {
    mockPrisma.brandInvite.findUnique.mockResolvedValue({
      id: "inv-1",
      email: "creator@test.com",
      status: "ACCEPTED",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      brandId: "brand-1",
      campaign: baseCampaign,
      brand: { id: "brand-1", brandName: "Acme", name: "Acme Inc" },
    });

    const res = await POST(postReq(), ctx("tok_accepted"));
    expect(res.status).toBe(410);
    expect(mockPrisma.brandMembership.upsert).not.toHaveBeenCalled();
  });
});
