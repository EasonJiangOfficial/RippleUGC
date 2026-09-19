/**
 * Tests for PATCH /api/admin — emailOnOpsAlerts per-admin opt-out.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn());
const driveFindManyMock = vi.hoisted(() => vi.fn());
const driveUpdateMock = vi.hoisted(() => vi.fn());
const cancelStripeSubscriptionMock = vi.hoisted(() => vi.fn());

// The route now wraps the plan write + the ULTRA drive-folder backfill in one
// interactive transaction. Mock $transaction to run the callback against a tx
// whose user.update IS updateMock (so existing assertions hold unchanged) and
// whose driveWatchFolder methods are spies (default: no legacy folders).
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => findUniqueMock(...args),
      update: (...args: unknown[]) => updateMock(...args),
    },
    $transaction: (cb: (tx: unknown) => unknown) =>
      cb({
        user: { update: (...args: unknown[]) => updateMock(...args) },
        driveWatchFolder: {
          findMany: (...args: unknown[]) => driveFindManyMock(...args),
          update: (...args: unknown[]) => driveUpdateMock(...args),
        },
      }),
  },
}));

vi.mock("@/lib/plan", () => ({
  ADMIN_OVERRIDE_SUBSCRIPTION_ID: "admin-override",
  DUAL_ACCOUNT_SUBSCRIPTION_ID: "dual-account-max",
  cancelStripeSubscription: (...args: unknown[]) =>
    cancelStripeSubscriptionMock(...args),
  // The route's real-subscription guard now covers the PLAN branch as well as
  // the trial one (D-7), and reads this shared predicate rather than its own
  // `.startsWith("sub_")`. Mocked with the REAL implementation so these tests
  // keep exercising the true semantics — the default user below has a null
  // subscription, so nothing here is refused.
  isRealStripeSubscriptionId: (id: unknown) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

import { PATCH } from "../route";

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  findUniqueMock.mockResolvedValue({
    id: "u-1",
    plan: "FREE",
    stripeSubscriptionId: null,
  });
  updateMock.mockResolvedValue({});
  driveFindManyMock.mockResolvedValue([]);
  driveUpdateMock.mockResolvedValue({});
});

describe("PATCH /api/admin — emailOnOpsAlerts", () => {
  it("updates emailOnOpsAlerts when provided", async () => {
    const res = await PATCH(
      patchReq({ userId: "u-1", emailOnOpsAlerts: false }),
    );
    expect(res.status).toBe(200);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "u-1" },
      data: { emailOnOpsAlerts: false },
    });
    expect(await res.json()).toMatchObject({
      success: true,
      emailOnOpsAlerts: false,
    });
  });

  it("rejects empty PATCH body", async () => {
    const res = await PATCH(patchReq({ userId: "u-1" }));
    expect(res.status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("returns 404 when user is missing", async () => {
    findUniqueMock.mockResolvedValueOnce(null);
    const res = await PATCH(
      patchReq({ userId: "missing", emailOnOpsAlerts: true }),
    );
    expect(res.status).toBe(404);
  });
});
