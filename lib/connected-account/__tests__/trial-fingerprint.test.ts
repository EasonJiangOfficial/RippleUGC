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

// The ULTRA exemption raises an operator alert instead of dropping the creator.
// Mock recordAlert so we can assert it fires without the real alert machinery
// (prisma raw SQL, throttle/redact) running in a unit test.
const mockRecordAlert = vi.fn();
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
}));

import { recordFingerprintAndEnforce } from "../trial-fingerprint";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

import {
  ENTITLED_PLAN_FIELDS,
  FREE_PLAN_FIELDS,
  lapsedManagedCreator,
} from "@/lib/va/__tests__/fixtures/managed-fulfilment";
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
      // M4: the revoke ALSO burns the creator-trial one-shot marker.
      data: {
        plan: "FREE",
        trialEndsAt: null,
        trialDecisionMade: true,
        creatorTrialGrantedAt: expect.any(Date),
      },
    });
  });

  it("M4: the recycle revoke BURNS the creator-trial one-shot marker (no enable-creator re-grant)", async () => {
    // Without stamping creatorTrialGrantedAt, a revoked account is left exactly
    // effective-FREE + null-marker, so POST /api/user/enable-creator would grant
    // a fresh 7-day MAX trial on the very socials just revoked — repeatable per
    // throwaway account. The revoke must burn the marker so the grant is dead.
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({ firstUserId: "u-old" });
    prismaMock.user.findUnique.mockResolvedValue({ stripeSubscriptionId: null });
    const res = await recordFingerprintAndEnforce(args);
    expect(res.recycled).toBe(true);
    const call = prismaMock.user.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    // The granted trial (if any) is killed AND the one-shot marker is burned.
    expect(call.data.trialEndsAt).toBeNull();
    expect(call.data.creatorTrialGrantedAt).toBeInstanceOf(Date);
    expect(call.data.plan).toBe("FREE");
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

  it("REGRESSION: a ROSTERED connecting user is NOT recycled — no write, alert raised, recycled=false", async () => {
    // Recycle candidate (different user, original not paying) BUT the connecting
    // account is a staff-managed creator. Owner directive 2026-07-10: a managed
    // comp may be downgraded ONLY from the admin side. Before the fix this
    // dropped the creator to FREE (revoking their trial) purely for connecting a
    // social account. After: the drop is suppressed, an operator alert preserves
    // the abuse signal, and the plan is left untouched.
    //
    // ⚠️ Spec Q17 re-keyed the exemption from `plan === "ULTRA"` to roster
    // MEMBERSHIP. That is the SAME population, expressed correctly: the reason
    // to spare the row was always "a VA is fulfilling for this creator, so only
    // an operator may change their standing", never the billing tier.
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({
      firstUserId: "u-old",
    });
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ stripeSubscriptionId: null }) // original owner
      .mockResolvedValueOnce({
        managedByVa: { id: "va-assignment-1" },
        ...ENTITLED_PLAN_FIELDS,
      }); // connecting user — ON the roster, entitlement live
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

    // Truthful "no recycle" so the OAuth caller treats the connect as a clean
    // success (no trial_recycled notice, no trial revoked, no half-state).
    expect(res.recycled).toBe(false);
    // NOTHING mutated: no plan write, no folder backfill.
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(folderStore.rows[0].rawFolderId).toBeNull();
    // The abuse signal is preserved as an operator-facing alert, entity-scoped
    // to the creator so repeat reconnects dedupe.
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        source: ALERT_SOURCES.INTERNAL_TRIAL_RECYCLE,
        code: ALERT_CODES.ULTRA_TRIAL_RECYCLE_BLOCKED,
        entityType: "User",
        entityId: "u-new",
      }),
    );
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "a LAPSED-TRIAL rostered
  // creator no longer earns the managed exemption", which asserted a past
  // `trialEndsAt` (row still MAX) lost the exemption. Owner ruling: the
  // trial ends on 5 posted videos, not a date — and the entitlement half
  // (`hasManagedFulfilmentEntitlement`) never sees the post count (see
  // lib/va/__tests__/managed-fulfilment-entitlement.test.ts's REGRESSION
  // test), so once the trial clock reads inactive it falls straight through
  // to the raw `plan` column, still "MAX" here. A merely PAST trial date
  // therefore STILL earns the exemption. See the sibling test right below
  // for the shape that actually loses it.
  it("a rostered creator with a PAST trial date STILL earns the managed exemption (a date ends nothing)", async () => {
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({
      firstUserId: "u-old",
    });
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ stripeSubscriptionId: null }) // original owner
      .mockResolvedValueOnce(lapsedManagedCreator()); // connecting — rostered, past trial date

    const res = await recordFingerprintAndEnforce(args);

    // Still exempted → the recycle path is suppressed.
    expect(res.recycled).toBe(false);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.ULTRA_TRIAL_RECYCLE_BLOCKED,
      }),
    );
    // ROW PRESERVATION: no roster teardown is even reachable from here.
    expect("vaAssignment" in prismaMock).toBe(false);
  });

  it("a GENUINELY FINISHED trial (decided, stored FREE) rostered creator no longer earns the managed exemption", async () => {
    // The shape that actually loses the exemption now: not a past date, but a
    // real decision — `plan: "FREE", trialDecisionMade: true`.
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({
      firstUserId: "u-old",
    });
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ stripeSubscriptionId: null }) // original owner
      .mockResolvedValueOnce({
        managedByVa: { id: "va-assignment-1" },
        ...FREE_PLAN_FIELDS,
      }); // connecting — rostered, decided/FREE

    const res = await recordFingerprintAndEnforce(args);

    // Not exempted → the ordinary recycle path runs.
    expect(res.recycled).toBe(true);
    // The suppression alert is the exemption's signature; it must NOT fire.
    expect(mockRecordAlert).not.toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.ULTRA_TRIAL_RECYCLE_BLOCKED,
      }),
    );
    // ROW PRESERVATION: no roster teardown is even reachable from here.
    expect("vaAssignment" in prismaMock).toBe(false);
  });

  it("STATE HYGIENE: the demotion CLEARS a non-real grant sentinel in the same write", async () => {
    // A permanently-placed dual account (plan MAX + 'dual-account-max') that
    // later trips the rail must not be left as {FREE + sentinel} — that dead-end
    // shape read as "already at MAX-or-better" to the placement decision while
    // effectivePlan resolved FREE, with no self-serve path back.
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({ firstUserId: "u-old" });
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ stripeSubscriptionId: null }) // original owner
      .mockResolvedValueOnce({
        plan: "MAX",
        stripeSubscriptionId: "dual-account-max",
      }); // connecting user
    const res = await recordFingerprintAndEnforce(args);
    expect(res.recycled).toBe(true);
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: "u-new" },
      data: {
        plan: "FREE",
        trialEndsAt: null,
        trialDecisionMade: true,
        creatorTrialGrantedAt: expect.any(Date),
        stripeSubscriptionId: null,
      },
    });
  });

  it("STATE HYGIENE: the admin-override sentinel is cleared the same way", async () => {
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({ firstUserId: "u-old" });
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ stripeSubscriptionId: null })
      .mockResolvedValueOnce({
        plan: "FREE",
        stripeSubscriptionId: "admin-override",
      });
    await recordFingerprintAndEnforce(args);
    const call = prismaMock.user.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(call.data.stripeSubscriptionId).toBeNull();
  });

  it("STATE HYGIENE: a REAL sub_ id is NEVER cleared by the demotion", async () => {
    // A paying subscriber's anchor belongs to Stripe (syncPlanFromStripe), not
    // to this rail — the demotion write must not carry the key at all.
    prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({ firstUserId: "u-old" });
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ stripeSubscriptionId: null }) // original owner
      .mockResolvedValueOnce({
        plan: "PRO",
        stripeSubscriptionId: "sub_realPayer123",
      }); // connecting user
    const res = await recordFingerprintAndEnforce(args);
    expect(res.recycled).toBe(true);
    const call = prismaMock.user.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(call.data).not.toHaveProperty("stripeSubscriptionId");
    expect(call.data.plan).toBe("FREE");
  });

  it.each(["FREE", "PRO", "MAX"] as const)(
    "an UNROSTERED %s connecting user is STILL recycled to FREE, no alert",
    async (connectingPlan) => {
      // Non-regression: the roster exemption must not leak to ordinary paying
      // creators — an unrostered FREE/PRO/MAX account recycling a non-paying
      // original is still dropped to FREE exactly as before, with no alert.
      // MAX is included deliberately: it is the tier ULTRA folded into, so a
      // plan-keyed exemption would have silently spared 140 production rows.
      prismaMock.socialAccountFingerprint.findUnique.mockResolvedValue({
        firstUserId: "u-old",
      });
      prismaMock.user.findUnique
        .mockResolvedValueOnce({ stripeSubscriptionId: null }) // original owner
        .mockResolvedValueOnce({ plan: connectingPlan, managedByVa: null }); // connecting user

      const res = await recordFingerprintAndEnforce(args);

      expect(res.recycled).toBe(true);
      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: "u-new" },
        // M4: the revoke ALSO burns the creator-trial one-shot marker.
        data: {
          plan: "FREE",
          trialEndsAt: null,
          trialDecisionMade: true,
          creatorTrialGrantedAt: expect.any(Date),
        },
      });
      expect(mockRecordAlert).not.toHaveBeenCalled();
    },
  );
});
