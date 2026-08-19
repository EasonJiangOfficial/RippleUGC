/**
 * /api/brand/payments — manual payment creation (the Add Payment modal) and
 * the list endpoint's note passthrough.
 *
 * POST records a PENDING payment obligation only — no money moves. New
 * additive fields under test:
 *  - note: optional free-form text (max 500 chars), display-only,
 *  - date: optional backdate, stored as createdAt; future dates are rejected
 *    (24h of slack absorbs date-only timezone differences).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  requireBrandManager: vi.fn(),
  blockIfCommunityOrg: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: { findFirst: vi.fn() },
    brandMembership: { findFirst: vi.fn() },
    payment: { create: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandManager: () => mocks.requireBrandManager(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (id: string) => mocks.blockIfCommunityOrg(id),
}));

import { GET, POST } from "@/app/api/brand/payments/route";

const BRAND_ID = "brand-1";

function postReq(body: unknown) {
  return new NextRequest("http://localhost/api/brand/payments", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const VALID_BODY = {
  creatorId: "creator-1",
  campaignId: "camp-1",
  amount: 125.5,
  method: "WISE",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireBrandManager.mockResolvedValue({
    userId: BRAND_ID,
    brandId: BRAND_ID,
    teamRole: "OWNER",
    error: null,
  });
  mocks.blockIfCommunityOrg.mockResolvedValue(null);
  // user.findUnique serves both the role gate (role) and the creator
  // existence check (id) — return both fields.
  mocks.prisma.user.findUnique.mockResolvedValue({
    id: "creator-1",
    role: "BRAND",
  });
  mocks.prisma.campaign.findFirst.mockResolvedValue({ id: "camp-1" });
  // Creator-relationship gate: default to a current membership (happy path).
  mocks.prisma.brandMembership.findFirst.mockResolvedValue({ id: "bm-1" });
  mocks.prisma.payment.findFirst.mockResolvedValue(null);
  mocks.prisma.payment.create.mockImplementation(async ({ data }) => ({
    id: "pay-1",
    ...data,
    amount: new Prisma.Decimal(data.amount),
    creator: { id: data.creatorId, name: "Alice", email: "a@x.com" },
    campaign: { id: data.campaignId, name: "UGC Program" },
  }));
});

describe("POST /api/brand/payments — creator relationship gate", () => {
  it("404s when the creator has no relationship with this brand (Codex review)", async () => {
    mocks.prisma.brandMembership.findFirst.mockResolvedValue(null);
    mocks.prisma.payment.findFirst.mockResolvedValue(null);
    const res = await POST(postReq(VALID_BODY));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/not found in your program/i);
    expect(mocks.prisma.payment.create).not.toHaveBeenCalled();
    // Both relationship checks are pinned to THIS brand.
    expect(mocks.prisma.brandMembership.findFirst).toHaveBeenCalledWith({
      where: { brandId: BRAND_ID, creatorId: "creator-1" },
      select: { id: true },
    });
    expect(mocks.prisma.payment.findFirst).toHaveBeenCalledWith({
      where: { brandId: BRAND_ID, creatorId: "creator-1" },
      select: { id: true },
    });
  });

  it("allows a creator who LEFT but has a prior payment from this brand", async () => {
    mocks.prisma.brandMembership.findFirst.mockResolvedValue(null);
    mocks.prisma.payment.findFirst.mockResolvedValue({ id: "pay-old" });
    const res = await POST(postReq(VALID_BODY));
    expect(res.status).toBe(201);
    expect(mocks.prisma.payment.create).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/brand/payments — currency invariance (S3)", () => {
  it("S3 regression: a 100,000-JPY create is REJECTED 400 (the currency-spoof exploit)", async () => {
    const res = await POST(
      postReq({ ...VALID_BODY, amount: 100000, currency: "JPY" }),
    );
    expect(res.status).toBe(400);
    // Fail closed — no Payment row is created for a non-USD currency.
    expect(mocks.prisma.payment.create).not.toHaveBeenCalled();
  });

  it("rejects ANY non-USD currency with 400 (EUR / GBP / lowercase usd)", async () => {
    for (const currency of ["EUR", "GBP", "usd"]) {
      vi.clearAllMocks();
      mocks.requireBrandManager.mockResolvedValue({
        userId: BRAND_ID,
        brandId: BRAND_ID,
        teamRole: "OWNER",
        error: null,
      });
      mocks.blockIfCommunityOrg.mockResolvedValue(null);
      const res = await POST(postReq({ ...VALID_BODY, currency }));
      expect(res.status).toBe(400);
      expect(mocks.prisma.payment.create).not.toHaveBeenCalled();
    }
  });

  it("accepts an explicit currency:USD and defaults to USD when omitted", async () => {
    const explicit = await POST(postReq({ ...VALID_BODY, currency: "USD" }));
    expect(explicit.status).toBe(201);
    expect(mocks.prisma.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ currency: "USD" }),
      }),
    );

    vi.clearAllMocks();
    mocks.requireBrandManager.mockResolvedValue({
      userId: BRAND_ID,
      brandId: BRAND_ID,
      teamRole: "OWNER",
      error: null,
    });
    mocks.blockIfCommunityOrg.mockResolvedValue(null);
    mocks.prisma.user.findUnique.mockResolvedValue({ id: "creator-1", role: "BRAND" });
    mocks.prisma.campaign.findFirst.mockResolvedValue({ id: "camp-1" });
    mocks.prisma.brandMembership.findFirst.mockResolvedValue({ id: "bm-1" });
    mocks.prisma.payment.findFirst.mockResolvedValue(null);
    mocks.prisma.payment.create.mockImplementation(async ({ data }) => ({
      id: "pay-1",
      ...data,
      amount: new Prisma.Decimal(data.amount),
      creator: { id: data.creatorId, name: "Alice", email: "a@x.com" },
      campaign: { id: data.campaignId, name: "UGC Program" },
    }));
    const omitted = await POST(postReq(VALID_BODY));
    expect(omitted.status).toBe(201);
    expect(mocks.prisma.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ currency: "USD" }),
      }),
    );
  });
});

describe("POST /api/brand/payments — manual payment creation", () => {
  it("creates a PENDING payment with note and backdated createdAt", async () => {
    const res = await POST(
      postReq({
        ...VALID_BODY,
        note: "June bonus, paid via bank transfer",
        date: "2026-06-01",
      }),
    );
    expect(res.status).toBe(201);
    expect(mocks.prisma.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          brandId: BRAND_ID,
          creatorId: "creator-1",
          campaignId: "camp-1",
          amount: 125.5,
          method: "WISE",
          status: "PENDING",
          note: "June bonus, paid via bank transfer",
          createdAt: new Date("2026-06-01"),
        }),
      }),
    );
    const body = await res.json();
    expect(body.payment.amount).toBe(125.5);
  });

  it("creates without note/date when omitted (existing behavior unchanged)", async () => {
    const res = await POST(postReq(VALID_BODY));
    expect(res.status).toBe(201);
    const data = mocks.prisma.payment.create.mock.calls[0][0].data;
    expect(data).not.toHaveProperty("note");
    expect(data).not.toHaveProperty("createdAt");
    expect(data.status).toBe("PENDING");
  });

  it.each(["VENMO", "CASH", ""])(
    "rejects unknown method %s with 400",
    async (method) => {
      const res = await POST(postReq({ ...VALID_BODY, method }));
      expect(res.status).toBe(400);
      expect(mocks.prisma.payment.create).not.toHaveBeenCalled();
    },
  );

  it.each([0, -10, 1_000_001])(
    "rejects invalid amount %s with 400",
    async (amount) => {
      const res = await POST(postReq({ ...VALID_BODY, amount }));
      expect(res.status).toBe(400);
      expect(mocks.prisma.payment.create).not.toHaveBeenCalled();
    },
  );

  it("rejects a note longer than 500 characters with 400", async () => {
    const res = await POST(
      postReq({ ...VALID_BODY, note: "x".repeat(501) }),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.payment.create).not.toHaveBeenCalled();
  });

  it("rejects a future date with 400 (24h slack for timezones)", async () => {
    const future = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    const res = await POST(
      postReq({ ...VALID_BODY, date: future.toISOString() }),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.payment.create).not.toHaveBeenCalled();
  });

  it("accepts a date within the 24h slack (date-only timezone absorption)", async () => {
    const soon = new Date(Date.now() + 60 * 60 * 1000); // +1h
    const res = await POST(
      postReq({ ...VALID_BODY, date: soon.toISOString() }),
    );
    expect(res.status).toBe(201);
  });

  it("rejects an unparseable date with 400", async () => {
    const res = await POST(postReq({ ...VALID_BODY, date: "not-a-date" }));
    expect(res.status).toBe(400);
  });

  it("404s when the campaign does not belong to the brand", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(null);
    const res = await POST(postReq(VALID_BODY));
    expect(res.status).toBe(404);
    expect(mocks.prisma.payment.create).not.toHaveBeenCalled();
  });

  it("403s for non-brand users (no org membership)", async () => {
    const { NextResponse } = await import("next/server");
    mocks.requireBrandManager.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await POST(postReq(VALID_BODY));
    expect(res.status).toBe(403);
    expect(mocks.prisma.payment.create).not.toHaveBeenCalled();
  });

  it("blocks COMMUNITY orgs (metrics-only), gated on the resolved brandId", async () => {
    const { NextResponse } = await import("next/server");
    mocks.blockIfCommunityOrg.mockResolvedValue(
      NextResponse.json({ error: "blocked" }, { status: 403 }),
    );
    const res = await POST(postReq(VALID_BODY));
    expect(res.status).toBe(403);
    expect(mocks.blockIfCommunityOrg).toHaveBeenCalledWith(BRAND_ID);
    expect(mocks.prisma.payment.create).not.toHaveBeenCalled();
  });

  it("a team MANAGER may record a payment, keyed on the BRAND's id (not their own userId)", async () => {
    mocks.requireBrandManager.mockResolvedValue({
      userId: "coach-1",
      brandId: BRAND_ID,
      teamRole: "MANAGER",
      error: null,
    });
    const res = await POST(postReq(VALID_BODY));
    expect(res.status).toBe(201);
    // Community gate + ownership checks + the write all use the BRAND id.
    expect(mocks.blockIfCommunityOrg).toHaveBeenCalledWith(BRAND_ID);
    expect(mocks.prisma.campaign.findFirst).toHaveBeenCalledWith({
      where: { id: "camp-1", brandId: BRAND_ID },
      select: { id: true },
    });
    expect(mocks.prisma.payment.create.mock.calls[0][0].data.brandId).toBe(
      BRAND_ID,
    );
  });
});

describe("GET /api/brand/payments — note passthrough", () => {
  it("returns the note on listed payments", async () => {
    mocks.prisma.payment.findMany.mockResolvedValue([
      {
        id: "pay-1",
        brandId: BRAND_ID,
        creatorId: "creator-1",
        campaignId: "camp-1",
        amount: new Prisma.Decimal(50),
        currency: "USD",
        method: "PAYPAL",
        status: "PENDING",
        note: "Recorded out-of-band",
        createdAt: new Date("2026-06-01T00:00:00.000Z"),
        creator: { id: "creator-1", name: "Alice", email: "a@x.com" },
        campaign: { id: "camp-1", name: "UGC Program" },
      },
    ]);

    const res = await GET(
      new NextRequest("http://localhost/api/brand/payments"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.payments[0].note).toBe("Recorded out-of-band");
    expect(body.payments[0].amount).toBe(50);
    expect(body.summary.totalPending).toBe(50);
  });

  it("a team MANAGER can GET, with the list scoped to the BRAND's id (not their own userId)", async () => {
    mocks.requireBrandManager.mockResolvedValue({
      userId: "coach-1",
      brandId: BRAND_ID,
      teamRole: "MANAGER",
      error: null,
    });
    mocks.prisma.payment.findMany.mockResolvedValue([]);

    const res = await GET(
      new NextRequest("http://localhost/api/brand/payments"),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: BRAND_ID } }),
    );
  });
});
