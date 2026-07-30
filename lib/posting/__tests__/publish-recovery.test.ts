/**
 * Tests for lib/posting/publish-recovery.ts — the two stuck-PUBLISHING
 * recovery-sweep paths (extracted from worker/index.ts for testability; see
 * that module's docblock). These are recovery-sweep paths #4 and #5 of the
 * five failure-recording paths in the codebase (health-sweep #40 follow-up):
 * before this fix, NEITHER stamped needsReauthAt on a hard-credential
 * failure nor cleared it on a confirmed-live recovery, so an account that
 * failed on essentially every post via these paths stayed invisible to the
 * creator.
 *
 * stampNeedsReauthIfHardFailure / clearNeedsReauth run for REAL here
 * (against the mocked prisma below), not as spies, so these tests exercise
 * the actual classification + first-detection-wins + no-op-when-healthy
 * logic, not just "was the function called".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetPostForMePublishStatus = vi.fn();
vi.mock("@/lib/providers/post-for-me", () => ({
  getPostForMePublishStatus: (...a: unknown[]) =>
    mockGetPostForMePublishStatus(...a),
}));

const store = vi.hoisted(() => ({
  // keyed by PostTarget id
  targets: new Map<string, any>(),
  // keyed by ConnectedAccount id
  accounts: new Map<string, any>(),
  // ERROR/INFO PostLog rows, in write order (findFirst below treats the LAST
  // matching entry as "most recent", mirroring `orderBy: { createdAt: "desc" }`)
  postLogs: [] as Array<{ scheduledPostId: string; level: string; message: string }>,
  // What recoverStuckPublishingTargetsWithoutProviderId's OWN internal
  // `postTarget.findMany` should return — shaped exactly like its `select`.
  stuckNullProviderTargets: [] as Array<{
    id: string;
    scheduledPostId: string;
    connectedAccount: { id: string; platform: string; username: string };
    scheduledPost: { _count: { targets: number } };
  }>,
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    postTarget: {
      updateMany: async ({ where, data }: any) => {
        const t = store.targets.get(where.id);
        if (!t) return { count: 0 };
        if (where.status !== undefined && t.status !== where.status) {
          return { count: 0 };
        }
        if ("providerPostId" in where && where.providerPostId === null) {
          if (t.providerPostId != null) return { count: 0 };
        }
        Object.assign(t, data);
        return { count: 1 };
      },
      // Backs recoverStuckPublishingTargetsWithoutProviderId's own scan query.
      findMany: async () => store.stuckNullProviderTargets,
    },
    postLog: {
      create: async ({ data }: any) => {
        store.postLogs.push({
          scheduledPostId: data.scheduledPostId,
          level: data.level,
          message: data.message,
        });
        return {};
      },
      findFirst: async ({ where }: any) => {
        const matches = store.postLogs.filter(
          (l) =>
            l.scheduledPostId === where.scheduledPostId &&
            (where.level === undefined || l.level === where.level),
        );
        return matches.length > 0 ? matches[matches.length - 1] : null;
      },
    },
    connectedAccount: {
      // Backs stampNeedsReauthIfHardFailure / clearNeedsReauth for real — see
      // module docblock above.
      updateMany: async ({ where, data }: any) => {
        const acc = store.accounts.get(where.id);
        if (!acc) return { count: 0 };
        if (data.needsReauthAt === null) {
          if (acc.needsReauthAt == null) return { count: 0 };
          acc.needsReauthAt = null;
          return { count: 1 };
        }
        if (acc.needsReauthAt != null) return { count: 0 };
        acc.needsReauthAt = data.needsReauthAt;
        return { count: 1 };
      },
    },
  };
  return { prisma };
});

import {
  recoverStuckPublishingTarget,
  recoverStuckPublishingTargetsWithoutProviderId,
} from "@/lib/posting/publish-recovery";

beforeEach(() => {
  vi.clearAllMocks();
  store.targets = new Map();
  store.accounts = new Map();
  store.postLogs = [];
  store.stuckNullProviderTargets = [];
});

describe("recoverStuckPublishingTarget (path #4 — PFM-confirmed outcome)", () => {
  function seed(overrides: { needsReauthAt?: Date | null } = {}) {
    store.targets.set("pt_1", {
      id: "pt_1",
      status: "PUBLISHING",
      providerPostId: "sp_pfm_1",
    });
    store.accounts.set("acc_1", {
      id: "acc_1",
      needsReauthAt: overrides.needsReauthAt ?? null,
    });
  }

  const baseArgs = {
    id: "pt_1",
    providerPostId: "sp_pfm_1",
    providerAccountId: null,
    connectedAccountId: "acc_1",
    scheduledPostId: "sp_1",
    platform: "TIKTOK",
    username: "alice",
  };

  it('clears needsReauthAt when PFM confirms the post is published (was previously flagged)', async () => {
    seed({ needsReauthAt: new Date("2026-07-01T00:00:00.000Z") });
    mockGetPostForMePublishStatus.mockResolvedValue({
      status: "published",
      platformPostId: "tt_live",
    });

    const outcome = await recoverStuckPublishingTarget(baseArgs);

    expect(outcome).toBe("published");
    expect(store.targets.get("pt_1")?.status).toBe("PUBLISHED");
    expect(store.accounts.get("acc_1")?.needsReauthAt).toBeNull();
  });

  const HARD_FAMILIES: Array<[string, string]> = [
    [
      "TikTok dead refresh token (verbatim production string)",
      "Refresh token is invalid or expired.",
    ],
  ];

  it.each(HARD_FAMILIES)(
    "stamps needsReauthAt when PFM reports failure with a hard-credential shape: %s",
    async (_label, pfmError) => {
      seed();
      mockGetPostForMePublishStatus.mockResolvedValue({
        status: "failed",
        error: pfmError,
      });

      const outcome = await recoverStuckPublishingTarget(baseArgs);

      expect(outcome).toBe("failed");
      expect(store.targets.get("pt_1")?.status).toBe("FAILED");
      expect(store.accounts.get("acc_1")?.needsReauthAt).toBeInstanceOf(Date);
    },
  );

  it("does NOT stamp needsReauthAt for the transient never-granted-Page-permission shape reported by PFM (reclassified 2026-07-29 — no longer a hard credential failure)", async () => {
    seed();
    mockGetPostForMePublishStatus.mockResolvedValue({
      status: "failed",
      error:
        "Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)",
    });

    const outcome = await recoverStuckPublishingTarget(baseArgs);

    expect(outcome).toBe("failed");
    expect(store.targets.get("pt_1")?.status).toBe("FAILED");
    expect(store.accounts.get("acc_1")?.needsReauthAt).toBeNull();
  });

  it("does NOT stamp needsReauthAt for a TikTok active-creator cap failure reported by PFM", async () => {
    seed();
    mockGetPostForMePublishStatus.mockResolvedValue({
      status: "failed",
      error: "reached_active_user_cap: too many posts in 24h",
    });

    const outcome = await recoverStuckPublishingTarget(baseArgs);

    expect(outcome).toBe("failed");
    expect(store.accounts.get("acc_1")?.needsReauthAt).toBeNull();
  });

  it("does NOT stamp needsReauthAt for a transient/generic failure reported by PFM", async () => {
    seed();
    mockGetPostForMePublishStatus.mockResolvedValue({
      status: "failed",
      error: "HTTP 502 err:frontline:upstream:bad_gateway",
    });

    const outcome = await recoverStuckPublishingTarget(baseArgs);

    expect(outcome).toBe("failed");
    expect(store.accounts.get("acc_1")?.needsReauthAt).toBeNull();
  });

  it('leaves the target alone ("pending") without touching needsReauthAt', async () => {
    seed();
    mockGetPostForMePublishStatus.mockResolvedValue({ status: "pending" });

    const outcome = await recoverStuckPublishingTarget(baseArgs);

    expect(outcome).toBe("pending");
    expect(store.targets.get("pt_1")?.status).toBe("PUBLISHING");
    expect(store.accounts.get("acc_1")?.needsReauthAt).toBeNull();
  });
});

describe("recoverStuckPublishingTargetsWithoutProviderId (path #5 — no providerPostId, always FAILED)", () => {
  // `targetCount` mirrors scheduledPost._count.targets — the fan-out of
  // PostTarget rows for this ScheduledPost (one per connected account).
  // Defaults to 1 (the single-target/single-account case) unless a test
  // overrides it to exercise the multi-target attribution guard.
  function seedStuckTarget(targetCount = 1) {
    store.targets.set("pt_2", {
      id: "pt_2",
      status: "PUBLISHING",
      providerPostId: null,
    });
    store.stuckNullProviderTargets = [
      {
        id: "pt_2",
        scheduledPostId: "sp_2",
        connectedAccount: { id: "acc_2", platform: "FACEBOOK", username: "bob" },
        scheduledPost: { _count: { targets: targetCount } },
      },
    ];
    store.accounts.set("acc_2", { id: "acc_2", needsReauthAt: null });
  }

  it("marks the target FAILED and does NOT stamp when there is no prior ERROR PostLog to classify", async () => {
    seedStuckTarget();

    const touched = await recoverStuckPublishingTargetsWithoutProviderId();

    expect(touched.has("sp_2")).toBe(true);
    expect(store.targets.get("pt_2")?.status).toBe("FAILED");
    expect(store.accounts.get("acc_2")?.needsReauthAt).toBeNull();
    // Still writes its own synthetic recovery ERROR log.
    const own = store.postLogs.find((l) =>
      /worker likely crashed before posting/.test(l.message),
    );
    expect(own).toBeDefined();
  });

  it("stamps needsReauthAt from a PRIOR real ERROR PostLog on the same post carrying a hard-credential shape", async () => {
    seedStuckTarget();
    // A real provider failure was logged on an earlier attempt for this SAME
    // scheduledPostId (e.g. a manual retry that crashed again before
    // confirming a post) — this is the only signal path #5 has, since the
    // crash itself carries no provider error text.
    store.postLogs.push({
      scheduledPostId: "sp_2",
      level: "ERROR",
      message: "Refresh token is invalid or expired.",
    });

    await recoverStuckPublishingTargetsWithoutProviderId();

    expect(store.accounts.get("acc_2")?.needsReauthAt).toBeInstanceOf(Date);
  });

  it("does NOT stamp when the prior ERROR PostLog is a transient/non-hard shape", async () => {
    seedStuckTarget();
    store.postLogs.push({
      scheduledPostId: "sp_2",
      level: "ERROR",
      message: "HTTP 502 err:frontline:upstream:bad_gateway",
    });

    await recoverStuckPublishingTargetsWithoutProviderId();

    expect(store.accounts.get("acc_2")?.needsReauthAt).toBeNull();
  });

  it("classifies the MOST RECENT prior ERROR log, not an older unrelated one", async () => {
    seedStuckTarget();
    store.postLogs.push(
      {
        scheduledPostId: "sp_2",
        level: "ERROR",
        message: "HTTP 502 err:frontline:upstream:bad_gateway",
      },
      {
        scheduledPostId: "sp_2",
        level: "ERROR",
        message: "Refresh token is invalid or expired.",
      },
    );

    await recoverStuckPublishingTargetsWithoutProviderId();

    expect(store.accounts.get("acc_2")?.needsReauthAt).toBeInstanceOf(Date);
  });

  it("still stamps on a SINGLE-target post (unambiguous attribution) — companion to the multi-target guard below", async () => {
    seedStuckTarget(1);
    store.postLogs.push({
      scheduledPostId: "sp_2",
      level: "ERROR",
      message: "Refresh token is invalid or expired.",
    });

    await recoverStuckPublishingTargetsWithoutProviderId();

    expect(store.accounts.get("acc_2")?.needsReauthAt).toBeInstanceOf(Date);
  });

  it("does NOT stamp on a MULTI-target post — PostLog has no account discriminator, so a DIFFERENT target's hard-credential error on the same post must never be attributed to this (healthy) account", async () => {
    // Post P has two targets: Instagram account A (dead token, logs a hard-
    // credential ERROR) and TikTok account B (healthy — acc_2 here) whose
    // target independently gets stuck PUBLISHING with no providerPostId from
    // an unrelated worker crash. "Most recent ERROR on post P" belongs to A,
    // not B — stamping B would hard-block a perfectly healthy account's
    // future retries via retryPublishTarget's terminal precheck.
    seedStuckTarget(2);
    store.postLogs.push({
      scheduledPostId: "sp_2",
      level: "ERROR",
      message: "Refresh token is invalid or expired.", // belongs to account A, not acc_2
    });

    const touched = await recoverStuckPublishingTargetsWithoutProviderId();

    // The stuck target (account B / acc_2) still resolves FAILED either way —
    // only the needsReauthAt attribution is suppressed.
    expect(touched.has("sp_2")).toBe(true);
    expect(store.targets.get("pt_2")?.status).toBe("FAILED");
    expect(store.accounts.get("acc_2")?.needsReauthAt).toBeNull();
  });
});
