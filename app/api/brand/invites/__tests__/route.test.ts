/**
 * Integration tests for /api/brand/invites (POST + GET) and
 * /api/brand/invites/[id] (DELETE).
 * Mocks Prisma, brand-auth, email, and notification service.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock brand-auth ────────────────────────────────────────────────────────
const mockRequireBrandSession = vi.hoisted(() => vi.fn());

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: (...args: unknown[]) => mockRequireBrandSession(...args),
  requireBrandOwner: (...args: unknown[]) => mockRequireBrandSession(...args),
}));

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => {
  const prismaObj = {
    campaign: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
    brandMembership: {
      findUnique: vi.fn(),
    },
    brandInvite: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    // Invite creation is wrapped in $transaction with Serializable isolation
    // so "check-then-create" is atomic. The mock simply invokes the callback
    // with the same prisma-shaped object so the inner logic exercises the
    // same findFirst/create mocks as before.
    $transaction: vi.fn(async (cb: (tx: unknown) => unknown) => cb(prismaObj)),
  };
  return prismaObj;
});

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

// ── Mock email + notification services ─────────────────────────────────────
const mockSendBrandInviteEmail = vi.hoisted(() => vi.fn());
const mockCreateNotification = vi.hoisted(() => vi.fn());

vi.mock("@/lib/brand-invite-email", () => ({
  sendBrandInviteEmail: (...args: unknown[]) =>
    mockSendBrandInviteEmail(...args),
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
}));

import { POST, GET } from "@/app/api/brand/invites/route";
import { DELETE } from "@/app/api/brand/invites/[id]/route";

const brandSession = {
  userId: "brand-1",
  brandId: "brand-1",
  teamRole: "OWNER" as const,
  session: { user: { id: "brand-1", role: "BRAND" } },
  error: null,
};

const baseCampaign = {
  id: "camp-1",
  userId: "brand-1",
  brandId: "brand-1",
  name: "UGC Program",
  inviteCode: "ACME-42",
  paymentPerVideo: 50,
  createdAt: new Date("2026-01-01"),
};

function buildRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/invites", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ───────────────────────────────────────────────────────────────────────────
// POST /api/brand/invites
// ───────────────────────────────────────────────────────────────────────────
describe("POST /api/brand/invites", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue(brandSession);
    mockPrisma.campaign.findFirst.mockResolvedValue(baseCampaign);
    mockPrisma.user.findUnique.mockResolvedValue(null); // no existing user by default
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
    mockPrisma.brandInvite.findFirst.mockResolvedValue(null);
    mockPrisma.brandInvite.create.mockImplementation(async ({ data }) => ({
      id: "invite-1",
      ...data,
      createdAt: new Date("2026-02-01T00:00:00Z"),
    }));
    mockSendBrandInviteEmail.mockResolvedValue(undefined);
    mockCreateNotification.mockResolvedValue(undefined);
  });

  it("creates a PENDING BrandInvite with 7-day expiry", async () => {
    const before = Date.now();
    const res = await POST(buildRequest({ email: "new@creator.com" }));
    const after = Date.now();

    expect(res.status).toBe(201);

    expect(mockPrisma.brandInvite.create).toHaveBeenCalledTimes(1);
    const data = mockPrisma.brandInvite.create.mock.calls[0]![0].data;
    expect(data).toMatchObject({
      campaignId: "camp-1",
      brandId: "brand-1",
      email: "new@creator.com",
      status: "PENDING",
    });
    expect(typeof data.token).toBe("string");
    expect(data.token.length).toBeGreaterThanOrEqual(24);

    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const expiresMs = data.expiresAt.getTime();
    expect(expiresMs).toBeGreaterThanOrEqual(before + sevenDaysMs - 1000);
    expect(expiresMs).toBeLessThanOrEqual(after + sevenDaysMs + 1000);
  });

  it("sends an invite email via Resend (mocked)", async () => {
    await POST(buildRequest({ email: "new@creator.com" }));

    expect(mockSendBrandInviteEmail).toHaveBeenCalledTimes(1);
    const params = mockSendBrandInviteEmail.mock.calls[0]![0];
    expect(params).toMatchObject({
      to: "new@creator.com",
      inviteCode: "ACME-42",
      paymentPerVideo: 50,
    });
    expect(params.acceptUrl).toMatch(/\/invites\/.+/);
  });

  it("creates a BRAND_INVITE notification when invitee is an existing CREATOR", async () => {
    mockPrisma.user.findUnique
      // 1) email lookup of invitee
      .mockResolvedValueOnce({ id: "creator-9", role: "CREATOR" })
      // 2) brand display info fetch
      .mockResolvedValueOnce({
        brandName: "Acme",
        brandLogo: null,
        name: "Acme Inc",
      });

    await POST(buildRequest({ email: "existing@creator.com" }));

    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
    expect(mockCreateNotification.mock.calls[0]![0]).toMatchObject({
      userId: "creator-9",
      type: "BRAND_INVITE",
    });
  });

  it("returns 403 when caller is not a brand (auth helper error)", async () => {
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      session: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), {
        status: 403,
      }),
    });

    const res = await POST(buildRequest({ email: "new@creator.com" }));
    expect(res.status).toBe(403);
    expect(mockPrisma.brandInvite.create).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated (auth helper error)", async () => {
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      session: null,
      error: new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
      }),
    });

    const res = await POST(buildRequest({ email: "new@creator.com" }));
    expect(res.status).toBe(401);
  });

  it("returns 400 for invalid email", async () => {
    const res = await POST(buildRequest({ email: "not-an-email" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/valid email/i);
    expect(mockPrisma.brandInvite.create).not.toHaveBeenCalled();
  });

  it("returns 400 when invitee email belongs to a BRAND user", async () => {
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: "other-brand",
      role: "BRAND",
    });

    const res = await POST(buildRequest({ email: "brand@corp.com" }));
    expect(res.status).toBe(400);
    expect(mockPrisma.brandInvite.create).not.toHaveBeenCalled();
  });

  it("returns 409 when creator already has a BrandMembership", async () => {
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: "creator-9",
      role: "CREATOR",
    });
    mockPrisma.brandMembership.findUnique.mockResolvedValueOnce({
      id: "mem-1",
    });

    const res = await POST(buildRequest({ email: "member@creator.com" }));
    expect(res.status).toBe(409);
    expect(mockPrisma.brandInvite.create).not.toHaveBeenCalled();
  });

  it("returns 409 when a PENDING invite already exists and is not yet expired", async () => {
    mockPrisma.brandInvite.findFirst.mockResolvedValueOnce({
      id: "old-invite",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000), // 1h in the future
    });

    const res = await POST(buildRequest({ email: "pending@creator.com" }));
    expect(res.status).toBe(409);
    expect(mockPrisma.brandInvite.create).not.toHaveBeenCalled();
  });

  it("auto-creates a Campaign record when the brand has none, then sends the invite", async () => {
    // getOrCreateBrandCampaign does 2 findFirst calls; both return null, then create.
    mockPrisma.campaign.findFirst.mockReset();
    mockPrisma.campaign.findFirst.mockResolvedValueOnce(null);
    mockPrisma.campaign.findFirst.mockResolvedValueOnce(null);
    // Then the brand user lookup for naming fields
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      brandName: "Acme",
      brandColors: null,
      name: null,
    });
    mockPrisma.campaign.create.mockResolvedValueOnce({
      id: "new-campaign",
      inviteCode: "NEWCODE1",
      paymentPerVideo: null,
    });

    const res = await POST(buildRequest({ email: "new@creator.com" }));
    expect(res.status).toBe(201);
    expect(mockPrisma.campaign.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.brandInvite.create).toHaveBeenCalledTimes(1);
  });

  it("does not fail the request if email send throws (best-effort)", async () => {
    mockSendBrandInviteEmail.mockRejectedValueOnce(new Error("SMTP down"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(buildRequest({ email: "new@creator.com" }));
    expect(res.status).toBe(201);
    expect(mockPrisma.brandInvite.create).toHaveBeenCalledTimes(1);

    consoleSpy.mockRestore();
  });
});

// ───────────────────────────────────────────────────────────────────────────
// GET /api/brand/invites
// ───────────────────────────────────────────────────────────────────────────
describe("GET /api/brand/invites", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue(brandSession);
  });

  it("returns invites for the brand, newest first, with expiry flags", async () => {
    const now = new Date();
    const futureDate = new Date(now.getTime() + 60 * 60 * 1000);
    const pastDate = new Date(now.getTime() - 60 * 60 * 1000);

    mockPrisma.brandInvite.findMany.mockResolvedValue([
      {
        id: "i1",
        email: "a@test.com",
        status: "PENDING",
        expiresAt: futureDate,
        acceptedAt: null,
        acceptedBy: null,
        createdAt: new Date("2026-03-01"),
      },
      {
        id: "i2",
        email: "b@test.com",
        status: "PENDING",
        expiresAt: pastDate,
        acceptedAt: null,
        acceptedBy: null,
        createdAt: new Date("2026-02-01"),
      },
    ]);

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.invites).toHaveLength(2);
    expect(body.invites[0].id).toBe("i1");
    expect(body.invites[0].expired).toBe(false);
    expect(body.invites[1].expired).toBe(true);

    // newest-first ordering is delegated to Prisma
    expect(mockPrisma.brandInvite.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId: "brand-1" },
        orderBy: { createdAt: "desc" },
      }),
    );
  });

  it("returns 403 for non-brand users", async () => {
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      session: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), {
        status: 403,
      }),
    });

    const res = await GET();
    expect(res.status).toBe(403);
    expect(mockPrisma.brandInvite.findMany).not.toHaveBeenCalled();
  });
});

// ───────────────────────────────────────────────────────────────────────────
// DELETE /api/brand/invites/[id]
// ───────────────────────────────────────────────────────────────────────────
describe("DELETE /api/brand/invites/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue(brandSession);
  });

  function ctx(id: string) {
    return { params: Promise.resolve({ id }) };
  }

  function req() {
    return new NextRequest("http://localhost/api/brand/invites/x", {
      method: "DELETE",
    });
  }

  it("cancels a pending invite belonging to the brand", async () => {
    mockPrisma.brandInvite.findUnique.mockResolvedValue({
      id: "inv-1",
      brandId: "brand-1",
      status: "PENDING",
    });
    mockPrisma.brandInvite.update.mockResolvedValue({
      id: "inv-1",
      status: "CANCELLED",
    });

    const res = await DELETE(req(), ctx("inv-1"));
    expect(res.status).toBe(200);
    expect(mockPrisma.brandInvite.update).toHaveBeenCalledWith({
      where: { id: "inv-1" },
      data: { status: "CANCELLED" },
      select: { id: true, status: true },
    });
  });

  it("returns 404 when invite belongs to a different brand (don't leak existence)", async () => {
    mockPrisma.brandInvite.findUnique.mockResolvedValue({
      id: "inv-1",
      brandId: "other-brand",
      status: "PENDING",
    });

    const res = await DELETE(req(), ctx("inv-1"));
    expect(res.status).toBe(404);
    expect(mockPrisma.brandInvite.update).not.toHaveBeenCalled();
  });

  it("returns 404 when invite not found", async () => {
    mockPrisma.brandInvite.findUnique.mockResolvedValue(null);

    const res = await DELETE(req(), ctx("missing"));
    expect(res.status).toBe(404);
  });

  it("silent no-op on already-ACCEPTED invite (returns 200 with current state)", async () => {
    mockPrisma.brandInvite.findUnique.mockResolvedValue({
      id: "inv-1",
      brandId: "brand-1",
      status: "ACCEPTED",
    });

    const res = await DELETE(req(), ctx("inv-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invite.status).toBe("ACCEPTED");
    expect(mockPrisma.brandInvite.update).not.toHaveBeenCalled();
  });

  it("silent no-op on already-CANCELLED invite (idempotent)", async () => {
    mockPrisma.brandInvite.findUnique.mockResolvedValue({
      id: "inv-1",
      brandId: "brand-1",
      status: "CANCELLED",
    });

    const res = await DELETE(req(), ctx("inv-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invite.status).toBe("CANCELLED");
    expect(mockPrisma.brandInvite.update).not.toHaveBeenCalled();
  });
});
