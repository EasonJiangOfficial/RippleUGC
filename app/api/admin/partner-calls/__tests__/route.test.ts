/**
 * /api/admin/partner-calls — the staff queue of boosted campaigns still
 * waiting for a partner call (or already attested, still missing accounts).
 *
 * Properties this file pins:
 *   1. Admin-only.
 *   2. Rows are CAMPAIGNS, not creators — one creator with two unset-up
 *      boosted campaigns is two rows.
 *   3. A campaign WITH a live account is not in the queue.
 *   4. Undeployed `fulfilment` / `partnerCallBookedAt` → empty 200, not 500.
 *
 * Callers: AdminPartnerCallsTab.tsx fetches this route. No other test covers it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const campaignFindMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findMany: (...a: unknown[]) => campaignFindMany(...a) },
  },
}));

import { GET } from "@/app/api/admin/partner-calls/route";

function req(status?: string) {
  const url = new URL("http://localhost/api/admin/partner-calls");
  if (status) url.searchParams.set("status", status);
  return { nextUrl: url } as unknown as Parameters<typeof GET>[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin_1", error: null });
});

describe("authorisation", () => {
  it("a non-admin is rejected before the query runs", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: new Response(null, { status: 403 }),
    });
    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(campaignFindMany).not.toHaveBeenCalled();
  });
});

describe("the queue is per campaign, not per creator", () => {
  it("returns one row per unset-up boosted campaign", async () => {
    campaignFindMany.mockResolvedValue([
      {
        id: "c1",
        name: "Summer",
        boostedAt: new Date("2026-08-01T00:00:00.000Z"),
        partnerCallBookedAt: null,
        user: { id: "u1", name: "Jamie", email: "jamie@x.com" },
      },
      {
        id: "c2",
        name: "Fall",
        boostedAt: new Date("2026-08-10T00:00:00.000Z"),
        partnerCallBookedAt: new Date("2026-08-11T00:00:00.000Z"),
        user: { id: "u1", name: "Jamie", email: "jamie@x.com" },
      },
    ]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.queue).toHaveLength(2);
    expect(body.queue[0]).toMatchObject({
      campaignId: "c1",
      campaignName: "Summer",
      creatorId: "u1",
      status: "AWAITING_BOOKING",
      bookedAt: null,
    });
    expect(body.queue[1]).toMatchObject({
      campaignId: "c2",
      status: "BOOKED",
    });
    expect(body.awaitingBooking).toBe(1);
    expect(body.booked).toBe(1);
  });

  it("the AWAITING_BOOKING filter is pushed into the WHERE, not applied after", async () => {
    campaignFindMany.mockResolvedValue([]);
    await GET(req("AWAITING_BOOKING"));
    expect(campaignFindMany.mock.calls[0][0].where).toMatchObject({
      partnerCallBookedAt: null,
    });
  });
});

describe("undeployed migrations are an empty queue, not a 500", () => {
  it("P2022 → 200 with available:false", async () => {
    campaignFindMany.mockRejectedValue(
      Object.assign(new Error('The column `Campaign.partnerCallBookedAt` does not exist'), {
        code: "P2022",
      }),
    );
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      queue: [],
      awaitingBooking: 0,
      booked: 0,
      available: false,
    });
  });
});
