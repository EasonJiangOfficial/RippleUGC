/**
 * app/api/creator/partner-call/__tests__/route.test.ts
 *
 * The self-attestation endpoint. The properties that matter:
 *   · POST records a CLAIM, is idempotent, and FIRST WINS (the date is the only
 *     thing staff can correlate against a calendar).
 *   · DELETE exists and needs an explicit confirm body, so a mis-tap is
 *     recoverable but a replayed/no-body DELETE is not silent data loss.
 *   · Every verb is SELF-scoped — there is no id to tamper with.
 *   · No configured booking URL ⇒ `required: false`, never a stuck gate.
 *   · The payload always carries the self-attested caveat, and never claims a
 *     verified booking.
 *
 * NOTHING here calls Google. The booking URL resolver is mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    connectedAccount: { count: vi.fn() },
  },
  getPlanStatus: vi.fn(),
  getPartnerCallBookingUrl: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/plan", () => ({ getPlanStatus: (id: string) => mocks.getPlanStatus(id) }));
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: () => mocks.getPartnerCallBookingUrl(),
}));

import { GET, POST, DELETE } from "@/app/api/creator/partner-call/route";
import { PARTNER_CALL_SELF_ATTESTED_NOTE } from "@/lib/creator/partner-call";

const USER_ID = "creator-1";
const BOOKING_URL = "https://calendar.app.google/qxYquvptmbEYugkJA";

function seed(over: {
  plan?: string;
  bookedAt?: Date | null;
  accounts?: number;
  bookingUrl?: string | null;
} = {}) {
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.getPlanStatus.mockResolvedValue({ plan: over.plan ?? "PRO" });
  mocks.prisma.user.findUnique.mockResolvedValue({
    partnerCallBookedAt: over.bookedAt ?? null,
  });
  mocks.prisma.connectedAccount.count.mockResolvedValue(over.accounts ?? 0);
  mocks.getPartnerCallBookingUrl.mockResolvedValue(
    over.bookingUrl === undefined ? BOOKING_URL : over.bookingUrl,
  );
  mocks.prisma.user.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.user.update.mockResolvedValue({});
}

function deleteReq(body: unknown) {
  return { json: async () => body } as unknown as Parameters<typeof DELETE>[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  seed();
});

describe("GET /api/creator/partner-call", () => {
  it("401s without a session", async () => {
    mocks.requireSession.mockResolvedValue({
      userId: null,
      error: new Response(null, { status: 401 }),
    });
    const res = await GET();
    expect(res.status).toBe(401);
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("reads the SESSION user's own row — no id from the request", async () => {
    await GET();
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: USER_ID },
      select: { partnerCallBookedAt: true },
    });
    expect(mocks.prisma.connectedAccount.count).toHaveBeenCalledWith({
      where: { userId: USER_ID, disconnectedAt: null },
    });
  });

  it("a new PRO creator is required and not satisfied", async () => {
    const body = await (await GET()).json();
    expect(body.required).toBe(true);
    expect(body.satisfied).toBe(false);
    expect(body.bookedAt).toBeNull();
    expect(body.bookingUrl).toBe(BOOKING_URL);
  });

  it.each(["LITE", "FREE", "ADMIN"] as const)(
    "%s is never required (auto-publishes, no partner involved)",
    async (plan) => {
      seed({ plan });
      const body = await (await GET()).json();
      expect(body.required).toBe(false);
      expect(body.satisfied).toBe(true);
    },
  );

  it("NO configured booking URL ⇒ not required (never a stuck gate)", async () => {
    seed({ bookingUrl: null });
    const body = await (await GET()).json();
    expect(body.required).toBe(false);
    expect(body.satisfied).toBe(true);
    expect(body.bookingUrl).toBeNull();
  });

  it("a creator with live accounts is satisfied WITHOUT attesting", async () => {
    seed({ accounts: 2 });
    const body = await (await GET()).json();
    expect(body.satisfied).toBe(true);
    expect(body.satisfiedBy).toBe("accounts-already-attached");
  });

  it("the payload always carries the self-attested caveat verbatim", async () => {
    seed({ bookedAt: new Date("2026-08-08T10:00:00Z") });
    const body = await (await GET()).json();
    expect(body.selfAttestedNote).toBe(PARTNER_CALL_SELF_ATTESTED_NOTE);
    expect(body.satisfiedBy).toBe("self-attested");
    // There is no `confirmed` / `verified` field to mistake for one.
    expect(Object.keys(body)).not.toContain("confirmed");
    expect(Object.keys(body)).not.toContain("verified");
  });

  it("503s (not 'not booked') when the read fails", async () => {
    mocks.prisma.user.findUnique.mockRejectedValue(new Error("db down"));
    const res = await GET();
    expect(res.status).toBe(503);
  });
});

describe("POST /api/creator/partner-call — the explicit attestation", () => {
  it("401s without a session and writes nothing", async () => {
    mocks.requireSession.mockResolvedValue({
      userId: null,
      error: new Response(null, { status: 401 }),
    });
    const res = await POST();
    expect(res.status).toBe(401);
    expect(mocks.prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it("stamps the marker for the session user only, guarded on it being null", async () => {
    await POST();
    const call = mocks.prisma.user.updateMany.mock.calls[0]?.[0];
    expect(call.where).toEqual({ id: USER_ID, partnerCallBookedAt: null });
    expect(call.data.partnerCallBookedAt).toBeInstanceOf(Date);
  });

  it("is FIRST-WINS: re-attesting cannot move an existing timestamp", async () => {
    // The null guard in the WHERE clause is the whole mechanism — there is no
    // read-then-write window for a second POST to widen.
    seed({ bookedAt: new Date("2026-08-01T09:00:00Z") });
    await POST();
    expect(mocks.prisma.user.updateMany.mock.calls[0][0].where.partnerCallBookedAt).toBeNull();
  });

  it("answers with the same payload shape a GET would", async () => {
    seed({ bookedAt: new Date("2026-08-08T10:00:00Z") });
    const body = await (await POST()).json();
    expect(body.satisfiedBy).toBe("self-attested");
    expect(body.selfAttestedNote).toBe(PARTNER_CALL_SELF_ATTESTED_NOTE);
  });

  it("500s when the write fails", async () => {
    mocks.prisma.user.updateMany.mockRejectedValue(new Error("db down"));
    expect((await POST()).status).toBe(500);
  });
});

describe("DELETE /api/creator/partner-call — the undo", () => {
  it("400s with no confirm body, and writes nothing", async () => {
    const res = await DELETE(deleteReq(null));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("400s on the WRONG confirm token", async () => {
    const res = await DELETE(deleteReq({ confirm: "yes" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("clears the marker for the session user on the exact token", async () => {
    const res = await DELETE(deleteReq({ confirm: "NOT_BOOKED" }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { partnerCallBookedAt: null },
    });
  });

  it("401s without a session", async () => {
    mocks.requireSession.mockResolvedValue({
      userId: null,
      error: new Response(null, { status: 401 }),
    });
    expect((await DELETE(deleteReq({ confirm: "NOT_BOOKED" }))).status).toBe(401);
  });
});

describe("nothing in this route talks to Google", () => {
  it("resolves the booking URL from settings, never by fetching the calendar", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await GET();
    await POST();
    await DELETE(deleteReq({ confirm: "NOT_BOOKED" }));
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
