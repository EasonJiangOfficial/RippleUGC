import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    socialAccountFingerprint: { upsert: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
// Inline literal — vi.mock factories are hoisted above any const declaration.
vi.mock("@/lib/stripe", () => ({ TRIAL_DURATION_MS: 7 * 24 * 60 * 60 * 1000 }));
const TRIAL_MS = 7 * 24 * 60 * 60 * 1000;

import { restoreTrialAndClearFingerprints } from "@/lib/connected-account/trial-restore";

const NOW = new Date("2026-06-19T00:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.user.findUnique.mockResolvedValue({
    id: "u1",
    connectedAccounts: [
      { platform: "TIKTOK", platformUserId: "tt1" },
      { platform: "INSTAGRAM", platformUserId: "ig1" },
      { platform: "YOUTUBE", platformUserId: "" }, // skipped — no platformUserId
    ],
  });
  prismaMock.user.update.mockResolvedValue({});
  prismaMock.socialAccountFingerprint.upsert.mockResolvedValue({});
});

describe("restoreTrialAndClearFingerprints (admin trial-recycle override)", () => {
  it("restores an active MAX trial (plan MAX, future trialEndsAt, not decided)", async () => {
    await restoreTrialAndClearFingerprints("u1", NOW);
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: {
        plan: "MAX",
        trialEndsAt: new Date(NOW.getTime() + TRIAL_MS),
        trialDecisionMade: false,
      },
    });
  });

  it("re-points each connected social fingerprint to this user (skips blank ids)", async () => {
    const res = await restoreTrialAndClearFingerprints("u1", NOW);
    expect(res.fingerprintsRepointed).toBe(2);
    expect(prismaMock.socialAccountFingerprint.upsert).toHaveBeenCalledTimes(2);
    expect(prismaMock.socialAccountFingerprint.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          platform_platformUserId: { platform: "TIKTOK", platformUserId: "tt1" },
        },
        update: { firstUserId: "u1" },
        create: { platform: "TIKTOK", platformUserId: "tt1", firstUserId: "u1" },
      }),
    );
  });

  it("throws when the user does not exist", async () => {
    prismaMock.user.findUnique.mockResolvedValueOnce(null);
    await expect(
      restoreTrialAndClearFingerprints("missing"),
    ).rejects.toThrow(/not found/i);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });
});
