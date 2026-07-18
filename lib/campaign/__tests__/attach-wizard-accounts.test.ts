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

/** A stateful in-memory ConnectedAccount + Campaign fake for the helper. */
interface FakeAccount {
  id: string;
  userId: string;
  platform: string;
  campaignId: string | null;
  disconnectedAt: Date | null;
  createdAt: Date;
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
        return true;
      });
      if (orderBy?.createdAt === "desc") {
        rows = rows.sort(
          (x, y) => y.createdAt.getTime() - x.createdAt.getTime(),
        );
      }
      return rows[0] ? { ...rows[0] } : null;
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
      const row = accounts.find((a) => a.id === where.id);
      if (row) row.campaignId = data.campaignId;
      updateSpy(where, data);
      return row ? { ...row } : null;
    },
  );

  return {
    db: {
      campaign: { findFirst: campaignFindFirst },
      connectedAccount: {
        findFirst: connectedAccountFindFirst,
        update: connectedAccountUpdate,
      },
    } as never,
    accounts,
    updateSpy,
    campaignFindFirst,
    connectedAccountUpdate,
  };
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
    const { db, accounts, connectedAccountUpdate, campaignFindFirst } = makeDb({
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
    expect(connectedAccountUpdate).toHaveBeenCalledTimes(2);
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
    const { db, connectedAccountUpdate } = makeDb({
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
    expect(connectedAccountUpdate).not.toHaveBeenCalled();
  });

  it("cannot adopt ANOTHER user's account (userId-fenced query)", async () => {
    const { db, connectedAccountUpdate } = makeDb({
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
    expect(connectedAccountUpdate).not.toHaveBeenCalled();
  });

  it("refuses to attach into a MASTER row (never mutate the master)", async () => {
    const { db, connectedAccountUpdate } = makeDb({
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
    expect(connectedAccountUpdate).not.toHaveBeenCalled();
  });
});

describe("bound-elsewhere — reported, never moved", () => {
  it("reports an account actively bound to a DIFFERENT campaign; no write", async () => {
    const { db, accounts, connectedAccountUpdate } = makeDb({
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
    expect(connectedAccountUpdate).not.toHaveBeenCalled();
  });
});

describe("one-per-platform + zero-connect", () => {
  it("no-ops when the replica already has an active account on the platform", async () => {
    const { db, connectedAccountUpdate } = makeDb({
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
    expect(connectedAccountUpdate).not.toHaveBeenCalled();
  });

  it("empty platform hint → ZERO db calls (zero-connect finish unchanged)", async () => {
    const { db, campaignFindFirst, connectedAccountUpdate } = makeDb({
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
    expect(connectedAccountUpdate).not.toHaveBeenCalled();
  });
});
