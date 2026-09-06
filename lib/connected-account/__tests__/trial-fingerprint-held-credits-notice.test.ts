/**
 * A trial revoked by the anti-recycle guard must TELL the holder their credits
 * are held.
 *
 * The recycle branch drops the connecting row to FREE. FREE is not
 * credit-metered, so whatever balance that account is holding goes invisible the
 * instant the write lands — `GET /api/credits/balance` answers
 * `{metered:false}` with no numbers. `deactivatePro` makes the SAME transition
 * (metered user → unmetered plan) and sends `notifyHeldCreditsOnUnmeteredPlan`
 * for exactly that reason; this path made it silently.
 *
 * MEASURED before the fix: a MAX trial granted 27.5 credits, then the recycle
 * write — balance 27.5 before and 27.5 after, notifications 0 → 0.
 *
 * ⚠️ SCOPE. This pins the NOTICE only. Whether an anti-abuse revocation should
 * also claw the trial's credits back is an open owner question: a downgrade
 * that HOLDS credits which become spendable again on upgrade is the documented
 * behaviour of the very notice this sends ("Upgrade to Pro or Max to use them
 * again", lib/stripe/held-credits-notify.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    socialAccountFingerprint: { findUnique: vi.fn(), create: vi.fn() },
    user: { findUnique: vi.fn(), update: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

// Real behaviour, isolated from lib/plan's heavy imports — same shim the
// sibling trial-fingerprint test uses.
vi.mock("@/lib/plan", () => ({
  isRealStripeSubscriptionId: (id: unknown) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

const notifyHeld = vi.fn();
vi.mock("@/lib/stripe/held-credits-notify", () => ({
  notifyHeldCreditsOnUnmeteredPlan: (...a: unknown[]) => notifyHeld(...a),
}));

import { recordFingerprintAndEnforce } from "../trial-fingerprint";

const args = { platform: "TIKTOK" as const, platformUserId: "open-1", userId: "u-new" };

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.socialAccountFingerprint.create.mockResolvedValue({});
  prismaMock.user.update.mockResolvedValue({});
  notifyHeld.mockResolvedValue(undefined);
});

/** The recycle shape: fingerprinted to a DIFFERENT, non-paying original owner. */
function seedRecycle() {
  prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({
    firstUserId: "u-old",
  });
  prismaMock.user.findUnique.mockResolvedValue({ stripeSubscriptionId: null });
}

describe("recordFingerprintAndEnforce — the held-credits notice", () => {
  it("tells the creator their credits are held when it revokes the trial", async () => {
    seedRecycle();

    const res = await recordFingerprintAndEnforce(args);

    expect(res.recycled).toBe(true);
    expect(notifyHeld).toHaveBeenCalledTimes(1);
    expect(notifyHeld).toHaveBeenCalledWith(
      "u-new",
      "FREE",
      // Keyed on the FINGERPRINT, not a subscription id — there is no
      // subscription here, and reconnecting the SAME social must not re-notify.
      "trial-recycle:TIKTOK:open-1",
    );
  });

  it("notifies AFTER the revocation write, never instead of it", async () => {
    seedRecycle();
    const order: string[] = [];
    prismaMock.user.update.mockImplementation(async () => {
      order.push("update");
      return {};
    });
    notifyHeld.mockImplementation(async () => {
      order.push("notify");
    });

    await recordFingerprintAndEnforce(args);

    expect(order).toEqual(["update", "notify"]);
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ plan: "FREE", trialEndsAt: null }),
      }),
    );
  });

  it("⛔ a failing notice never fails the connect — the revocation already committed", async () => {
    seedRecycle();
    notifyHeld.mockRejectedValue(new Error("notification service down"));

    await expect(recordFingerprintAndEnforce(args)).resolves.toEqual({ recycled: true });
  });

  it("says nothing on a first sighting — no transition, no held balance", async () => {
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue(null);

    expect(await recordFingerprintAndEnforce(args)).toEqual({ recycled: false });
    expect(notifyHeld).not.toHaveBeenCalled();
  });

  it("says nothing when the same user reconnects their own account", async () => {
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({
      firstUserId: "u-new",
    });

    expect(await recordFingerprintAndEnforce(args)).toEqual({ recycled: false });
    expect(notifyHeld).not.toHaveBeenCalled();
  });

  it("says nothing on a legitimate transfer from a PAYING original owner", async () => {
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({
      firstUserId: "u-old",
    });
    prismaMock.user.findUnique.mockResolvedValue({ stripeSubscriptionId: "sub_live" });

    expect(await recordFingerprintAndEnforce(args)).toEqual({ recycled: false });
    expect(notifyHeld).not.toHaveBeenCalled();
  });
});
