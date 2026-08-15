/**
 * app/api/admin/editor-withdrawals/__tests__/route.test.ts
 *
 * The queue the OWNER acts on — the surface the notification email links to.
 *
 * ⛔ THE PROPERTY THAT MATTERS: "mark paid" DOES NOT PAY. It records that a
 * human sent the money out of band. No provider is contacted, no payout rail is
 * imported (asserted structurally in
 * lib/editor/__tests__/withdrawal-moves-no-money.test.ts), and no EditorEarning
 * row is touched.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
}));

const withdrawalMock = vi.hoisted(() => ({
  listEditorWithdrawalRequests: vi.fn(),
  settleEditorWithdrawalRequest: vi.fn(),
  cancelEditorWithdrawalRequest: vi.fn(),
  /**
   * ⚠️ THE REAL MAPPING, not `vi.fn()`. The owner reads "Pending"/"Paid" while
   * the database still stores REQUESTED/SETTLED (owner 2026-08-14), and the
   * whole point of serialising the label from the server is that this queue and
   * the editor's own card cannot drift. A stub returning `undefined` would let
   * that drift through green tests, so the fake reproduces the mapping and the
   * assertions below check the actual words.
   */
  editorWithdrawalStatusLabel: vi.fn(
    (status: string) =>
      ({ REQUESTED: "Pending", SETTLED: "Paid", CANCELLED: "Cancelled" })[status] ??
      status,
  ),
}));
vi.mock("@/lib/editor/withdrawal", () => withdrawalMock);

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: { user: { findUnique: vi.fn() } },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const notifyMock = vi.hoisted(() => ({
  notifyEditorWithdrawalOutcome: vi.fn(),
}));
vi.mock("@/lib/editor/withdrawal-notify", () => notifyMock);

import { GET, POST } from "../route";
import { EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS } from "@/lib/editor/payout-destination";

const ROW = {
  id: "wr_1",
  editorUserId: "ed_1",
  amountCents: 1050,
  amountCredits: "10.50",
  status: "REQUESTED",
  paypalEmailMasked: "ed****@example.com",
  requestedAt: new Date("2026-08-09T12:00:00Z"),
  settledAt: null,
  cancelledAt: null,
  cancelReason: null,
  editor: { name: "Ed Itor", email: "ed@example.com" },
};

const asAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({ userId: "admin_1", error: null });
const asNonAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  });

function postRequest(body: unknown): Request {
  return new Request("http://localhost/api/admin/editor-withdrawals", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  asAdmin();
  withdrawalMock.listEditorWithdrawalRequests.mockResolvedValue([ROW]);
  withdrawalMock.settleEditorWithdrawalRequest.mockResolvedValue({
    ok: true,
    request: {
      ...ROW,
      status: "SETTLED",
      settledAt: new Date("2026-08-10T09:00:00Z"),
    },
  });
  withdrawalMock.cancelEditorWithdrawalRequest.mockResolvedValue({
    ok: true,
    request: {
      ...ROW,
      status: "CANCELLED",
      cancelledAt: new Date("2026-08-10T09:00:00Z"),
    },
  });
  prismaMock.user.findUnique.mockResolvedValue({
    name: "Ed Itor",
    email: "ed@example.com",
  });
  notifyMock.notifyEditorWithdrawalOutcome.mockResolvedValue({ notified: true });
});

describe("auth", () => {
  it("GET: a non-admin is refused before any read", async () => {
    asNonAdmin();
    const res = await GET(new NextRequest("http://localhost/api/admin/editor-withdrawals"));
    expect(res.status).toBe(403);
    expect(withdrawalMock.listEditorWithdrawalRequests).not.toHaveBeenCalled();
  });

  it("POST: a non-admin cannot mark anything paid", async () => {
    asNonAdmin();
    const res = await POST(postRequest({ requestId: "wr_1", action: "SETTLE" }));
    expect(res.status).toBe(403);
    expect(withdrawalMock.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(withdrawalMock.cancelEditorWithdrawalRequest).not.toHaveBeenCalled();
  });
});

/** Every KEY in a JSON body, at any depth. See the sentinel below for why. */
function bodyKeys(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) bodyKeys(item, out);
    return out;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      bodyKeys(v, out);
    }
  }
  return out;
}

describe("GET — the queue", () => {
  it("lists requests with both units and a MASKED address", async () => {
    const res = await GET(new NextRequest("http://localhost/api/admin/editor-withdrawals"));
    const body = await res.json();
    expect(body.requests).toHaveLength(1);
    expect(body.requests[0].amountCents).toBe(1050);
    expect(body.requests[0].amountCredits).toBe("10.50");
    expect(body.requests[0].paypalEmailMasked).toBe("ed****@example.com");
    expect(body.requests[0].editor.email).toBe("ed@example.com");
  });

  it("⛔ never carries the real address or the ciphertext", async () => {
    // The full address went to the OWNER'S EMAIL, which is the surface he
    // actually pays from. Repeating it in a dashboard widens the disclosure
    // for no added ability.
    const raw = await (await GET(new NextRequest("http://localhost/api/admin/editor-withdrawals"))).text();
    expect(raw).not.toContain("gcm:");

    // KEYS, not a substring search: `paypalEmail` is a PREFIX of the
    // legitimate `paypalEmailMasked`, so `raw.includes(field)` would fail on a
    // body that is entirely correct — and the obvious "fix" (dropping the
    // entry) would retire the check that catches a handler adding the real
    // address under exactly that name.
    const keys = bodyKeys(JSON.parse(raw));
    for (const field of EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS) {
      expect([...keys], `${field} must not be a key`).not.toContain(field);
    }
    // Non-vacuity: the walker really did see this body's keys.
    expect([...keys]).toContain("paypalEmailMasked");
    expect(EDITOR_PAYOUT_FORBIDDEN_RESPONSE_FIELDS.length).toBeGreaterThan(0);
  });
});

describe("POST — marking a request settled or cancelled", () => {
  it("SETTLE records WHO did it and the free-text note", async () => {
    const res = await POST(
      postRequest({ requestId: "wr_1", action: "SETTLE", note: "PayPal 8XY" }),
    );
    expect(res.status).toBe(200);
    expect(withdrawalMock.settleEditorWithdrawalRequest).toHaveBeenCalledWith(
      "wr_1",
      "admin_1",
      "PayPal 8XY",
    );
    expect((await res.json()).request.status).toBe("SETTLED");
  });

  it("SETTLE with no note is fine — the note is optional evidence, not a gate", async () => {
    await POST(postRequest({ requestId: "wr_1", action: "SETTLE" }));
    expect(withdrawalMock.settleEditorWithdrawalRequest).toHaveBeenCalledWith(
      "wr_1",
      "admin_1",
      null,
    );
  });

  it("CANCEL releases the request", async () => {
    const res = await POST(
      postRequest({ requestId: "wr_1", action: "CANCEL", note: "duplicate" }),
    );
    expect(res.status).toBe(200);
    expect(withdrawalMock.cancelEditorWithdrawalRequest).toHaveBeenCalledWith(
      "wr_1",
      "duplicate",
    );
    expect((await res.json()).request.status).toBe("CANCELLED");
  });

  it("400s a missing or unknown action, and does nothing", async () => {
    for (const body of [
      {},
      { requestId: "wr_1" },
      { action: "SETTLE" },
      { requestId: "wr_1", action: "PAY_NOW" },
      { requestId: "", action: "SETTLE" },
    ]) {
      const res = await POST(postRequest(body));
      expect(res.status).toBe(400);
    }
    expect(withdrawalMock.settleEditorWithdrawalRequest).not.toHaveBeenCalled();
    expect(withdrawalMock.cancelEditorWithdrawalRequest).not.toHaveBeenCalled();
  });

  it("404s a request that does not exist", async () => {
    withdrawalMock.settleEditorWithdrawalRequest.mockResolvedValueOnce({
      ok: false,
      refusal: "NOT_FOUND",
      error: "No withdrawal request wr_missing.",
    });
    const res = await POST(
      postRequest({ requestId: "wr_missing", action: "SETTLE" }),
    );
    expect(res.status).toBe(404);
  });

  it("409s a request that is already terminal — never re-decided", async () => {
    withdrawalMock.settleEditorWithdrawalRequest.mockResolvedValueOnce({
      ok: false,
      refusal: "NOT_OPEN",
      error: "Withdrawal request wr_1 is already SETTLED.",
    });
    const res = await POST(postRequest({ requestId: "wr_1", action: "SETTLE" }));
    expect(res.status).toBe(409);
  });
});

describe("POST — notifying the editor", () => {
  it("SETTLE notifies the editor EXACTLY ONCE", async () => {
    const res = await POST(
      postRequest({ requestId: "wr_1", action: "SETTLE", note: "PayPal 8XY" }),
    );
    expect(res.status).toBe(200);
    expect(notifyMock.notifyEditorWithdrawalOutcome).toHaveBeenCalledTimes(1);
    expect(notifyMock.notifyEditorWithdrawalOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "wr_1",
        editorUserId: "ed_1",
        editorEmail: "ed@example.com",
        outcome: "SETTLED",
      }),
    );
  });

  it("CANCEL notifies the editor EXACTLY ONCE and carries the STORED cancelReason", async () => {
    withdrawalMock.cancelEditorWithdrawalRequest.mockResolvedValueOnce({
      ok: true,
      request: {
        ...ROW,
        status: "CANCELLED",
        cancelledAt: new Date("2026-08-10T09:00:00Z"),
        cancelReason: "duplicate request",
      },
    });
    const res = await POST(
      postRequest({ requestId: "wr_1", action: "CANCEL", note: "duplicate request" }),
    );
    expect(res.status).toBe(200);
    expect(notifyMock.notifyEditorWithdrawalOutcome).toHaveBeenCalledTimes(1);
    expect(notifyMock.notifyEditorWithdrawalOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "CANCELLED",
        cancelReason: "duplicate request",
      }),
    );
  });

  it("a NOTIFIER FAILURE does not fail the response — the settle/cancel already committed", async () => {
    notifyMock.notifyEditorWithdrawalOutcome.mockRejectedValueOnce(
      new Error("notify down"),
    );
    const res = await POST(postRequest({ requestId: "wr_1", action: "SETTLE" }));
    expect(res.status).toBe(200);
    expect((await res.json()).request.status).toBe("SETTLED");
  });

  it("does not notify when the editor has no email on file", async () => {
    prismaMock.user.findUnique.mockResolvedValueOnce({ name: "Ed Itor", email: null });
    const res = await POST(postRequest({ requestId: "wr_1", action: "SETTLE" }));
    expect(res.status).toBe(200);
    expect(notifyMock.notifyEditorWithdrawalOutcome).not.toHaveBeenCalled();
  });

  it("a refused settle/cancel never reaches the notifier", async () => {
    withdrawalMock.settleEditorWithdrawalRequest.mockResolvedValueOnce({
      ok: false,
      refusal: "NOT_FOUND",
      error: "No withdrawal request wr_missing.",
    });
    await POST(postRequest({ requestId: "wr_missing", action: "SETTLE" }));
    expect(notifyMock.notifyEditorWithdrawalOutcome).not.toHaveBeenCalled();
  });
});
