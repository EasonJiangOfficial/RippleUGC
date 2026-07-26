/**
 * Tests for POST + GET /api/brand/pay-cycles/[id]/snapshot — the Axle
 * "Snapshot views now" audit trail: freeze live per-creator views/owed at
 * capture time, list snapshots newest-first.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    payCycle: { findUnique: vi.fn() },
    payCycleViewSnapshot: { create: vi.fn(), findMany: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
  },
  calculateLivePayCycleOwedEntries: vi.fn(),
  blockIfCommunityOrg: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: mocks.blockIfCommunityOrg,
}));
vi.mock("@/lib/pay-cycle-service", () => ({
  calculateLivePayCycleOwedEntries: mocks.calculateLivePayCycleOwedEntries,
  payCycleEarningsCampaignSelect: {},
}));

import { POST, GET } from "../route";

const BRAND_ID = "brand-1";
const CYCLE_ID = "cycle-1";
const CAMPAIGN_ID = "camp-1";
const PERIOD_START = new Date("2026-05-01T00:00:00.000Z");
const PERIOD_END = new Date("2026-06-01T00:00:00.000Z");

function req(method: "POST" | "GET" = "POST") {
  return new NextRequest(
    `http://localhost/api/brand/pay-cycles/${CYCLE_ID}/snapshot`,
    { method },
  );
}
function params(id = CYCLE_ID) {
  return { params: Promise.resolve({ id }) };
}

function cycleRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: CYCLE_ID,
    brandId: BRAND_ID,
    // The route's own select carries campaignId (it takes the campaign
    // boundary lock on it); the live-owed call needs it for the one-time
    // flat-rate claim lookup.
    campaignId: CAMPAIGN_ID,
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    campaign: { id: CAMPAIGN_ID, paymentPerVideo: 25 },
    ...over,
  };
}

function seedBrand() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
  mocks.blockIfCommunityOrg.mockResolvedValue(null);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  seedBrand();
  mocks.prisma.payCycle.findUnique.mockResolvedValue(cycleRow());
  mocks.calculateLivePayCycleOwedEntries.mockResolvedValue(
    new Map([
      [
        "creator-a",
        {
          creatorId: "creator-a",
          videoCount: 2,
          totalViews: 150_000,
          basePay: 50,
          bonusPay: 0,
          cpmPay: 0,
          totalPay: 50,
        },
      ],
      [
        "creator-b",
        {
          creatorId: "creator-b",
          videoCount: 1,
          totalViews: 80_000,
          basePay: 25,
          bonusPay: 0,
          cpmPay: 0,
          totalPay: 25,
        },
      ],
    ]),
  );
  mocks.prisma.user.findMany.mockResolvedValue([
    { id: "creator-a", name: "Alice" },
    { id: "creator-b", name: "Bob" },
  ]);
  mocks.prisma.payCycleViewSnapshot.create.mockResolvedValue({
    id: "snap-1",
    capturedAt: new Date("2026-06-01T12:00:00.000Z"),
    totalViews: 230_000,
    totalOwed: 75,
    entries: [],
  });
  mocks.prisma.payCycleViewSnapshot.findMany.mockResolvedValue([
    {
      id: "snap-2",
      capturedAt: new Date("2026-06-02T10:00:00.000Z"),
      totalViews: 240_000,
      totalOwed: 80,
      entries: [],
    },
    {
      id: "snap-1",
      capturedAt: new Date("2026-06-01T12:00:00.000Z"),
      totalViews: 230_000,
      totalOwed: 75,
      entries: [],
    },
  ]);
});

describe("POST /api/brand/pay-cycles/[id]/snapshot", () => {
  it("returns 401 when not authenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await POST(req(), params());
    expect(res.status).toBe(401);
  });

  it("returns 403 for community orgs", async () => {
    mocks.blockIfCommunityOrg.mockResolvedValueOnce(
      Response.json({ error: "Community orgs cannot use pay cycles" }, { status: 403 }),
    );
    const res = await POST(req(), params());
    expect(res.status).toBe(403);
  });

  it("returns 404 for unknown cycle", async () => {
    mocks.prisma.payCycle.findUnique.mockResolvedValue(null);
    const res = await POST(req(), params());
    expect(res.status).toBe(404);
  });

  it("returns 403 for another brand's cycle", async () => {
    mocks.prisma.payCycle.findUnique.mockResolvedValue(
      cycleRow({ brandId: "brand-2" }),
    );
    const res = await POST(req(), params());
    expect(res.status).toBe(403);
    expect(mocks.calculateLivePayCycleOwedEntries).not.toHaveBeenCalled();
  });

  it("freezes live owed entries and persists a snapshot", async () => {
    const res = await POST(req(), params());
    expect(res.status).toBe(200);

    expect(mocks.calculateLivePayCycleOwedEntries).toHaveBeenCalledWith({
      brandId: BRAND_ID,
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      campaign: cycleRow().campaign,
      // Cycle identity — the one-time flat rate is owed only to creators with
      // no claim from ANOTHER cycle, so the preview cannot resolve the lane
      // without knowing which campaign and which cycle it is previewing.
      campaignId: CAMPAIGN_ID,
      payCycleId: CYCLE_ID,
    });

    expect(mocks.prisma.payCycleViewSnapshot.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payCycleId: CYCLE_ID,
          capturedById: BRAND_ID,
          totalViews: 230_000,
          totalOwed: 75,
          entries: expect.arrayContaining([
            expect.objectContaining({
              creatorId: "creator-a",
              name: "Alice",
              videoCount: 2,
              totalViews: 150_000,
              totalPay: 50,
            }),
            expect.objectContaining({
              creatorId: "creator-b",
              name: "Bob",
              totalPay: 25,
            }),
          ]),
        }),
      }),
    );

    const body = await res.json();
    expect(body.id).toBe("snap-1");
    expect(body.totalOwed).toBe(75);
    expect(body.totalViews).toBe(230_000);
  });
});

describe("GET /api/brand/pay-cycles/[id]/snapshot", () => {
  it("returns 401 when not authenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await GET(req("GET"), params());
    expect(res.status).toBe(401);
  });

  it("returns 404 for unknown cycle", async () => {
    mocks.prisma.payCycle.findUnique.mockResolvedValue(null);
    const res = await GET(req("GET"), params());
    expect(res.status).toBe(404);
  });

  it("returns 403 for another brand's cycle", async () => {
    mocks.prisma.payCycle.findUnique.mockResolvedValue(
      cycleRow({ brandId: "brand-2" }),
    );
    const res = await GET(req("GET"), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.payCycleViewSnapshot.findMany).not.toHaveBeenCalled();
  });

  it("lists snapshots newest-first with numeric totalOwed", async () => {
    const res = await GET(req("GET"), params());
    expect(res.status).toBe(200);

    expect(mocks.prisma.payCycleViewSnapshot.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { payCycleId: CYCLE_ID },
        orderBy: { capturedAt: "desc" },
      }),
    );

    const body = await res.json();
    expect(body).toHaveLength(2);
    expect(body[0].id).toBe("snap-2");
    expect(body[0].totalOwed).toBe(80);
    expect(body[1].id).toBe("snap-1");
    expect(body[1].totalOwed).toBe(75);
  });
});
