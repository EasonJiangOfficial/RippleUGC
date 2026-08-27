/**
 * ⛔ A CREATOR CANNOT MARK THEIR OWN PARTNER CALL AS BOOKED.
 *
 * Owner, verbatim (2026-08-26): *"on the creator side you cant mark the call
 * as booked from creator side, the admin partner can only do that"*.
 *
 * Both halves are pinned here:
 *   · the creator route's write verbs refuse a creator, and WRITE NOTHING;
 *   · the admin route's write verb refuses a creator and accepts a partner.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const getServerSessionMock = vi.fn();
const userFindUnique = vi.fn();
const campaignUpdateMany = vi.fn();
const campaignCount = vi.fn();
const campaignFindMany = vi.fn();

vi.mock("next-auth", () => ({
  getServerSession: (...a: unknown[]) => getServerSessionMock(...a),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ userId: "creator-1", error: null }),
}));
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: async () => "https://calendar.app.google/x",
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => userFindUnique(...a) },
    campaign: {
      updateMany: (...a: unknown[]) => campaignUpdateMany(...a),
      count: (...a: unknown[]) => campaignCount(...a),
      findMany: (...a: unknown[]) => campaignFindMany(...a),
    },
  },
}));

import { POST as CREATOR_POST, DELETE as CREATOR_DELETE } from "@/app/api/creator/partner-call/route";
import { GET as ADMIN_GET, POST as ADMIN_POST } from "@/app/api/admin/partner-calls/route";

const body = (b: unknown) =>
  new Request("http://localhost/x", {
    method: "POST",
    body: JSON.stringify(b),
    headers: { "Content-Type": "application/json" },
  }) as never;

function asCreator() {
  getServerSessionMock.mockResolvedValue({ user: { id: "creator-1", adminRole: "USER" } });
  userFindUnique.mockResolvedValue({ adminRole: "USER", adminCapabilities: [] });
}
function asPartner() {
  getServerSessionMock.mockResolvedValue({ user: { id: "partner-1", adminRole: "USER" } });
  userFindUnique.mockResolvedValue({
    adminRole: "USER",
    adminCapabilities: ["PARTNER_CALLS"],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  campaignUpdateMany.mockResolvedValue({ count: 1 });
  campaignCount.mockResolvedValue(1);
  campaignFindMany.mockResolvedValue([]);
});

describe("the CREATOR route's write verbs", () => {
  it("POST is 403 for a creator and writes nothing", async () => {
    asCreator();
    const res = await CREATOR_POST(body({ campaignId: "c1" }));
    expect(res.status).toBe(403);
    expect(campaignUpdateMany).not.toHaveBeenCalled();
  });

  it("DELETE is 403 for a creator and writes nothing", async () => {
    asCreator();
    const res = await CREATOR_DELETE(
      body({ confirm: "NOT_BOOKED", campaignId: "c1" }),
    );
    expect(res.status).toBe(403);
    expect(campaignUpdateMany).not.toHaveBeenCalled();
  });
});

describe("the ADMIN route is where the mark lives now", () => {
  it("refuses a creator and writes nothing", async () => {
    asCreator();
    const res = await ADMIN_POST(body({ campaignId: "c1", booked: true }));
    expect(res.status).toBe(403);
    expect(campaignUpdateMany).not.toHaveBeenCalled();
  });

  it("a partner holding PARTNER_CALLS marks the call", async () => {
    asPartner();
    const res = await ADMIN_POST(body({ campaignId: "c1", booked: true }));
    expect(res.status).toBe(200);
    const call = campaignUpdateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: { partnerCallBookedAt: Date | null };
    };
    // FIRST-WINS: re-marking must not move the timestamp.
    expect(call.where.partnerCallBookedAt).toBeNull();
    expect(call.data.partnerCallBookedAt).toBeInstanceOf(Date);
  });

  it("`booked: false` is the undo, and clears the marker", async () => {
    asPartner();
    const res = await ADMIN_POST(body({ campaignId: "c1", booked: false }));
    expect(res.status).toBe(200);
    const call = campaignUpdateMany.mock.calls[0][0] as {
      data: { partnerCallBookedAt: Date | null };
    };
    expect(call.data.partnerCallBookedAt).toBeNull();
  });

  it("a partner may READ the queue, and a creator may not", async () => {
    asPartner();
    expect(
      (await ADMIN_GET(
        { nextUrl: { searchParams: new URLSearchParams() } } as never,
      )).status,
    ).toBe(200);

    asCreator();
    expect(
      (await ADMIN_GET(
        { nextUrl: { searchParams: new URLSearchParams() } } as never,
      )).status,
    ).toBe(403);
  });

  it("a missing campaignId is 400, not a blind update", async () => {
    asPartner();
    expect((await ADMIN_POST(body({}))).status).toBe(400);
    expect(campaignUpdateMany).not.toHaveBeenCalled();
  });
});
