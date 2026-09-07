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
 * ⚠️ RE-KEYED 2026-08-14: `required` used to come from PLAN TIER
 * (`getPlanStatus`). The route no longer imports `@/lib/plan` at all — it
 * reads whether the creator has a live BOOSTED campaign instead. See
 * lib/creator/partner-call.ts's module header for the full before/after.
 *
 * ⚠️⚠️⚠️ SAME-DAY FIX, TWO PASSES: the escape-hatch query counts boosted
 * campaigns MISSING a live account (NOT accounts present — that first
 * correction was itself still wrong; see
 * lib/creator/partner-call.ts's `resolvePartnerCallState` docblock for the
 * full two-bug history). There is no `connectedAccount.count` call left in
 * this route at all — BOTH signals (`hasBoostedCampaign` and the escape
 * hatch) are now `campaign.count` calls, structurally unable to be confused
 * with a global account count. See "reads the SESSION user's own row" below,
 * which pins the exact scoped WHERE clause for the escape hatch.
 *
 * NOTHING here calls Google. The booking URL resolver is mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  requireAdmin: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    campaign: { count: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  },
  getPartnerCallBookingUrl: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
// POST/DELETE moved behind the PARTNER_CALLS capability (owner 2026-08-26).
// These cases are about the DOMAIN semantics of the marker, not about who may
// set it, so the gate is stubbed OPEN here and the refusal itself is pinned in
// __tests__/admin-capabilities/partner-call-creator-refused.test.ts.
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: () => mocks.requireAdmin(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: () => mocks.getPartnerCallBookingUrl(),
}));

import { GET, POST, DELETE } from "@/app/api/creator/partner-call/route";
import { PARTNER_CALL_SELF_ATTESTED_NOTE } from "@/lib/creator/partner-call";

const USER_ID = "creator-1";
const BOOKING_URL = "https://calendar.app.google/qxYquvptmbEYugkJA";

function seed(over: {
  /** Live BOOSTED campaigns. Defaults to 1 — the "this creator is gate-eligible" posture, so the pre-existing self-attestation/accounts-escape-hatch tests keep exercising a `required: true` world unless a case says otherwise. */
  boostedCampaigns?: number;
  bookedAt?: Date | null;
  /**
   * Boosted campaigns MISSING a live account (2026-08-14, second-pass fix).
   * `0` means every boosted campaign already has one (escape hatch fires).
   * Defaults to 1 — "not yet set up" — the same "held" posture `boostedCampaigns`
   * defaults to, so the pre-existing self-attestation tests keep exercising
   * an UNSATISFIED-by-account world unless a case says otherwise.
   */
  boostedCampaignsMissingAccounts?: number;
  bookingUrl?: string | null;
} = {}) {
  mocks.requireAdmin.mockResolvedValue({ userId: "partner-1", error: null });
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.prisma.user.findUnique.mockResolvedValue({
    partnerCallBookedAt: over.bookedAt ?? null,
  });
  // THREE `campaign.count` calls: missing-account, awaiting-call, boosted.
  mocks.prisma.campaign.count.mockReset();
  mocks.prisma.campaign.count
    .mockResolvedValueOnce(over.boostedCampaignsMissingAccounts ?? 1)
    .mockResolvedValueOnce(over.boostedCampaignsMissingAccounts ?? 1)
    .mockResolvedValueOnce(over.boostedCampaigns ?? 1);
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  mocks.getPartnerCallBookingUrl.mockResolvedValue(
    over.bookingUrl === undefined ? BOOKING_URL : over.bookingUrl,
  );
  mocks.prisma.campaign.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.user.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.user.update.mockResolvedValue({});
}

function deleteReq(body: unknown) {
  return { json: async () => body } as unknown as Parameters<typeof DELETE>[0];
}

function postReq(body: unknown) {
  return { json: async () => body } as unknown as Parameters<typeof POST>[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  seed();
});

describe("GET /api/creator/partner-call", () => {
  it("401s without a session", async () => {
    mocks.requireAdmin.mockResolvedValue({ userId: "partner-1", error: null });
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
      select: {
        partnerCallBookedAt: true,
        stripeSubscriptionId: true,
        trialEndsAt: true,
        plan: true,
      },
    });
    // ⚠️⚠️ THE ESCAPE HATCH'S QUERY (2026-08-14, second-pass fix) — counts
    // boosted campaigns MISSING a live account via the CAMPAIGN relation, not
    // a bare account count. A bare `{ userId, disconnectedAt: null }` (no
    // campaign filter at all) is BUG 1; `{ campaign: { is: {...} } }` on
    // ConnectedAccount (presence, not absence) is BUG 2. See
    // partner-call.test.ts's "THE FIX, TWO PASSES" block for the full history.
    const missingAccountCall = mocks.prisma.campaign.count.mock.calls[0]?.[0];
    expect(missingAccountCall).toMatchObject({
      where: {
        userId: USER_ID,
        fulfilment: "BOOSTED",
        archivedAt: null,
        // `masterCampaignId: null` was here until 2026-08-26. A joined UGC
        // Deal is boostable now and is BILLED as a boost, so it must also be
        // counted by the partner-call gate: a boosted joined deal needs the
        // same call as any other.
        connectedAccounts: { none: { disconnectedAt: null } },
      },
    });
  });

  it("a creator with a boosted campaign is required and not satisfied", async () => {
    const body = await (await GET()).json();
    expect(body.required).toBe(true);
    expect(body.satisfied).toBe(false);
    expect(body.bookedAt).toBeNull();
    expect(body.bookingUrl).toBe(BOOKING_URL);
  });

  // ── INVERTED 2026-08-14 ──────────────────────────────────────────────────
  // This used to be `it.each(["LITE", "FREE", "ADMIN"])` — plan tier decided
  // it. THE LOOSENING: a creator with NO boosted campaign is never required,
  // on ANY plan — the route no longer reads plan at all, so there is nothing
  // left to iterate over except the one signal that matters now.
  it("a creator with NO boosted campaign is never required (was: plan-gated)", async () => {
    seed({ boostedCampaigns: 0 });
    const body = await (await GET()).json();
    expect(body.required).toBe(false);
    expect(body.satisfied).toBe(true);
  });

  it("a TRIAL creator with no boosted campaign is offered the book path", async () => {
    seed({ boostedCampaigns: 0 });
    mocks.prisma.user.findUnique.mockResolvedValue({
      partnerCallBookedAt: null,
      stripeSubscriptionId: null,
      trialEndsAt: new Date("2026-12-01T00:00:00.000Z"),
      plan: "MAX",
    });
    const body = await (await GET()).json();
    expect(body.required).toBe(true);
    expect(body.satisfied).toBe(false);
    expect(body.bookingUrl).toBe(BOOKING_URL);
  });

  it("NO configured booking URL ⇒ not required (never a stuck gate)", async () => {
    seed({ bookingUrl: null });
    const body = await (await GET()).json();
    expect(body.required).toBe(false);
    expect(body.satisfied).toBe(true);
    expect(body.bookingUrl).toBeNull();
  });

  it("a creator whose boosted campaigns ALL already have a live account is satisfied WITHOUT attesting", async () => {
    seed({ boostedCampaignsMissingAccounts: 0 });
    const body = await (await GET()).json();
    expect(body.satisfied).toBe(true);
    expect(body.satisfiedBy).toBe("accounts-already-attached");
  });

  it("the payload always carries the self-attested caveat verbatim", async () => {
    seed({ bookedAt: new Date("2026-08-08T10:00:00Z") });
    const body = await (await GET()).json();
    expect(body.selfAttestedNote).toBe(PARTNER_CALL_SELF_ATTESTED_NOTE);
    // User-level bookedAt is a record only — it no longer satisfies the gate.
    expect(body.bookedAt).toBe("2026-08-08T10:00:00.000Z");
    expect(Object.keys(body)).not.toContain("confirmed");
    expect(Object.keys(body)).not.toContain("verified");
  });

  it("503s (not 'not booked') when the read fails", async () => {
    mocks.prisma.user.findUnique.mockRejectedValue(new Error("db down"));
    const res = await GET();
    expect(res.status).toBe(503);
  });

  it("the UNDEPLOYED `fulfilment` migration fails closed to NOT required, not a 503", async () => {
    // Both `campaign.count` calls select `fulfilment` — a genuinely undeployed
    // migration throws on BOTH, not just one. Each `.catch()`s inside the
    // route; it must never propagate and never be mistaken for the user-row
    // read failing.
    const p2022 = Object.assign(new Error('column "fulfilment" does not exist'), {
      code: "P2022",
    });
    mocks.prisma.campaign.count.mockReset();
    mocks.prisma.campaign.count
      .mockRejectedValueOnce(p2022) // missing-account
      .mockRejectedValueOnce(p2022) // awaiting-call
      .mockRejectedValueOnce(p2022); // hasBoostedCampaign
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.required).toBe(false);
    expect(body.satisfied).toBe(true);
  });

  it("⛔ FINDING 1's .catch() question, pinned at the route: an ARBITRARY failure on ONLY the escape-hatch query never grants it", async () => {
    // hasBoostedCampaign genuinely resolves TRUE; only the escape-hatch query
    // fails. It must default to "something is missing" (required AND NOT
    // satisfied), never silently satisfy off a transient database error.
    mocks.prisma.campaign.count.mockReset();
    mocks.prisma.campaign.count
      .mockRejectedValueOnce(new Error("connection terminated")) // missing-account
      .mockResolvedValueOnce(1) // awaiting-call
      .mockResolvedValueOnce(1); // hasBoostedCampaign — genuinely true
    const body = await (await GET()).json();
    expect(body.required).toBe(true);
    expect(body.satisfied).toBe(false);
    expect(body.satisfiedBy).toBeNull();
  });
});

describe("POST /api/creator/partner-call — the explicit attestation", () => {
  it("401s without a session and writes nothing", async () => {
    mocks.requireAdmin.mockResolvedValue({ userId: "partner-1", error: null });
  mocks.requireSession.mockResolvedValue({
      userId: null,
      error: new Response(null, { status: 401 }),
    });
    const res = await POST(postReq(null));
    expect(res.status).toBe(401);
    expect(mocks.prisma.campaign.updateMany).not.toHaveBeenCalled();
  });

  it("stamps the marker on the session user's boosted campaigns, guarded on it being null", async () => {
    await POST(postReq(null));
    const call = mocks.prisma.campaign.updateMany.mock.calls[0]?.[0];
    expect(call.where).toMatchObject({
      userId: USER_ID,
      partnerCallBookedAt: null,
      fulfilment: "BOOSTED",
    });
    expect(call.data.partnerCallBookedAt).toBeInstanceOf(Date);
  });

  it("is FIRST-WINS: re-attesting cannot move an existing timestamp", async () => {
    seed({ bookedAt: new Date("2026-08-01T09:00:00Z") });
    await POST(postReq(null));
    expect(mocks.prisma.campaign.updateMany.mock.calls[0][0].where.partnerCallBookedAt).toBeNull();
  });

  it("answers with the same payload shape a GET would", async () => {
    seed({ bookedAt: new Date("2026-08-08T10:00:00Z") });
    const body = await (await POST(postReq(null))).json();
    expect(body.selfAttestedNote).toBe(PARTNER_CALL_SELF_ATTESTED_NOTE);
  });

  it("500s when the write fails", async () => {
    mocks.prisma.campaign.updateMany.mockRejectedValue(new Error("db down"));
    expect((await POST(postReq(null))).status).toBe(500);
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

  it("clears a named campaign the session user owns without requiring BOOSTED", async () => {
    // Attest-then-boost: the marker is written on a still-NORMAL campaign.
    // Undo must match that same row or the primary flow locks.
    const res = await DELETE(deleteReq({ confirm: "NOT_BOOKED", campaignId: "camp-new" }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: "camp-new",
        userId: USER_ID,
        archivedAt: null,
        masterCampaignId: null,
      }),
      data: { partnerCallBookedAt: null },
    });
    const where = mocks.prisma.campaign.updateMany.mock.calls[0][0].where;
    expect(where.fulfilment).toBeUndefined();
  });

  it("404s a named campaign that is not the session user's", async () => {
    mocks.prisma.campaign.updateMany.mockResolvedValue({ count: 0 });
    mocks.prisma.campaign.count.mockReset();
    mocks.prisma.campaign.count.mockResolvedValue(0);
    const res = await DELETE(deleteReq({ confirm: "NOT_BOOKED", campaignId: "not-yours" }));
    expect(res.status).toBe(404);
    expect(mocks.prisma.campaign.updateMany).toHaveBeenCalled();
  });

  it("bulk undo (no campaignId) still only covers live BOOSTED rows", async () => {
    const res = await DELETE(deleteReq({ confirm: "NOT_BOOKED" }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ userId: USER_ID, fulfilment: "BOOSTED" }),
      data: { partnerCallBookedAt: null },
    });
  });

  it("401s without a session", async () => {
    mocks.requireAdmin.mockResolvedValue({ userId: "partner-1", error: null });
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
    await POST(postReq(null));
    await DELETE(deleteReq({ confirm: "NOT_BOOKED" }));
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
