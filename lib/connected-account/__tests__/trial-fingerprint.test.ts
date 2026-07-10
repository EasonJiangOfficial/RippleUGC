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

interface FpTestFolder {
  id: string;
  userId: string;
  isActive: boolean;
  folderId: string;
  rawFolderId: string | null;
  readyFolderId: string | null;
}
const { prismaMock, folderStore } = vi.hoisted(() => {
  const store = { rows: [] as FpTestFolder[] };
  const userUpdate = vi.fn();
  // The recycle path now runs the plan write + the ULTRA drive-folder backfill
  // in one interactive transaction. tx.user.update IS the same spy as
  // prismaMock.user.update, so existing assertions on the FREE write are
  // unchanged; the folder store is where-HONORING so a backfill is real.
  const mock = {
    socialAccountFingerprint: { findUnique: vi.fn(), create: vi.fn() },
    user: { findUnique: vi.fn(), update: userUpdate },
    $transaction: async (
      cb: (tx: {
        user: { update: (a: unknown) => unknown };
        driveWatchFolder: {
          findMany: (args: {
            where: {
              userId: string;
              isActive: boolean;
              rawFolderId: null;
              readyFolderId: null;
            };
            select: { id: true; folderId: true };
          }) => Promise<Array<{ id: string; folderId: string }>>;
          update: (args: {
            where: { id: string };
            data: { rawFolderId: string };
          }) => Promise<unknown>;
        };
      }) => Promise<unknown>,
    ) =>
      cb({
        user: { update: (a: unknown) => userUpdate(a) },
        driveWatchFolder: {
          async findMany(args) {
            const { userId, isActive, rawFolderId, readyFolderId } = args.where;
            return store.rows
              .filter(
                (r) =>
                  r.userId === userId &&
                  r.isActive === isActive &&
                  r.rawFolderId === rawFolderId &&
                  r.readyFolderId === readyFolderId,
              )
              .map((r) => ({ id: r.id, folderId: r.folderId }));
          },
          async update(args) {
            const idx = store.rows.findIndex((r) => r.id === args.where.id);
            store.rows[idx] = {
              ...store.rows[idx],
              rawFolderId: args.data.rawFolderId,
            };
            return store.rows[idx];
          },
        },
      }),
  };
  return { prismaMock: mock, folderStore: store };
});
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
  folderStore.rows = [];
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

  it("recycle-dropping an ULTRA connecting user backfills their legacy drive folder", async () => {
    // Different-user recycle (original not paying) → drop to FREE. The
    // connecting user is currently ULTRA, so this is an ULTRA→FREE transition
    // and the fail-closed drive backfill must run in the same transaction.
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({
      firstUserId: "u-old",
    });
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ stripeSubscriptionId: null }) // original owner
      .mockResolvedValueOnce({ plan: "ULTRA" }); // connecting user's plan
    folderStore.rows = [
      {
        id: "f-legacy",
        userId: "u-new",
        isActive: true,
        folderId: "raw-inbox",
        rawFolderId: null,
        readyFolderId: null,
      },
    ];

    const res = await recordFingerprintAndEnforce(args);

    expect(res.recycled).toBe(true);
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: "u-new" },
      data: { plan: "FREE", trialEndsAt: null, trialDecisionMade: true },
    });
    expect(folderStore.rows[0].rawFolderId).toBe("raw-inbox");
  });
});
