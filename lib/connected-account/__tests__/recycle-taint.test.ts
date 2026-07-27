/**
 * Tests for hasRecycleTaintedSocials — the durable recycle-taint predicate the
 * permanent-MAX placement (POST /api/user/enable-creator) and the backfill
 * migration key on.
 *
 * Decisive properties (mirror the anti-trial-recycle rail's own predicate):
 *   - No connected socials (or none with a platformUserId) → never tainted.
 *   - Socials fingerprinted to THE USER THEMSELVES → never tainted (legitimate
 *     previously-trialed dual accounts keep their MAX heal).
 *   - A social fingerprinted to a DIFFERENT user taints ONLY when that original
 *     is not a real `sub_` payer; an absent (deleted) original counts as
 *     non-paying → tainted.
 *   - A paying original owner → NOT tainted (legit transfer, the rail's own
 *     exemption).
 *   - Soft-disconnected accounts are INCLUDED (disconnecting the recycled
 *     social must not launder the taint).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    connectedAccount: { findMany: vi.fn() },
    socialAccountFingerprint: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
// Real behavior, isolated from lib/plan's heavy imports.
vi.mock("@/lib/plan", () => ({
  isRealStripeSubscriptionId: (id: unknown) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

import { hasRecycleTaintedSocials } from "../recycle-taint";

const USER_ID = "u-self";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  prismaMock.socialAccountFingerprint.findMany.mockResolvedValue([]);
  prismaMock.user.findMany.mockResolvedValue([]);
});

describe("hasRecycleTaintedSocials", () => {
  it("no connected accounts → false, fingerprints never queried", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([]);
    await expect(hasRecycleTaintedSocials(USER_ID)).resolves.toBe(false);
    expect(prismaMock.socialAccountFingerprint.findMany).not.toHaveBeenCalled();
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it("accounts with only empty platformUserIds → false, fingerprints never queried", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { platform: "TIKTOK", platformUserId: "" },
    ]);
    await expect(hasRecycleTaintedSocials(USER_ID)).resolves.toBe(false);
    expect(prismaMock.socialAccountFingerprint.findMany).not.toHaveBeenCalled();
  });

  it("SOFT-DISCONNECT CANNOT LAUNDER: the account query has NO disconnectedAt filter", async () => {
    await hasRecycleTaintedSocials(USER_ID);
    expect(prismaMock.connectedAccount.findMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      select: { platform: true, platformUserId: true },
    });
  });

  it("socials fingerprinted to THEMSELVES → false (legit previously-trialed dual account)", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { platform: "TIKTOK", platformUserId: "soc-1" },
      { platform: "INSTAGRAM", platformUserId: "soc-2" },
    ]);
    prismaMock.socialAccountFingerprint.findMany.mockResolvedValue([
      { firstUserId: USER_ID },
      { firstUserId: USER_ID },
    ]);
    await expect(hasRecycleTaintedSocials(USER_ID)).resolves.toBe(false);
    // No foreign fingerprints → the original-owner lookup never runs.
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it("no fingerprints recorded at all → false", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { platform: "TIKTOK", platformUserId: "soc-1" },
    ]);
    prismaMock.socialAccountFingerprint.findMany.mockResolvedValue([]);
    await expect(hasRecycleTaintedSocials(USER_ID)).resolves.toBe(false);
  });

  it("foreign fingerprint + NON-paying original → TRUE (the rail acted / would act)", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { platform: "TIKTOK", platformUserId: "soc-1" },
    ]);
    prismaMock.socialAccountFingerprint.findMany.mockResolvedValue([
      { firstUserId: "u-other" },
    ]);
    prismaMock.user.findMany.mockResolvedValue([
      { id: "u-other", stripeSubscriptionId: null },
    ]);
    await expect(hasRecycleTaintedSocials(USER_ID)).resolves.toBe(true);
  });

  it("foreign fingerprint + DELETED original (absent row) → TRUE (same as the rail)", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { platform: "TIKTOK", platformUserId: "soc-1" },
    ]);
    prismaMock.socialAccountFingerprint.findMany.mockResolvedValue([
      { firstUserId: "u-gone" },
    ]);
    prismaMock.user.findMany.mockResolvedValue([]);
    await expect(hasRecycleTaintedSocials(USER_ID)).resolves.toBe(true);
  });

  it("foreign fingerprint but original IS a real sub_ payer → false (legit transfer)", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { platform: "TIKTOK", platformUserId: "soc-1" },
    ]);
    prismaMock.socialAccountFingerprint.findMany.mockResolvedValue([
      { firstUserId: "u-payer" },
    ]);
    prismaMock.user.findMany.mockResolvedValue([
      { id: "u-payer", stripeSubscriptionId: "sub_abc123" },
    ]);
    await expect(hasRecycleTaintedSocials(USER_ID)).resolves.toBe(false);
  });

  it("a sentinel (non-sub_) id on the original does NOT count as paying → TRUE", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { platform: "TIKTOK", platformUserId: "soc-1" },
    ]);
    prismaMock.socialAccountFingerprint.findMany.mockResolvedValue([
      { firstUserId: "u-comped" },
    ]);
    prismaMock.user.findMany.mockResolvedValue([
      { id: "u-comped", stripeSubscriptionId: "admin-override" },
    ]);
    await expect(hasRecycleTaintedSocials(USER_ID)).resolves.toBe(true);
  });

  it("mixed roster: one self + one paying-foreign + one non-paying-foreign → TRUE", async () => {
    prismaMock.connectedAccount.findMany.mockResolvedValue([
      { platform: "TIKTOK", platformUserId: "soc-1" },
      { platform: "INSTAGRAM", platformUserId: "soc-2" },
      { platform: "YOUTUBE", platformUserId: "soc-3" },
    ]);
    prismaMock.socialAccountFingerprint.findMany.mockResolvedValue([
      { firstUserId: USER_ID },
      { firstUserId: "u-payer" },
      { firstUserId: "u-farmer" },
    ]);
    prismaMock.user.findMany.mockResolvedValue([
      { id: "u-payer", stripeSubscriptionId: "sub_abc123" },
      { id: "u-farmer", stripeSubscriptionId: null },
    ]);
    await expect(hasRecycleTaintedSocials(USER_ID)).resolves.toBe(true);
  });
});
