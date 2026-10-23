/**
 * PATCH /api/finances/post-payment writes PlatformPost.excludeFromEarnings /
 * manualEarningsOverride — real pay control. An admin "viewing as" a creator
 * must not be able to move that creator's money, so this route must call
 * guardAdminImpersonation() — mirrors the pattern pinned in
 * app/api/pricing/decision/__tests__/decision-route-guards.test.ts and
 * app/api/pricing/decision/__tests__/lite.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  guardAdminImpersonation: vi.fn(),
  prisma: {
    unifiedVideo: { findUnique: vi.fn() },
    unifiedVideoLink: { findMany: vi.fn(), findUnique: vi.fn() },
    platformPost: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));
mocks.prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
  fn(mocks.prisma),
);

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mocks.guardAdminImpersonation(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { PATCH } from "@/app/api/finances/post-payment/route";

const USER_ID = "user-pp";

function patchRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/finances/post-payment", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.guardAdminImpersonation.mockResolvedValue(null);
  mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(null);
  mocks.prisma.platformPost.findUnique.mockResolvedValue({
    id: "pp-1",
    manualEarningsOverride: null,
    overrideSource: null,
    unifiedVideoLink: null,
    connectedAccount: { userId: USER_ID },
  });
  mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue(null);
  mocks.prisma.platformPost.update.mockResolvedValue({});
});

describe("PATCH /api/finances/post-payment — admin act-as guard", () => {
  it("refuses (403) while an admin is acting as this creator", async () => {
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    const res = await PATCH(patchRequest({ earningId: "pp-1", ignorePayment: true }));

    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("proceeds when not impersonating", async () => {
    const res = await PATCH(patchRequest({ earningId: "pp-1", ignorePayment: true }));

    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledTimes(1);
  });
});
