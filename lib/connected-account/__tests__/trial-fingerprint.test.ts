/**
 * Tests for the anti-trial-recycle fingerprint enforcement.
 *
 * Decisive properties:
 *   - First sighting records the fingerprint, never a recycle.
 *   - Same user reconnecting their own account is never a recycle.
 *   - A DIFFERENT user is a recycle ONLY when the original owner is not a paying
 *     subscriber (incl. a deleted original account) → connecting account → FREE.
 *   - A paying original owner is NOT a recycle (legit transfer).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    socialAccountFingerprint: { findUnique: vi.fn(), create: vi.fn() },
    user: { findUnique: vi.fn(), update: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
// Real behavior, isolated from lib/plan's heavy imports.
vi.mock("@/lib/plan", () => ({
  isRealStripeSubscriptionId: (id: unknown) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

import { recordFingerprintAndEnforce } from "../trial-fingerprint";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.socialAccountFingerprint.create.mockResolvedValue({});
  prismaMock.user.update.mockResolvedValue({});
});

const args = { platform: "TIKTOK" as const, platformUserId: "open-1", userId: "u-new" };

describe("recordFingerprintAndEnforce", () => {
  it("first sighting: records the fingerprint, no recycle", async () => {
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue(null);
    const res = await recordFingerprintAndEnforce(args);
    expect(res.recycled).toBe(false);
    expect(prismaMock.socialAccountFingerprint.create).toHaveBeenCalledWith({
      data: { platform: "TIKTOK", platformUserId: "open-1", firstUserId: "u-new" },
    });
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("same user reconnecting their own account: no recycle", async () => {
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({ firstUserId: "u-new" });
    const res = await recordFingerprintAndEnforce(args);
    expect(res.recycled).toBe(false);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("different user + original NOT paying → recycle: connecting account dropped to FREE", async () => {
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({ firstUserId: "u-old" });
    prismaMock.user.findUnique.mockResolvedValue({ stripeSubscriptionId: null });
    const res = await recordFingerprintAndEnforce(args);
    expect(res.recycled).toBe(true);
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: "u-new" },
      data: { plan: "FREE", trialEndsAt: null, trialDecisionMade: true },
    });
  });

  it("different user + original DELETED → still a recycle", async () => {
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({ firstUserId: "u-gone" });
    prismaMock.user.findUnique.mockResolvedValue(null);
    const res = await recordFingerprintAndEnforce(args);
    expect(res.recycled).toBe(true);
    expect(prismaMock.user.update).toHaveBeenCalled();
  });

  it("different user but original IS paying → NOT a recycle (legit transfer)", async () => {
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({ firstUserId: "u-old" });
    prismaMock.user.findUnique.mockResolvedValue({ stripeSubscriptionId: "sub_abc123" });
    const res = await recordFingerprintAndEnforce(args);
    expect(res.recycled).toBe(false);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("empty platformUserId short-circuits (no DB)", async () => {
    const res = await recordFingerprintAndEnforce({ ...args, platformUserId: "" });
    expect(res.recycled).toBe(false);
    expect(prismaMock.socialAccountFingerprint.findUnique).not.toHaveBeenCalled();
  });
});
