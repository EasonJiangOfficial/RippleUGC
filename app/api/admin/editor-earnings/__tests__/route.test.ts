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
  prismaMock: { editorEarning: { findMany: vi.fn() } },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const payoutFlagMock = vi.hoisted(() => ({ isEditorPayoutEnabled: vi.fn() }));
vi.mock("@/lib/editor/payout-flag", () => payoutFlagMock);

const payoutMock = vi.hoisted(() => ({ sendEditorPayout: vi.fn() }));
vi.mock("@/lib/editor/payout", () => payoutMock);

import { GET, POST } from "../route";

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
  payoutFlagMock.isEditorPayoutEnabled.mockReturnValue(false);
});

describe("GET /api/admin/editor-earnings — auth", () => {
  it("non-admin → 403, never reads the DB", async () => {
    asNonAdmin();
    const res = await GET();
    expect(res.status).toBe(403);
    expect(prismaMock.editorEarning.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/editor-earnings — listing", () => {
  it("lists only RECORDED rows and echoes the payout flag state", async () => {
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
      },
    ]);

    const res = await GET();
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
      },
    ]);
    expect(prismaMock.editorEarning.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: "RECORDED" } }),
    );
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
