import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, grantTrialCredits } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    socialAccountFingerprint: { upsert: vi.fn() },
    // Tripwires: a restored trial writes NO credit row (2026-10-23).
    creditAccount: { create: vi.fn(), upsert: vi.fn(), findUnique: vi.fn() },
    creditLedgerEntry: { create: vi.fn(), upsert: vi.fn() },
    $transaction: vi.fn(),
  },
  grantTrialCredits: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/credits", () => ({ grantTrialCredits }));
// Inline literal — vi.mock factories are hoisted above any const declaration.
vi.mock("@/lib/stripe", () => ({ TRIAL_DURATION_MS: 7 * 24 * 60 * 60 * 1000 }));
const TRIAL_MS = 7 * 24 * 60 * 60 * 1000;

import { restoreTrialAndClearFingerprints } from "@/lib/connected-account/trial-restore";

const NOW = new Date("2026-06-19T00:00:00.000Z");

// The two "real" connected accounts plus one blank-id account that must be
// skipped by the :56 guard (count must reflect only real re-points).
const CONNECTED = [
  { platform: "TIKTOK", platformUserId: "tt1" },
  { platform: "INSTAGRAM", platformUserId: "ig1" },
  { platform: "YOUTUBE", platformUserId: "" }, // skipped — no platformUserId
];

// A findUnique row. Default is the EXACT shape the recycle guard leaves behind:
// plan=FREE, trialEndsAt=null, trialDecisionMade=true. `plan` is the only field
// the function reads, but we keep the fixture honest to the guard-drop shape.
function guardDroppedUser(
  overrides: {
    plan?: string;
    connectedAccounts?: Array<{ platform: string; platformUserId: string }>;
  } = {},
) {
  return {
    id: "u1",
    plan: overrides.plan ?? "FREE",
    trialEndsAt: null,
    trialDecisionMade: true,
    connectedAccounts: overrides.connectedAccounts ?? CONNECTED,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.user.findUnique.mockResolvedValue(guardDroppedUser());
  prismaMock.user.update.mockResolvedValue({});
  prismaMock.socialAccountFingerprint.upsert.mockResolvedValue({});
});

describe("restoreTrialAndClearFingerprints (admin trial-recycle override)", () => {
  it("restores an active MAX trial (plan MAX, future trialEndsAt, not decided)", async () => {
    const res = await restoreTrialAndClearFingerprints("u1", NOW);
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: {
        plan: "MAX",
        trialEndsAt: new Date(NOW.getTime() + TRIAL_MS),
        trialDecisionMade: false,
      },
    });
    // The trialEndsAt is the exact fixed-now arithmetic, and the result flags
    // that the plan write ran.
    expect(res).toEqual({ fingerprintsRepointed: 2, trialRestored: true });
  });

  it("PRESERVES the creator-trial one-shot marker — restore NEVER writes/resets creatorTrialGrantedAt", async () => {
    // M4 makes the recycle revoke BURN creatorTrialGrantedAt. The admin false-
    // positive heal restores the MAX trial DIRECTLY (below) but must NOT re-arm
    // the enable-creator one-shot — auto-resetting a one-shot marker is exactly
    // the re-arm the directive forbids, and mirrors this module's own "re-point,
    // don't delete fingerprints — protection stays intact" philosophy. So the
    // plan/trial write touches ONLY plan/trialEndsAt/trialDecisionMade.
    await restoreTrialAndClearFingerprints("u1", NOW);
    const call = prismaMock.user.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(call.data).not.toHaveProperty("creatorTrialGrantedAt");
    expect(Object.keys(call.data).sort()).toEqual(
      ["plan", "trialDecisionMade", "trialEndsAt"].sort(),
    );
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

  // ─── The plan-clobber guard (post-#756: ULTRA is admin-only-downgrade) ──────

  it("REGRESSION: ULTRA user — plan/trial write is SKIPPED entirely, fingerprints still re-pointed", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      guardDroppedUser({ plan: "ULTRA" }),
    );
    const res = await restoreTrialAndClearFingerprints("u1", NOW);
    // No silent ULTRA→MAX downgrade: prisma.user.update must never be reached.
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    // Fingerprint re-pointing is plan-independent and still runs (2 real ids).
    expect(prismaMock.socialAccountFingerprint.upsert).toHaveBeenCalledTimes(2);
    expect(res).toEqual({ fingerprintsRepointed: 2, trialRestored: false });
  });

  it("REGRESSION: PRO subscriber — plan/trial write is SKIPPED, fingerprints still re-pointed", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      guardDroppedUser({ plan: "PRO" }),
    );
    const res = await restoreTrialAndClearFingerprints("u1", NOW);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(prismaMock.socialAccountFingerprint.upsert).toHaveBeenCalledTimes(2);
    expect(res).toEqual({ fingerprintsRepointed: 2, trialRestored: false });
  });

  it("REGRESSION: MAX subscriber — plan/trial write is SKIPPED (no Stripe desync), fingerprints still re-pointed", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      guardDroppedUser({ plan: "MAX" }),
    );
    const res = await restoreTrialAndClearFingerprints("u1", NOW);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(prismaMock.socialAccountFingerprint.upsert).toHaveBeenCalledTimes(2);
    expect(res).toEqual({ fingerprintsRepointed: 2, trialRestored: false });
  });

  // SPEC CHANGED 2026-10-23 (owner: "Don't offer any credits."): the restore
  // used to fund the trial through grantTrialCredits. It now writes 0 GRANT rows.
  it("writes no credit GRANT when it restores a trial", async () => {
    const res = await restoreTrialAndClearFingerprints("u1", NOW);
    expect(res.trialRestored).toBe(true);
    expect(grantTrialCredits).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.creditAccount.create).not.toHaveBeenCalled();
    expect(prismaMock.creditAccount.upsert).not.toHaveBeenCalled();
    expect(prismaMock.creditLedgerEntry.create).not.toHaveBeenCalled();
    expect(prismaMock.creditLedgerEntry.upsert).not.toHaveBeenCalled();
  });

  it("FREE user with zero connected accounts — trial still restored, 0 re-points", async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      guardDroppedUser({ plan: "FREE", connectedAccounts: [] }),
    );
    const res = await restoreTrialAndClearFingerprints("u1", NOW);
    expect(prismaMock.user.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.socialAccountFingerprint.upsert).not.toHaveBeenCalled();
    expect(res).toEqual({ fingerprintsRepointed: 0, trialRestored: true });
  });
});
