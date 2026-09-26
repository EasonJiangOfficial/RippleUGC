/**
 * Tests for /api/admin/editor-earnings — the payout wiring (owner decision
 * 2026-08-03: "do not leave sendEditorPayout as an uncalled library").
 *
 *   - non-admin → 403 on both GET and POST, before any DB read or send
 *   - GET lists RECORDED earnings and echoes whether EDITOR_PAYOUT_ENABLED
 *     is on right now
 *   - POST calls THROUGH to the real `sendEditorPayout` gate (only its
 *     dependencies — prisma inside it, the payout rails — are mocked at a
 *     lower layer via the flag), so a disabled deployment still refuses here
 *   - a successful send returns the provider result; a refusal maps to the
 *     right HTTP status (403 for the disabled-by-design case, 409 otherwise)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
}));

const { prismaMock } = vi.hoisted(() => ({
  // `aggregate` is the free-trial subsidy read (lib/editor/trial-subsidy.ts).
  // It is a REAL delegate on this route now, not a convenience: GET answers
  // "what did the free trial cost me last month?" alongside the earnings list.
  prismaMock: { editorEarning: { findMany: vi.fn(), aggregate: vi.fn() } },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const payoutFlagMock = vi.hoisted(() => ({ isEditorPayoutEnabled: vi.fn() }));
vi.mock("@/lib/editor/payout-flag", () => payoutFlagMock);

const payoutMock = vi.hoisted(() => ({
  sendEditorPayout: vi.fn(),
  // D-3: the FAILED → RECORDED recovery. It lives in the payout module because
  // `payout-write-ownership.test.ts` reserves the EditorEarning table to two
  // writers — not because it moves money. It does not.
  reinstateFailedEditorEarning: vi.fn(),
}));
vi.mock("@/lib/editor/payout", () => payoutMock);

import { GET, PATCH, POST } from "../route";

const asAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({ userId: "admin-1", error: null });
const asNonAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  });

function postRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/editor-earnings", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.editorEarning.findMany.mockResolvedValue([]);
  prismaMock.editorEarning.aggregate.mockResolvedValue({
    _sum: { amountCents: null },
    _count: { _all: 0 },
  });
  payoutFlagMock.isEditorPayoutEnabled.mockReturnValue(false);
});

describe("GET /api/admin/editor-earnings — auth", () => {
  it("non-admin → 403, never reads the DB", async () => {
    asNonAdmin();
    const res = await GET(new NextRequest("http://localhost/api/admin/editor-earnings"));
    expect(res.status).toBe(403);
    expect(prismaMock.editorEarning.findMany).not.toHaveBeenCalled();
    // The subsidy read is behind the SAME gate — a non-admin must not learn
    // what the free trial costs either.
    expect(prismaMock.editorEarning.aggregate).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/editor-earnings — listing", () => {
  it("lists rows that still need an action and echoes the payout flag state", async () => {
    asAdmin();
    payoutFlagMock.isEditorPayoutEnabled.mockReturnValue(true);
    prismaMock.editorEarning.findMany.mockResolvedValue([
      {
        id: "ee_1",
        editorUserId: "ed_1",
        amountCents: 400,
        currency: "USD",
        status: "RECORDED",
        createdAt: new Date("2026-08-01T00:00:00.000Z"),
        editor: { name: "Jamie Editor", email: "jamie@example.com" },
        request: { creator: { name: "Maya Creator" } },
      },
    ]);

    const res = await GET(new NextRequest("http://localhost/api/admin/editor-earnings"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.payoutsEnabled).toBe(true);
    expect(json.earnings).toEqual([
      {
        id: "ee_1",
        editorUserId: "ed_1",
        amountCents: 400,
        currency: "USD",
        status: "RECORDED",
        createdAt: "2026-08-01T00:00:00.000Z",
        editor: { name: "Jamie Editor", email: "jamie@example.com" },
        creatorName: "Maya Creator",
      },
    ]);
    // ⛔ D-3 — THIS ASSERTION IS INVERTED, NOT DELETED. It used to pin
    // `where: { status: "RECORDED" }` exactly, which is what MADE a FAILED
    // earning a black hole: a definitively-rejected send dropped off the one
    // surface whose job is to notice it, while `getEditorWithdrawalSummary`
    // (which also sums RECORDED) dropped it from the editor's balance at the
    // same instant. Money owed, invisible to both sides, recoverable only by
    // raw SQL. FAILED now belongs on the list precisely BECAUSE it needs a
    // human — it is still refused by `sendEditorPayout` until PATCH reinstates
    // it. PAID and FORFEITED must stay off: neither needs an action.
    expect(prismaMock.editorEarning.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: { in: ["RECORDED", "FAILED"] } },
        select: expect.objectContaining({ request: { select: { creator: { select: { name: true } } } } }),
      }),
    );
  });

  it("⛔ does NOT list PAID or FORFEITED rows — only what still needs a human", async () => {
    asAdmin();
    await GET(new NextRequest("http://localhost/api/admin/editor-earnings"));

    const where = (
      prismaMock.editorEarning.findMany.mock.calls[0][0] as {
        where: { status: { in: string[] } };
      }
    ).where;
    expect(where.status.in).not.toContain("PAID");
    expect(where.status.in).not.toContain("FORFEITED");
  });

  it("uses an unavailable creator label when the request is detached or its name is blank", async () => {
    asAdmin();
    prismaMock.editorEarning.findMany.mockResolvedValue([
      { id: "detached", editorUserId: "ed_1", amountCents: 350, currency: "USD", status: "RECORDED", createdAt: new Date("2026-08-01T00:00:00Z"), editor: { name: "Jamie Editor", email: "jamie@example.com" }, request: { creator: null } },
      { id: "blank", editorUserId: "ed_1", amountCents: 350, currency: "USD", status: "RECORDED", createdAt: new Date("2026-08-02T00:00:00Z"), editor: { name: "Jamie Editor", email: "jamie@example.com" }, request: { creator: { name: "   " } } },
    ]);
    const res = await GET(new NextRequest("http://localhost/api/admin/editor-earnings"));
    expect((await res.json()).earnings.map((row: { creatorName: string | null }) => row.creatorName)).toEqual([null, null]);
  });
});

describe("PATCH /api/admin/editor-earnings — D-3 recovering a FAILED earning", () => {
  it("non-admin → 403, never touches the earning", async () => {
    asNonAdmin();
    const res = await PATCH(
      new NextRequest("http://localhost/api/admin/editor-earnings", {
        method: "PATCH",
        body: JSON.stringify({ earningId: "ee_1" }),
        headers: { "Content-Type": "application/json" },
      }),
    );
    expect(res.status).toBe(403);
    expect(payoutMock.reinstateFailedEditorEarning).not.toHaveBeenCalled();
  });

  it("reinstates the named earning and returns the amount that came back", async () => {
    asAdmin();
    payoutMock.reinstateFailedEditorEarning.mockResolvedValue({
      ok: true,
      amountCents: 350,
    });

    const res = await PATCH(
      new NextRequest("http://localhost/api/admin/editor-earnings", {
        method: "PATCH",
        body: JSON.stringify({ earningId: "ee_1" }),
        headers: { "Content-Type": "application/json" },
      }),
    );

    expect(res.status).toBe(200);
    expect(payoutMock.reinstateFailedEditorEarning).toHaveBeenCalledWith("ee_1");
    expect(await res.json()).toEqual({ ok: true, amountCents: 350 });
  });

  it("a missing row is a 404; a wrong-state row is a 409", async () => {
    asAdmin();
    payoutMock.reinstateFailedEditorEarning.mockResolvedValue({
      ok: false,
      refusal: "EARNING_NOT_FOUND",
      error: "nope",
    });
    const missing = await PATCH(
      new NextRequest("http://localhost/api/admin/editor-earnings", {
        method: "PATCH",
        body: JSON.stringify({ earningId: "nope" }),
        headers: { "Content-Type": "application/json" },
      }),
    );
    expect(missing.status).toBe(404);

    payoutMock.reinstateFailedEditorEarning.mockResolvedValue({
      ok: false,
      refusal: "NOT_REINSTATABLE",
      error: "already PAID",
    });
    const conflict = await PATCH(
      new NextRequest("http://localhost/api/admin/editor-earnings", {
        method: "PATCH",
        body: JSON.stringify({ earningId: "ee_1" }),
        headers: { "Content-Type": "application/json" },
      }),
    );
    expect(conflict.status).toBe(409);
  });
});

describe("POST /api/admin/editor-earnings — auth and validation", () => {
  it("non-admin → 403, never calls sendEditorPayout", async () => {
    asNonAdmin();
    const res = await POST(
      postRequest({ earningId: "ee_1", rail: "WISE", email: "e@x.com", name: "E" }),
    );
    expect(res.status).toBe(403);
    expect(payoutMock.sendEditorPayout).not.toHaveBeenCalled();
  });

  it("400s on a missing field and never calls sendEditorPayout", async () => {
    asAdmin();
    const res = await POST(postRequest({ earningId: "ee_1", rail: "WISE" }));
    expect(res.status).toBe(400);
    expect(payoutMock.sendEditorPayout).not.toHaveBeenCalled();
  });

  it("400s on an invalid rail", async () => {
    asAdmin();
    const res = await POST(
      postRequest({ earningId: "ee_1", rail: "VENMO", email: "e@x.com", name: "E" }),
    );
    expect(res.status).toBe(400);
  });
});

describe("POST /api/admin/editor-earnings — payout dispatch", () => {
  it("passes the exact earningId/rail/destination through to sendEditorPayout", async () => {
    asAdmin();
    payoutMock.sendEditorPayout.mockResolvedValue({
      ok: true,
      rail: "WISE",
      providerPayoutId: "tr_1",
      amountCents: 400,
    });

    const res = await POST(
      postRequest({
        earningId: "ee_1",
        rail: "WISE",
        email: "jamie@example.com",
        name: "Jamie Editor",
      }),
    );

    expect(res.status).toBe(200);
    expect(payoutMock.sendEditorPayout).toHaveBeenCalledWith("ee_1", {
      rail: "WISE",
      email: "jamie@example.com",
      name: "Jamie Editor",
    });
    const json = await res.json();
    expect(json).toEqual({
      ok: true,
      rail: "WISE",
      providerPayoutId: "tr_1",
      amountCents: 400,
    });
  });

  it("PAYOUTS_DISABLED (the everyday, flag-off outcome) maps to 403, not 500", async () => {
    asAdmin();
    payoutMock.sendEditorPayout.mockResolvedValue({
      ok: false,
      refusal: "PAYOUTS_DISABLED",
      error: "Editor payouts are disabled.",
    });

    const res = await POST(
      postRequest({ earningId: "ee_1", rail: "WISE", email: "e@x.com", name: "E" }),
    );
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.refusal).toBe("PAYOUTS_DISABLED");
  });

  it("ALREADY_PAID (and other non-disabled refusals) map to 409", async () => {
    asAdmin();
    payoutMock.sendEditorPayout.mockResolvedValue({
      ok: false,
      refusal: "ALREADY_PAID",
      error: "Already paid.",
    });

    const res = await POST(
      postRequest({ earningId: "ee_1", rail: "WISE", email: "e@x.com", name: "E" }),
    );
    expect(res.status).toBe(409);
  });
});

describe("GET /api/admin/editor-earnings — the free trial's auto-edit subsidy", () => {
  it("reports the trial subsidy alongside the unpaid list", async () => {
    // Owner, 2026-08-08: posting and warm-up are covered by the partnership,
    // "auto-editing is not. I'm going to have to subsidize that." This is where
    // that number is answerable without a SQL prompt.
    asAdmin();
    prismaMock.editorEarning.aggregate.mockResolvedValue({
      _sum: { amountCents: 1050 },
      _count: { _all: 3 },
    });

    const json = await (await GET(new NextRequest("http://localhost/api/admin/editor-earnings"))).json();

    expect(json.trialSubsidy.allTime).toEqual({
      totalCents: 1050,
      totalCredits: "10.50",
      jobCount: 3,
    });
    // The per-account ceiling travels WITH the totals so the surface never
    // has to restate 5 x $3.50 itself.
    expect(json.trialSubsidy.editsPerTrial).toBe(5);
    expect(json.trialSubsidy.centsPerEdit).toBe(350);
    expect(json.trialSubsidy.maxPerTrialCents).toBe(1750);
  });

  it("⛔ the subsidy aggregate KEEPS paid edits and DROPS forfeited ones", async () => {
    // The list above is "unpaid, awaiting a send". The subsidy is "what the free
    // trial actually COST Ripple". The two filters must not be folded together —
    // but for two OPPOSITE reasons, which is why this asserts the exact
    // predicate rather than merely "there is no status filter":
    //
    //   · PAID must be INCLUDED. It is money that has actually left, so
    //     excluding it would make the total silently FALL as earnings got paid,
    //     the day payouts are ever switched on. (The original point of this
    //     test, and it still holds.)
    //   · FORFEITED must be EXCLUDED (2026-08-15). It is money that never left
    //     and never will — the withdrawal balance will not pay it and the payout
    //     rail refuses it — so counting it would OVER-report the subsidy with
    //     jobs that cost nothing.
    //
    // `{ not: "FORFEITED" }` is the one predicate that satisfies both. Asserted
    // on the `where` actually sent to Prisma.
    asAdmin();
    await GET(new NextRequest("http://localhost/api/admin/editor-earnings"));

    for (const call of prismaMock.editorEarning.aggregate.mock.calls) {
      const where = (call[0] as { where: Record<string, unknown> }).where;
      // ⚠️ NOT an equality filter — `status: "RECORDED"` would silently drop PAID.
      expect(where.status).toEqual({ not: "FORFEITED" });
      // ...and it IS joined to the stamp, or it would be counting everything.
      expect(where.request).toEqual({ trialSubsidised: true });
    }
    // Three buckets: all-time, this month, last month.
    expect(prismaMock.editorEarning.aggregate).toHaveBeenCalledTimes(3);
  });
});
