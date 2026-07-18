/**
 * attachWizardConnectedAccounts — finish-time auto-attach of the accounts a
 * joiner connected inline during the wizard, reusing the shared
 * decideCampaignAttach safety line.
 *
 * Adversarial coverage (>=2 negative per happy path):
 *   HAPPY: two orphaned accounts (IG + TikTok) both adopt onto the replica.
 *   NEG  : campaign not owned by the caller → ZERO writes (server-verified
 *          ownership — a client-supplied campaignId can't attach to a foreign
 *          campaign).
 *   NEG  : the target is a MASTER row → refuse (never mutate/attach into a
 *          master).
 *   NEG  : the account is actively bound to ANOTHER campaign → reported via
 *          boundElsewhere, NEVER moved.
 *   NEG  : the platform slot is already occupied on the replica → no-op.
 *   NEG  : cross-tenant — every account query is fenced to the caller's userId,
 *          so another user's account can never be adopted.
 *   NEG  : empty platform hint → short-circuits with ZERO db calls (the
 *          zero-connect finish stays byte-identical to today).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachWizardConnectedAccounts,
  normalizeWizardPlatforms,
} from "@/lib/campaign/attach-wizard-accounts";

// The helper's default marker resolver reads Redis (getPfmLinkedAccount). Mock
// the whole module so unit tests stay hermetic: the 2-arg calls below get a
// null marker (→ newest-orphan fallback), and the marker-preference tests pass
// an explicit resolver as the 3rd arg instead.
vi.mock("@/lib/oauth-pfm-pending-attach", () => ({
  getPfmLinkedAccount: vi.fn(async () => null),
}));

/** A stateful in-memory ConnectedAccount + Campaign fake for the helper. */
interface FakeAccount {
  id: string;
  userId: string;
  platform: string;
  campaignId: string | null;
  disconnectedAt: Date | null;
  createdAt: Date;
  /** PFM provider-account id — matched by the server-verified marker path. */
  providerAccountId?: string;
}
interface FakeCampaign {
  id: string;
  userId: string;
  isMaster: boolean;
  name: string;
}

function makeDb(opts: {
  accounts: FakeAccount[];
  campaigns: FakeCampaign[];
  /**
   * Model a CONCURRENT bind landing in the gap between the orphan findFirst and
   * the conditional claim: when the orphan lookup (campaignId:null) returns the
   * named row, flip the underlying row's campaignId to `toCampaignId` AFTER the
   * caller has observed it orphaned. The subsequent conditional updateMany must
   * then match nothing (never-steal).
   */
  bindOrphanOnLookup?: { id: string; toCampaignId: string };
}) {
  const accounts = opts.accounts.map((a) => ({ ...a }));
  const campaigns = opts.campaigns.map((c) => ({ ...c }));
  const updateSpy = vi.fn();

  const campaignFindFirst = vi.fn(
    async ({ where }: { where: Record<string, unknown> }) => {
      const found = campaigns.find(
        (c) =>
          c.id === where.id &&
          (where.userId === undefined || c.userId === where.userId),
      );
      return found ? { ...found } : null;
    },
  );

  const connectedAccountFindFirst = vi.fn(
    async ({
      where,
      orderBy,
    }: {
      where: Record<string, unknown>;
      orderBy?: { createdAt?: "asc" | "desc" };
    }) => {
      let rows = accounts.filter((a) => {
        if (where.userId !== undefined && a.userId !== where.userId) return false;
        if (where.campaignId === null && a.campaignId !== null) return false;
        if (
          where.campaignId !== undefined &&
          where.campaignId !== null &&
          typeof where.campaignId === "object"
        ) {
          // { not: null }
          if (a.campaignId === null) return false;
        }
        if (typeof where.campaignId === "string" && a.campaignId !== where.campaignId)
          return false;
        if (where.platform !== undefined && a.platform !== where.platform)
          return false;
        if (where.disconnectedAt === null && a.disconnectedAt !== null)
          return false;
        if (
          typeof where.providerAccountId === "string" &&
          a.providerAccountId !== where.providerAccountId
        )
          return false;
        return true;
      });
      if (orderBy?.createdAt === "desc") {
        rows = rows.sort(
          (x, y) => y.createdAt.getTime() - x.createdAt.getTime(),
        );
      }
      const picked = rows[0] ? { ...rows[0] } : null;
      // Concurrent-bind interleave: after the orphan lookup observes the row
      // orphaned, a different writer binds it (in-place) before our claim runs.
      if (
        picked &&
        where.campaignId === null &&
        opts.bindOrphanOnLookup &&
        picked.id === opts.bindOrphanOnLookup.id
      ) {
        const live = accounts.find((a) => a.id === picked.id);
        if (live) live.campaignId = opts.bindOrphanOnLookup.toCampaignId;
      }
      return picked;
    },
  );

  const connectedAccountUpdate = vi.fn(
    async ({
      where,
      data,
    }: {
      where: { id: string };
      data: { campaignId: string };
    }) => {
      // UNCONDITIONAL write — retained only so the mutation smoke check (revert
      // the helper to update({where:{id}})) can be exercised; the helper now
      // uses updateMany with a pre-state guard instead.
      const row = accounts.find((a) => a.id === where.id);
      if (row) row.campaignId = data.campaignId;
      updateSpy(where, data);
      return row ? { ...row } : null;
    },
  );

  const connectedAccountUpdateMany = vi.fn(
    async ({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: { campaignId: string };
    }) => {
      let count = 0;
      for (const a of accounts) {
        if (where.id !== undefined && a.id !== where.id) continue;
        if (where.userId !== undefined && a.userId !== where.userId) continue;
        if (where.campaignId === null && a.campaignId !== null) continue;
        if (where.disconnectedAt === null && a.disconnectedAt !== null) continue;
        a.campaignId = data.campaignId;
        count += 1;
      }
      return { count };
    },
  );

  return {
    db: {
      campaign: { findFirst: campaignFindFirst },
      connectedAccount: {
        findFirst: connectedAccountFindFirst,
        update: connectedAccountUpdate,
        updateMany: connectedAccountUpdateMany,
      },
    } as never,
    accounts,
    updateSpy,
    campaignFindFirst,
    connectedAccountFindFirst,
    connectedAccountUpdate,
    connectedAccountUpdateMany,
  };
}

/**
 * Did the NEWEST-ORPHAN fallback findFirst run? It is the only ConnectedAccount
 * findFirst issued with `campaignId: null` AND `orderBy: { createdAt: "desc" }`
 * (the occupied check filters by a concrete campaignId; the marker lookup keys
 * on providerAccountId with no orderBy; the bound-check uses campaignId {not:
 * null}). Lets the marker tests assert the fallback was NOT reached.
 */
function fallbackOrphanQueryRan(
  findFirst: ReturnType<typeof vi.fn>,
): boolean {
  return findFirst.mock.calls.some((call) => {
    const arg = call[0] as {
      where?: Record<string, unknown>;
      orderBy?: { createdAt?: string };
    };
    return (
      arg?.where?.campaignId === null && arg?.orderBy?.createdAt === "desc"
    );
  });
}

const T0 = new Date("2026-07-01T00:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("normalizeWizardPlatforms", () => {
  it("upcases, dedups, and drops unsupported platforms", () => {
    expect(
      normalizeWizardPlatforms(["instagram", "TIKTOK", "tiktok", "myspace", 5 as never]),
    ).toEqual(["INSTAGRAM", "TIKTOK"]);
  });
  it("returns [] for non-array input", () => {
    expect(normalizeWizardPlatforms(null)).toEqual([]);
    expect(normalizeWizardPlatforms(undefined)).toEqual([]);
  });
});

describe("happy path — orphans adopt onto the replica", () => {
  it("attaches BOTH connected accounts to the replica (master never mutated)", async () => {
    const { db, accounts, connectedAccountUpdateMany, campaignFindFirst } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
      ],
      accounts: [
        {
          id: "ig-1",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: T0,
        },
        {
          id: "tt-1",
          userId: "creator",
          platform: "TIKTOK",
          campaignId: null,
          disconnectedAt: null,
          createdAt: T0,
        },
      ],
    });

    const result = await attachWizardConnectedAccounts(
      {
        creatorId: "creator",
        campaignId: "replica-1",
        platforms: ["INSTAGRAM", "TIKTOK"],
      },
      db,
    );

    expect(result.attached.map((a) => a.id).sort()).toEqual(["ig-1", "tt-1"]);
    expect(result.boundElsewhere).toEqual([]);
    // Both rows now point at the replica.
    expect(accounts.find((a) => a.id === "ig-1")?.campaignId).toBe("replica-1");
    expect(accounts.find((a) => a.id === "tt-1")?.campaignId).toBe("replica-1");
    expect(connectedAccountUpdateMany).toHaveBeenCalledTimes(2);
    // Ownership was verified against the caller's userId.
    expect(campaignFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "replica-1", userId: "creator" },
      }),
    );
  });

  it("picks the NEWEST orphan when several exist for a platform", async () => {
    const { db, accounts } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
      ],
      accounts: [
        {
          id: "ig-old",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: new Date("2026-06-01T00:00:00Z"),
        },
        {
          id: "ig-new",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: new Date("2026-07-10T00:00:00Z"),
        },
      ],
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: ["INSTAGRAM"] },
      db,
    );
    expect(result.attached.map((a) => a.id)).toEqual(["ig-new"]);
    expect(accounts.find((a) => a.id === "ig-new")?.campaignId).toBe("replica-1");
    expect(accounts.find((a) => a.id === "ig-old")?.campaignId).toBeNull();
  });
});

describe("security — ownership + tenancy fences", () => {
  it("refuses when the campaign is not owned by the caller (ZERO writes)", async () => {
    const { db, connectedAccountUpdateMany } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "OTHER_USER", isMaster: false, name: "Rep" },
      ],
      accounts: [
        {
          id: "ig-1",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: T0,
        },
      ],
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: ["INSTAGRAM"] },
      db,
    );
    expect(result.attached).toEqual([]);
    expect(result.boundElsewhere).toEqual([]);
    expect(connectedAccountUpdateMany).not.toHaveBeenCalled();
  });

  it("cannot adopt ANOTHER user's account (userId-fenced query)", async () => {
    const { db, connectedAccountUpdateMany } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
      ],
      accounts: [
        {
          // Belongs to a DIFFERENT user — must never be adopted.
          id: "ig-victim",
          userId: "victim",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: T0,
        },
      ],
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: ["INSTAGRAM"] },
      db,
    );
    expect(result.attached).toEqual([]);
    expect(connectedAccountUpdateMany).not.toHaveBeenCalled();
  });

  it("refuses to attach into a MASTER row (never mutate the master)", async () => {
    const { db, connectedAccountUpdateMany } = makeDb({
      campaigns: [
        { id: "master-1", userId: "creator", isMaster: true, name: "Master" },
      ],
      accounts: [
        {
          id: "ig-1",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: T0,
        },
      ],
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "master-1", platforms: ["INSTAGRAM"] },
      db,
    );
    expect(result.attached).toEqual([]);
    expect(connectedAccountUpdateMany).not.toHaveBeenCalled();
  });
});

describe("bound-elsewhere — reported, never moved", () => {
  it("reports an account actively bound to a DIFFERENT campaign; no write", async () => {
    const { db, accounts, connectedAccountUpdateMany } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
        { id: "camp-A", userId: "creator", isMaster: false, name: "Campaign A" },
      ],
      accounts: [
        {
          id: "ig-bound",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: "camp-A", // already live elsewhere
          disconnectedAt: null,
          createdAt: T0,
        },
      ],
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: ["INSTAGRAM"] },
      db,
    );
    expect(result.attached).toEqual([]);
    expect(result.boundElsewhere).toEqual([
      {
        platform: "INSTAGRAM",
        campaignId: "camp-A",
        campaignName: "Campaign A",
        reason: "bound_elsewhere",
      },
    ]);
    // The in-use account was NOT moved.
    expect(accounts.find((a) => a.id === "ig-bound")?.campaignId).toBe("camp-A");
    expect(connectedAccountUpdateMany).not.toHaveBeenCalled();
  });
});

describe("one-per-platform + zero-connect", () => {
  it("no-ops when the replica already has an active account on the platform", async () => {
    const { db, connectedAccountUpdateMany } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
      ],
      accounts: [
        {
          id: "ig-here",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: "replica-1", // slot already filled
          disconnectedAt: null,
          createdAt: T0,
        },
        {
          id: "ig-orphan",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: T0,
        },
      ],
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: ["INSTAGRAM"] },
      db,
    );
    expect(result.attached).toEqual([]);
    expect(connectedAccountUpdateMany).not.toHaveBeenCalled();
  });

  it("empty platform hint → ZERO db calls (zero-connect finish unchanged)", async () => {
    const { db, campaignFindFirst, connectedAccountUpdateMany } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
      ],
      accounts: [],
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: [] },
      db,
    );
    expect(result).toEqual({ attached: [], boundElsewhere: [] });
    expect(campaignFindFirst).not.toHaveBeenCalled();
    expect(connectedAccountUpdateMany).not.toHaveBeenCalled();
  });
});

describe("P1-2 — prefer the server-verified webhook marker over newest-first", () => {
  it("attaches the MARKED (older, reconnected) orphan, not a newer unrelated one", async () => {
    // Two IG orphans: ig-old is the account the creator just RECONNECTED (its
    // upsert kept the original June createdAt); ig-new is an unrelated newer
    // orphan. Newest-first would wrongly pick ig-new — the marker names ig-old.
    const { db, accounts } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
      ],
      accounts: [
        {
          id: "ig-old",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: new Date("2026-06-01T00:00:00Z"),
          providerAccountId: "pfm-OLD",
        },
        {
          id: "ig-new",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: new Date("2026-07-10T00:00:00Z"),
          providerAccountId: "pfm-NEW",
        },
      ],
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: ["INSTAGRAM"] },
      db,
      async () => "pfm-OLD", // webhook marker → the just-reconnected account
    );
    expect(result.attached.map((a) => a.id)).toEqual(["ig-old"]);
    expect(accounts.find((a) => a.id === "ig-old")?.campaignId).toBe("replica-1");
    // The newer, unrelated orphan is left untouched.
    expect(accounts.find((a) => a.id === "ig-new")?.campaignId).toBeNull();
  });

  it("falls back to the NEWEST orphan when the marker is absent (documented)", async () => {
    const { db, accounts } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
      ],
      accounts: [
        {
          id: "ig-old",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: new Date("2026-06-01T00:00:00Z"),
          providerAccountId: "pfm-OLD",
        },
        {
          id: "ig-new",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: new Date("2026-07-10T00:00:00Z"),
          providerAccountId: "pfm-NEW",
        },
      ],
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: ["INSTAGRAM"] },
      db,
      async () => null, // no marker → newest-first fallback
    );
    expect(result.attached.map((a) => a.id)).toEqual(["ig-new"]);
    expect(accounts.find((a) => a.id === "ig-new")?.campaignId).toBe("replica-1");
  });

  it("D1 rule 1 — STALE bound marker + fresh orphan → adopt the orphan, NO bound_elsewhere", async () => {
    // The marker (creator,platform key) is LAST-WRITER-WINS: a later
    // social.account.updated webhook overwrote it so it now names ig-bound
    // (already live on camp-A), yet the account the creator ACTUALLY just
    // connected sits fresh + orphaned as ig-new. Round 2 trusted the bound
    // marker outright → it suppressed the real attach AND emitted a false
    // bound_elsewhere, stranding ig-new. The new rule presumes the bound marker
    // STALE when a claimable orphan exists and adopts the newest orphan.
    const { db, accounts, connectedAccountUpdateMany } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
        { id: "camp-A", userId: "creator", isMaster: false, name: "Campaign A" },
      ],
      accounts: [
        {
          id: "ig-bound",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: "camp-A", // the STALE-marked account is live elsewhere
          disconnectedAt: null,
          createdAt: new Date("2026-06-01T00:00:00Z"),
          providerAccountId: "pfm-BOUND",
        },
        {
          // The ACTUAL just-connected account — fresh + orphaned.
          id: "ig-new",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: new Date("2026-07-10T00:00:00Z"),
          providerAccountId: "pfm-NEW",
        },
      ],
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: ["INSTAGRAM"] },
      db,
      async () => "pfm-BOUND", // STALE marker names the account bound to camp-A
    );

    // The fresh orphan is adopted; NO false bound_elsewhere is emitted.
    expect(result.attached.map((a) => a.id)).toEqual(["ig-new"]);
    expect(result.boundElsewhere).toEqual([]);
    expect(accounts.find((a) => a.id === "ig-new")?.campaignId).toBe("replica-1");
    // The genuinely-bound account is left exactly where it is (never stolen).
    expect(accounts.find((a) => a.id === "ig-bound")?.campaignId).toBe("camp-A");
    expect(connectedAccountUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("D1 rule 2 — bound marker + NO claimable orphan → bound_elsewhere, ZERO attach writes", async () => {
    // Genuine reconnect of an already-bound account: the marker resolves to
    // ig-bound (live on camp-A) and there is NO fresh orphan to adopt. This is a
    // real "already connected elsewhere" → report it, move nothing.
    const { db, accounts, connectedAccountUpdateMany } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
        { id: "camp-A", userId: "creator", isMaster: false, name: "Campaign A" },
      ],
      accounts: [
        {
          id: "ig-bound",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: "camp-A",
          disconnectedAt: null,
          createdAt: new Date("2026-06-01T00:00:00Z"),
          providerAccountId: "pfm-BOUND",
        },
      ],
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: ["INSTAGRAM"] },
      db,
      async () => "pfm-BOUND",
    );

    expect(result.attached).toEqual([]);
    expect(result.boundElsewhere).toEqual([
      {
        platform: "INSTAGRAM",
        campaignId: "camp-A",
        campaignName: "Campaign A",
        reason: "bound_elsewhere",
      },
    ]);
    // No attach write at all; the bound account stays on camp-A.
    expect(connectedAccountUpdateMany).not.toHaveBeenCalled();
    expect(accounts.find((a) => a.id === "ig-bound")?.campaignId).toBe("camp-A");
  });

  it("D1 rule 1 — lost race on the stale-marker orphan claim → skipped, NOT reported", async () => {
    // Stale bound marker + a fresh orphan, but a concurrent writer binds the
    // orphan (ig-new → camp-X) in the gap between the orphan lookup and the
    // atomic claim. The conditional claim must match nothing → the orphan is NOT
    // reported attached AND NOT reported bound_elsewhere (never a false success,
    // never stolen).
    const { db, accounts, connectedAccountUpdateMany } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
        { id: "camp-A", userId: "creator", isMaster: false, name: "Campaign A" },
        { id: "camp-X", userId: "creator", isMaster: false, name: "Campaign X" },
      ],
      accounts: [
        {
          id: "ig-bound",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: "camp-A",
          disconnectedAt: null,
          createdAt: new Date("2026-06-01T00:00:00Z"),
          providerAccountId: "pfm-BOUND",
        },
        {
          id: "ig-new",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: new Date("2026-07-10T00:00:00Z"),
          providerAccountId: "pfm-NEW",
        },
      ],
      bindOrphanOnLookup: { id: "ig-new", toCampaignId: "camp-X" },
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: ["INSTAGRAM"] },
      db,
      async () => "pfm-BOUND",
    );

    expect(result.attached).toEqual([]);
    expect(result.boundElsewhere).toEqual([]);
    // The claim WAS attempted (and matched nothing); the orphan is left on camp-X.
    expect(connectedAccountUpdateMany).toHaveBeenCalledTimes(1);
    expect(accounts.find((a) => a.id === "ig-new")?.campaignId).toBe("camp-X");
    expect(accounts.find((a) => a.id === "ig-bound")?.campaignId).toBe("camp-A");
  });

  it("marker names a FREE account → claims exactly it, fallback query never runs (NEW-1)", async () => {
    // Same shape as the bound case but the marked account is orphaned: it must
    // be the one claimed, and the fallback must still never run.
    const { db, accounts, connectedAccountFindFirst } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
      ],
      accounts: [
        {
          id: "ig-marked",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: new Date("2026-06-01T00:00:00Z"),
          providerAccountId: "pfm-MARKED",
        },
        {
          id: "ig-newer",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: new Date("2026-07-10T00:00:00Z"),
          providerAccountId: "pfm-NEWER",
        },
      ],
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: ["INSTAGRAM"] },
      db,
      async () => "pfm-MARKED",
    );
    expect(result.attached.map((a) => a.id)).toEqual(["ig-marked"]);
    expect(accounts.find((a) => a.id === "ig-marked")?.campaignId).toBe("replica-1");
    expect(accounts.find((a) => a.id === "ig-newer")?.campaignId).toBeNull();
    expect(fallbackOrphanQueryRan(connectedAccountFindFirst)).toBe(false);
  });

  it("REFUSES a marker pointing at ANOTHER user's row (fence holds → fallback)", async () => {
    // The marker (read from the CREATOR's key) resolves to a providerAccountId
    // that only exists on a DIFFERENT user's row. The userId fence must reject
    // it — the victim row is never touched, and the creator's own orphan is
    // adopted via the newest-first fallback instead.
    const { db, accounts } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
      ],
      accounts: [
        {
          id: "ig-victim",
          userId: "victim",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: T0,
          providerAccountId: "pfm-FOREIGN",
        },
        {
          id: "ig-mine",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: T0,
          providerAccountId: "pfm-MINE",
        },
      ],
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: ["INSTAGRAM"] },
      db,
      async () => "pfm-FOREIGN", // marker names a foreign row
    );
    // Cross-tenant fence: victim untouched.
    expect(accounts.find((a) => a.id === "ig-victim")?.campaignId).toBeNull();
    // Creator's own orphan adopted via fallback.
    expect(result.attached.map((a) => a.id)).toEqual(["ig-mine"]);
    expect(accounts.find((a) => a.id === "ig-mine")?.campaignId).toBe("replica-1");
  });
});

describe("P1-3 — never steal an orphan bound by a concurrent writer", () => {
  it("skips (no steal, no false attach) when the row is bound between lookup and claim", async () => {
    // ig-1 is orphaned when the finish looks it up, but a concurrent
    // finish/assignment binds it to camp-X in the gap before our conditional
    // claim. The claim's WHERE (campaignId:null) must then match nothing.
    const { db, accounts, connectedAccountUpdateMany } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
        { id: "camp-X", userId: "creator", isMaster: false, name: "Campaign X" },
      ],
      accounts: [
        {
          id: "ig-1",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: T0,
          providerAccountId: "pfm-1",
        },
      ],
      bindOrphanOnLookup: { id: "ig-1", toCampaignId: "camp-X" },
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: ["INSTAGRAM"] },
      db,
      async () => null, // exercise the newest-first + atomic-claim path
    );
    // Lost the race: NOT reported attached, and NOT stolen off camp-X.
    expect(result.attached).toEqual([]);
    expect(result.boundElsewhere).toEqual([]);
    expect(accounts.find((a) => a.id === "ig-1")?.campaignId).toBe("camp-X");
    // The conditional claim WAS attempted (and matched nothing).
    expect(connectedAccountUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("attaches normally when no concurrent writer intervenes", async () => {
    const { db, accounts, connectedAccountUpdateMany } = makeDb({
      campaigns: [
        { id: "replica-1", userId: "creator", isMaster: false, name: "Rep" },
      ],
      accounts: [
        {
          id: "ig-1",
          userId: "creator",
          platform: "INSTAGRAM",
          campaignId: null,
          disconnectedAt: null,
          createdAt: T0,
          providerAccountId: "pfm-1",
        },
      ],
    });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "creator", campaignId: "replica-1", platforms: ["INSTAGRAM"] },
      db,
      async () => null,
    );
    expect(result.attached.map((a) => a.id)).toEqual(["ig-1"]);
    expect(accounts.find((a) => a.id === "ig-1")?.campaignId).toBe("replica-1");
    expect(connectedAccountUpdateMany).toHaveBeenCalledTimes(1);
  });
});
