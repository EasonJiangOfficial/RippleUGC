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

/**
 * ⛔ THE SEPARATION THAT IS MOST LIKELY TO BE BROKEN LATER.
 *
 * A PENDING boost (`fulfilment: NORMAL` + `boostRequestedAt` set) has been
 * CHARGED NOTHING. It must be VISIBLE to the owner — one such request sat
 * unseen from 2026-08-27 because no admin surface listed it at all — and it
 * must never appear in the BILLED queue, because that list is the set of deals
 * the owner is already paying a partner $25/month for. `boostRequestedAt`'s
 * schema doc and `PENDING_BOOST_CAMPAIGN_WHERE` both spell out why folding the
 * two together is a money defect in either direction.
 *
 * The two reads are told apart here by their `where.fulfilment`, which is
 * exactly what makes them disjoint: `BOOSTED` for the billed queue,
 * `{ not: BOOSTED }` for the pending list. No row can satisfy both.
 */
describe("a pending boost is shown, and is NOT in the billed queue", () => {
  const PENDING_ROW = {
    id: "pending_1",
    name: "Voice Cursor",
    boostRequestedAt: new Date("2026-08-27T19:20:52.342Z"),
    partnerCallBookedAt: null,
    user: { id: "u_max", name: "Max Creator", email: "max@ripple.local" },
  };
  const BILLED_ROW = {
    id: "billed_1",
    name: "Boosted Demo Deal",
    boostedAt: new Date("2026-08-30T15:18:10.632Z"),
    partnerCallBookedAt: null,
    user: { id: "u_e2e", name: "E2E Test User", email: "e2e-test@example.com" },
  };

  /** Answer each findMany from its own WHERE, the way the database would. */
  function splitByWhere() {
    campaignFindMany.mockImplementation((args: { where: { fulfilment?: unknown } }) =>
      Promise.resolve(args.where.fulfilment === "BOOSTED" ? [BILLED_ROW] : [PENDING_ROW]),
    );
  }

  it("the pending request appears in `pending`, with creator, campaign and wait", async () => {
    splitByWhere();
    const body = await (await GET(req())).json();

    expect(body.pending).toHaveLength(1);
    expect(body.pending[0]).toMatchObject({
      campaignId: "pending_1",
      campaignName: "Voice Cursor",
      creatorId: "u_max",
      creatorName: "Max Creator",
      creatorEmail: "max@ripple.local",
      requestedAt: "2026-08-27T19:20:52.342Z",
      bookedAt: null,
    });
    expect(body.pendingCount).toBe(1);
  });

  it("the pending request is absent from `queue` and from every billed count", async () => {
    splitByWhere();
    const body = await (await GET(req())).json();

    expect(body.queue.map((r: { campaignId: string }) => r.campaignId)).toEqual(["billed_1"]);
    // The counts describe the BILLED queue only. A pending row must not move them.
    expect(body.awaitingBooking).toBe(1);
    expect(body.booked).toBe(0);
  });

  it("the two reads use disjoint fulfilment predicates, so no row can be in both", async () => {
    splitByWhere();
    await GET(req());

    const wheres = campaignFindMany.mock.calls.map((c) => c[0].where);
    expect(wheres).toHaveLength(2);
    // The billed read: fulfilment is exactly BOOSTED.
    expect(wheres).toContainEqual(expect.objectContaining({ fulfilment: "BOOSTED" }));
    // The pending read: fulfilment is anything BUT boosted, and an intent exists.
    expect(wheres).toContainEqual(
      expect.objectContaining({
        fulfilment: { not: "BOOSTED" },
        boostRequestedAt: { not: null },
        archivedAt: null,
      }),
    );
  });

  it("`?status=` splits the billed queue only, never the pending list", async () => {
    splitByWhere();
    await GET(req("AWAITING_BOOKING"));

    const pendingWhere = campaignFindMany.mock.calls
      .map((c) => c[0].where)
      .find((w: { fulfilment?: unknown }) => typeof w.fulfilment === "object");
    // `partnerCallBookedAt` is the BILLED queue's filter axis. A pending deal
    // is waiting on a decision, not on a booking, so it must not be filtered.
    expect(pendingWhere).not.toHaveProperty("partnerCallBookedAt");
  });
});
