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
  transport: null as string | null | undefined,
  // keyed by PostTarget id
  targets: new Map<string, any>(),
  // keyed by ConnectedAccount id
  accounts: new Map<string, any>(),
  // ERROR/INFO PostLog rows, in write order (findFirst below treats the LAST
  // matching entry as "most recent", mirroring `orderBy: { createdAt: "desc" }`)
  postLogs: [] as Array<{ scheduledPostId: string; level: string; message: string }>,
  // The PostTarget table the sweep scans, as ROWS rather than canned results.
  // `postTarget.findMany` below applies the sweep's OWN `where` to these — so a
  // sweep whose filter cannot reach a row genuinely returns nothing, which is
  // the whole point of the C2 regression tests (a canned result would pass with
  // the bug still in place).
  rows: [] as Array<{
    id: string;
    status: string;
    providerPostId: string | null;
    updatedAt: Date;
    scheduledPostId: string;
    connectedAccount: {
      id: string;
      platform: string;
      username: string | null;
      providerAccountId?: string | null;
    };
    scheduledPost: {
      publishTransport: string | null;
      status: string;
      updatedAt: Date;
      _count: { targets: number };
    };
  }>,
}));

/**
 * Minimal Prisma `where` evaluator covering exactly the operators these
 * sweeps use. Anything unsupported throws rather than silently matching, so a
 * future filter can't quietly slip past the tests.
 */
function matchesWhere(row: any, where: any): boolean {
  return Object.entries(where ?? {}).every(([key, cond]) => {
    if (key === "scheduledPost") {
      return matchesWhere(row.scheduledPost, cond);
    }
    const value = row[key];
    if (cond === null) return value === null;
    if (cond instanceof Date || typeof cond !== "object") return value === cond;
    return Object.entries(cond as Record<string, any>).every(([op, operand]) => {
      switch (op) {
        case "lt":
          return value != null && value < operand;
        case "gt":
          return value != null && value > operand;
        case "not":
          return operand === null ? value !== null : value !== operand;
        case "in":
          return (operand as unknown[]).includes(value);
        default:
          throw new Error(`unsupported where operator: ${op}`);
      }
    });
  });
}

vi.mock("@/lib/prisma", () => {
  const prisma = {
    scheduledPost: { findUnique: async () => ({ publishTransport: store.transport }) },
    postTarget: {
      updateMany: async ({ where, data }: any) => {
        const t = store.targets.get(where.id);
        if (!t) return { count: 0 };
        if (where.scheduledPost && store.transport !== where.scheduledPost.publishTransport) return { count: 0 };
        if (where.status !== undefined && t.status !== where.status) {
          return { count: 0 };
        }
        if ("providerPostId" in where && where.providerPostId === null) {
          if (t.providerPostId != null) return { count: 0 };
        }
        Object.assign(t, data);
        return { count: 1 };
      },
      // Backs every sweep's scan query by actually APPLYING its `where`.
      findMany: async ({ where, take }: any) => {
        const matched = store.rows.filter((r) => matchesWhere(r, where));
        return typeof take === "number" ? matched.slice(0, take) : matched;
      },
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
  findStuckPublishingTargetsWithProviderId,
  recoverStuckPublishingTarget,
  recoverStuckPublishingTargetsWithoutProviderId,
  recoverScheduledTargetsUnderSettledParent,
  STUCK_PUBLISHING_ESCALATION_MS,
  STUCK_TARGET_QUIET_MS,
  STRANDED_SCHEDULED_TARGET_MS,
} from "@/lib/posting/publish-recovery";

const NOW = new Date("2026-08-02T12:00:00.000Z").getTime();
const ago = (ms: number): Date => new Date(NOW - ms);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

beforeEach(() => {
  vi.clearAllMocks();
  store.transport = null;
  store.targets = new Map();
  store.accounts = new Map();
  store.postLogs = [];
  store.rows = [];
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
    // Freshly stuck — well inside the age-escalation window, so the "pending"
    // branch still means "leave it alone, ask again next tick".
    publishingSince: ago(5 * 60 * 1000),
  };

  it('clears needsReauthAt when PFM confirms the post is published (was previously flagged)', async () => {
    seed({ needsReauthAt: new Date("2026-07-01T00:00:00.000Z") });
    mockGetPostForMePublishStatus.mockResolvedValue({
      status: "published",
      platformPostId: "tt_live",
    });

    const outcome = await recoverStuckPublishingTarget(baseArgs, NOW);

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

      const outcome = await recoverStuckPublishingTarget(baseArgs, NOW);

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

    const outcome = await recoverStuckPublishingTarget(baseArgs, NOW);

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

    const outcome = await recoverStuckPublishingTarget(baseArgs, NOW);

    expect(outcome).toBe("failed");
    expect(store.accounts.get("acc_1")?.needsReauthAt).toBeNull();
  });

  it("does NOT stamp needsReauthAt for a transient/generic failure reported by PFM", async () => {
    seed();
    mockGetPostForMePublishStatus.mockResolvedValue({
      status: "failed",
      error: "HTTP 502 err:frontline:upstream:bad_gateway",
    });

    const outcome = await recoverStuckPublishingTarget(baseArgs, NOW);

    expect(outcome).toBe("failed");
    expect(store.accounts.get("acc_1")?.needsReauthAt).toBeNull();
  });

  it('leaves the target alone ("pending") without touching needsReauthAt', async () => {
    seed();
    mockGetPostForMePublishStatus.mockResolvedValue({ status: "pending" });

    const outcome = await recoverStuckPublishingTarget(baseArgs, NOW);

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
  //
  // `parentUpdatedAt` defaults to 40 DAYS ago: the parent post's updatedAt
  // freezes the moment the recovery path stops being able to settle it (the
  // pending/error exits write nothing, and the settle write touches PostTarget,
  // not the parent), so every genuinely-stuck row ages far past the 24h floor
  // the sweep used to carry. Seeding the realistic value is what makes the C2
  // regression tests below meaningful.
  function seedStuckTarget(targetCount = 1, parentUpdatedAt = ago(40 * DAY)) {
    store.targets.set("pt_2", {
      id: "pt_2",
      status: "PUBLISHING",
      providerPostId: null,
    });
    store.rows = [
      {
        id: "pt_2",
        status: "PUBLISHING",
        providerPostId: null,
        updatedAt: ago(40 * DAY),
        scheduledPostId: "sp_2",
        connectedAccount: {
          id: "acc_2",
          platform: "FACEBOOK",
          username: "bob",
          providerAccountId: null,
        },
        scheduledPost: {
          publishTransport: null,
          status: "PUBLISHING",
          updatedAt: parentUpdatedAt,
          _count: { targets: targetCount },
        },
      },
    ];
    store.accounts.set("acc_2", { id: "acc_2", needsReauthAt: null });
  }

  it("marks the target FAILED and does NOT stamp when there is no prior ERROR PostLog to classify", async () => {
    seedStuckTarget();

    const touched = await recoverStuckPublishingTargetsWithoutProviderId(NOW);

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

    await recoverStuckPublishingTargetsWithoutProviderId(NOW);

    expect(store.accounts.get("acc_2")?.needsReauthAt).toBeInstanceOf(Date);
  });

  it("does NOT stamp when the prior ERROR PostLog is a transient/non-hard shape", async () => {
    seedStuckTarget();
    store.postLogs.push({
      scheduledPostId: "sp_2",
      level: "ERROR",
      message: "HTTP 502 err:frontline:upstream:bad_gateway",
    });

    await recoverStuckPublishingTargetsWithoutProviderId(NOW);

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

    await recoverStuckPublishingTargetsWithoutProviderId(NOW);

    expect(store.accounts.get("acc_2")?.needsReauthAt).toBeInstanceOf(Date);
  });

  it("still stamps on a SINGLE-target post (unambiguous attribution) — companion to the multi-target guard below", async () => {
    seedStuckTarget(1);
    store.postLogs.push({
      scheduledPostId: "sp_2",
      level: "ERROR",
      message: "Refresh token is invalid or expired.",
    });

    await recoverStuckPublishingTargetsWithoutProviderId(NOW);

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

    const touched = await recoverStuckPublishingTargetsWithoutProviderId(NOW);

    // The stuck target (account B / acc_2) still resolves FAILED either way —
    // only the needsReauthAt attribution is suppressed.
    expect(touched.has("sp_2")).toBe(true);
    expect(store.targets.get("pt_2")?.status).toBe("FAILED");
    expect(store.accounts.get("acc_2")?.needsReauthAt).toBeNull();
  });

  // ── Bug C2 ───────────────────────────────────────────────────────────────
  it("still reaches a target whose PARENT has not been written for 40 days (the old `scheduledPost.updatedAt > now-24h` floor made every genuinely-stuck row invisible to its own sweep)", async () => {
    // This is the shape of every stuck row observed in production: the parent's
    // updatedAt froze when the recovery path stopped being able to settle it,
    // so it is far outside any 24h window keyed on the parent.
    seedStuckTarget(1, ago(40 * DAY));

    const touched = await recoverStuckPublishingTargetsWithoutProviderId(NOW);

    expect(touched.has("sp_2")).toBe(true);
    expect(store.targets.get("pt_2")?.status).toBe("FAILED");
  });

  it("still ignores a target whose OWN row was written moments ago (an actively-publishing worker)", async () => {
    seedStuckTarget();
    store.rows[0].updatedAt = ago(30 * 1000);

    const touched = await recoverStuckPublishingTargetsWithoutProviderId(NOW);

    expect(touched.size).toBe(0);
    expect(store.targets.get("pt_2")?.status).toBe("PUBLISHING");
  });
});

// ── Bug C2: the sweep window ────────────────────────────────────────────────
describe("findStuckPublishingTargetsWithProviderId (the PFM-settlement sweep's scan)", () => {
  function row(overrides: Record<string, any> = {}) {
    return {
      id: "pt_9",
      status: "PUBLISHING",
      providerPostId: "sp_pfm_9",
      updatedAt: ago(30 * DAY),
      scheduledPostId: "sp_9",
      connectedAccount: {
        id: "acc_9",
        platform: "TIKTOK",
        username: "carol",
        providerAccountId: null,
      },
      // Frozen the moment recovery stopped being able to settle it — the
      // production shape (all 4 stuck targets were outside the old 24h floor).
      scheduledPost: {
        publishTransport: null,
        status: "PUBLISHING",
        updatedAt: ago(30 * DAY),
        _count: { targets: 1 },
      },
      ...overrides,
    };
  }

  it("finds a target whose parent post has been frozen for 30 days — the row the old 24h lower bound structurally excluded", async () => {
    store.rows = [row()];

    const found = await findStuckPublishingTargetsWithProviderId(NOW);

    expect(found.map((t) => t.id)).toEqual(["pt_9"]);
  });

  it("does not touch a target written inside the quiet window (an actively-polling worker)", async () => {
    store.rows = [row({ updatedAt: new Date(NOW - STUCK_TARGET_QUIET_MS / 2) })];

    expect(await findStuckPublishingTargetsWithProviderId(NOW)).toEqual([]);
  });

  it("uses the TARGET's own clock, not the parent's — target #3 of a long multi-target job is protected even though the parent was written at job start", async () => {
    store.rows = [
      row({
        // Parent written 10min ago (job start), target claimed 20s ago.
        updatedAt: ago(20 * 1000),
        scheduledPost: {
          publishTransport: null,
          status: "PUBLISHING",
          updatedAt: ago(10 * 60 * 1000),
          _count: { targets: 3 },
        },
      }),
    ];

    expect(await findStuckPublishingTargetsWithProviderId(NOW)).toEqual([]);
  });
});

// ── Bug C2: the age escalation ──────────────────────────────────────────────
describe("recoverStuckPublishingTarget age escalation", () => {
  function seedEscalation(publishingSince: Date) {
    store.targets.set("pt_1", {
      id: "pt_1",
      status: "PUBLISHING",
      providerPostId: "sp_pfm_1",
    });
    store.accounts.set("acc_1", { id: "acc_1", needsReauthAt: null });
    return {
      id: "pt_1",
      providerPostId: "sp_pfm_1",
      providerAccountId: null,
      connectedAccountId: "acc_1",
      scheduledPostId: "sp_1",
      platform: "TIKTOK",
      username: "alice",
      publishingSince,
    };
  }

  it("settles a target FAILED once PFM has answered `pending` for longer than the escalation window, so it can never sit in limbo forever", async () => {
    const args = seedEscalation(
      new Date(NOW - STUCK_PUBLISHING_ESCALATION_MS - HOUR),
    );
    mockGetPostForMePublishStatus.mockResolvedValue({ status: "pending" });

    const outcome = await recoverStuckPublishingTarget(args, NOW);

    expect(outcome).toBe("failed");
    expect(store.targets.get("pt_1")?.status).toBe("FAILED");
    // The log must be honest about WHY, and must warn before a blind retry:
    // nothing was ever confirmed either way.
    const log = store.postLogs.at(-1);
    expect(log?.level).toBe("ERROR");
    expect(log?.message).toMatch(/never reported an outcome/);
    expect(log?.message).toMatch(/could duplicate it/);
  });

  it("does NOT escalate one minute inside the window", async () => {
    const args = seedEscalation(
      new Date(NOW - STUCK_PUBLISHING_ESCALATION_MS + 60 * 1000),
    );
    mockGetPostForMePublishStatus.mockResolvedValue({ status: "pending" });

    expect(await recoverStuckPublishingTarget(args, NOW)).toBe("pending");
    expect(store.targets.get("pt_1")?.status).toBe("PUBLISHING");
  });

  it("does NOT escalate when the PFM lookup THREW — a provider outage must not mass-fail every in-flight target", async () => {
    const args = seedEscalation(
      new Date(NOW - STUCK_PUBLISHING_ESCALATION_MS - 10 * DAY),
    );
    mockGetPostForMePublishStatus.mockRejectedValue(new Error("ETIMEDOUT"));

    expect(await recoverStuckPublishingTarget(args, NOW)).toBe("error");
    expect(store.targets.get("pt_1")?.status).toBe("PUBLISHING");
  });

  it("never stamps needsReauthAt on escalation — 'the provider told us nothing' is not evidence about the credential", async () => {
    const args = seedEscalation(
      new Date(NOW - STUCK_PUBLISHING_ESCALATION_MS - HOUR),
    );
    mockGetPostForMePublishStatus.mockResolvedValue({ status: "pending" });

    await recoverStuckPublishingTarget(args, NOW);

    expect(store.accounts.get("acc_1")?.needsReauthAt).toBeNull();
  });
});

// ── Bug C7 ──────────────────────────────────────────────────────────────────
describe("recoverScheduledTargetsUnderSettledParent", () => {
  function seedStranded(parentStatus: string, updatedAt = ago(27 * DAY)) {
    store.targets.set("pt_s", {
      id: "pt_s",
      status: "SCHEDULED",
      providerPostId: null,
    });
    store.rows = [
      {
        id: "pt_s",
        status: "SCHEDULED",
        providerPostId: null,
        updatedAt,
        scheduledPostId: "sp_s",
        connectedAccount: {
          id: "acc_s",
          platform: "INSTAGRAM",
          username: "dana",
          providerAccountId: null,
        },
        scheduledPost: {
          publishTransport: null,
          status: parentStatus,
          updatedAt,
          _count: { targets: 2 },
        },
      },
    ];
    store.accounts.set("acc_s", { id: "acc_s", needsReauthAt: null });
  }

  it("resolves a SCHEDULED target under a PARTIALLY_PUBLISHED parent to FAILED so the creator gets a working retry (the production rows sat 27 days with no sweep looking for them)", async () => {
    seedStranded("PARTIALLY_PUBLISHED");

    const touched = await recoverScheduledTargetsUnderSettledParent(NOW);

    expect(touched.has("sp_s")).toBe(true);
    expect(store.targets.get("pt_s")?.status).toBe("FAILED");
    expect(store.postLogs.at(-1)?.message).toMatch(/Marked FAILED so it can be retried/);
  });

  it.each(["PUBLISHED", "FAILED"])(
    "also resolves one under a %s parent",
    async (parentStatus) => {
      seedStranded(parentStatus);

      await recoverScheduledTargetsUnderSettledParent(NOW);

      expect(store.targets.get("pt_s")?.status).toBe("FAILED");
    },
  );

  it.each(["CANCELLED", "REJECTED"])(
    "resolves one under a %s parent to CANCELLED, NOT FAILED — a retry button there would publish content the creator had explicitly stopped",
    async (parentStatus) => {
      seedStranded(parentStatus);

      await recoverScheduledTargetsUnderSettledParent(NOW);

      expect(store.targets.get("pt_s")?.status).toBe("CANCELLED");
      expect(store.postLogs.at(-1)?.message).toMatch(/not retryable/);
    },
  );

  it.each(["SCHEDULED", "PENDING_APPROVAL", "PUBLISHING"])(
    "leaves a SCHEDULED target under a %s parent alone — that is the normal pre-publish state",
    async (parentStatus) => {
      seedStranded(parentStatus);

      const touched = await recoverScheduledTargetsUnderSettledParent(NOW);

      expect(touched.size).toBe(0);
      expect(store.targets.get("pt_s")?.status).toBe("SCHEDULED");
    },
  );

  it("leaves a freshly-written target alone so a job finalising right now is never clobbered mid-transition", async () => {
    seedStranded(
      "PARTIALLY_PUBLISHED",
      new Date(NOW - STRANDED_SCHEDULED_TARGET_MS / 2),
    );

    const touched = await recoverScheduledTargetsUnderSettledParent(NOW);

    expect(touched.size).toBe(0);
    expect(store.targets.get("pt_s")?.status).toBe("SCHEDULED");
  });
});


describe("PFM recovery is fenced by stored transport, including in-flight GET", () => {
  const input = { id: "stale-target", providerPostId: "old-pfm-id", providerAccountId: "a", connectedAccountId: "a", scheduledPostId: "p", platform: "TIKTOK", username: "fixture", publishingSince: ago(5 * 60_000) };
  it.each(["SWELLO", "UNKNOWN", undefined])("does not poll or write for %s", async (transport) => {
    store.transport = transport;
    store.targets.set(input.id, { id: input.id, status: "PUBLISHING" });
    expect(await recoverStuckPublishingTarget(input, NOW)).toBe("error");
    expect(mockGetPostForMePublishStatus).not.toHaveBeenCalled();
    expect(store.targets.get(input.id).status).toBe("PUBLISHING");
    expect(store.postLogs).toEqual([]);
  });
  it.each(["published", "failed", "pending"])("cannot settle a %s GET response after ownership changes", async (status) => {
    store.targets.set(input.id, { id: input.id, status: "PUBLISHING" });
    mockGetPostForMePublishStatus.mockImplementationOnce(async () => { store.transport = "SWELLO"; return { status, platformPostId: "external", error: "provider error" }; });
    expect(await recoverStuckPublishingTarget({ ...input, publishingSince: ago(7 * 3600000) }, NOW)).toBe("error");
    expect(mockGetPostForMePublishStatus).toHaveBeenCalledOnce();
    expect(store.targets.get(input.id).status).toBe("PUBLISHING");
    expect(store.postLogs).toEqual([]);
    expect(store.accounts.size).toBe(0);
  });
});
