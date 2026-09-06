/**
 * REGRESSION (QA editing-delivery-and-money-out-01) — an admin in a "Log in
 * as" session must not be able to raise a withdrawal in an editor's name.
 *
 * THE LESSER WRITE ON THIS SAME RAIL WAS ALREADY WALLED: `PUT
 * /api/editor/payout-account` calls `guardAdminImpersonation()` three times
 * (that file, ~:80). Raising a withdrawal is strictly larger — it mints an
 * `EditorWithdrawalRequest` in the editor's name and then e-mails AND
 * Discord-pings the owner a genuine-looking "<Editor> asked to withdraw $X —
 * pay by hand, then mark it paid", carrying the editor's real PayPal address,
 * for a request the editor never made. The editor is told nothing. Walling the
 * address change and leaving the ask open is an inconsistency, not a
 * deliberate exemption, which is what the hunt reproduced: 201 here and 403 on
 * payout-account under the identical View-as cookie.
 *
 * ⚠️ ORDER IS THE ASSERTION. A 403 that arrived after `requestEditorWithdrawal`
 * would leave the row committed and the owner already paged, so the refusal
 * case also asserts the helper and the owner notification never ran.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireEditor = vi.hoisted(() =>
  vi.fn(async () => ({ userId: "editor-1", error: null as unknown })),
);
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => mockRequireEditor(),
}));

const mockGuardAdminImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<NextResponse | null>>(async () => null),
);
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardAdminImpersonation(),
}));

const mockCheckRateLimit = vi.hoisted(() =>
  vi.fn(async () => ({ allowed: true, retryAfterSec: 0 })),
);
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: () => mockCheckRateLimit(),
}));

/** Only the fields `summaryBody` actually serialises — nothing more. */
const SUMMARY = {
  balanceCredits: "10.00",
  minimumCredits: "10.00",
  shortfallCredits: "0.00",
  canRequest: true,
  paypalEmailMasked: "e***@x",
  usPerson: true,
  hasTaxForm: true,
  taxFormLabel: "W-9",
  taxFormFiledAt: null,
  discord: {
    allowed: true,
    reason: "member",
    message: null,
    joinUrl: null,
    actionLabel: null,
    userActionable: false,
  },
  openRequest: null,
  history: [],
};

const mockRequestEditorWithdrawal = vi.hoisted(() =>
  vi.fn(async () => ({
    ok: true as const,
    request: {
      id: "w1",
      amountCents: 1000,
      amountCredits: "10.00",
      status: "REQUESTED",
      paypalEmailMasked: "e***@x",
      requestedAt: new Date("2026-09-05T00:00:00Z"),
    },
    ownerNotificationCiphertext: "cipher",
  })),
);
vi.mock("@/lib/editor/withdrawal", () => ({
  requestEditorWithdrawal: () => mockRequestEditorWithdrawal(),
  getEditorWithdrawalSummary: vi.fn(async () => SUMMARY),
  editorWithdrawalStatusLabel: () => "Requested",
}));

const mockNotifyOwner = vi.hoisted(() =>
  vi.fn(async () => ({
    notified: true,
    discordPinged: true,
    editorChannelPinged: true,
  })),
);
vi.mock("@/lib/editor/withdrawal-notify", () => ({
  notifyOwnerOfWithdrawalRequest: () => mockNotifyOwner(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async () => ({ name: "Ed", email: "ed@example.com" })),
    },
  },
}));

const route = await import("@/app/api/editor/withdrawals/route");

const post = () =>
  route.POST(
    new Request("http://localhost/api/editor/withdrawals", {
      method: "POST",
      body: JSON.stringify({ amountCredits: "10" }),
      headers: { "content-type": "application/json" },
    }),
    // `routeHandler` passes a context through; this route ignores it.
    {} as never,
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockGuardAdminImpersonation.mockResolvedValue(null);
});

describe("POST /api/editor/withdrawals — admin act-as wall", () => {
  it("refuses with the guard's 403, mints no request and pages nobody", async () => {
    mockGuardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    const res = await post();

    expect(res.status).toBe(403);
    expect(mockGuardAdminImpersonation).toHaveBeenCalled();
    expect(mockRequestEditorWithdrawal).not.toHaveBeenCalled();
    expect(mockNotifyOwner).not.toHaveBeenCalled();
  });

  it("still lets the editor themself withdraw (the guard returns null)", async () => {
    const res = await post();

    expect(res.status).toBe(201);
    expect(mockGuardAdminImpersonation).toHaveBeenCalled();
    expect(mockRequestEditorWithdrawal).toHaveBeenCalledTimes(1);
  });

  it("is asked BEFORE the rate limiter, so a walled admin never burns the editor's quota", async () => {
    mockGuardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    await post();

    expect(mockCheckRateLimit).not.toHaveBeenCalled();
  });
});
