/**
 * Tests for lib/inspiration/connected-account-popular-sync.ts — the
 * reconciler that upserts a PublicCreator row per active ConnectedAccount
 * (owner ruling 2026-07-23).
 *
 * Prisma and lib/campaign/niche-stamp are fully mocked; we exercise the
 * reconciler in isolation and assert on the mocked calls/effects.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const resolveCampaignNicheIdMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/campaign/niche-stamp", () => ({
  resolveCampaignNicheId: (campaignId: string) =>
    resolveCampaignNicheIdMock(campaignId),
}));

interface AccountFixture {
  id: string;
  userId: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";
  username: string;
  campaignId: string | null;
  createdAt: Date;
  disconnectedAt: Date | null;
}

interface CreatorFixture {
  id: string;
  platform: string;
  username: string;
  source: "ADMIN" | "PLATFORM";
  popularNicheId: string | null;
  autoActive: boolean;
  excludedByAdmin: boolean;
}

const store = vi.hoisted(() => ({
  accounts: [] as AccountFixture[],
  creators: new Map<string, CreatorFixture>(), // keyed by `${platform}:${username}`
  created: [] as unknown[],
  updated: [] as Array<{ id: string; data: unknown }>,
  updateManyCalls: [] as unknown[],
}));

function creatorKey(platform: string, username: string) {
  return `${platform}:${username.toLowerCase()}`;
}

const prismaMock = vi.hoisted(() => ({
  connectedAccount: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
  },
  publicCreator: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { reconcileConnectedAccountsIntoPopularCreators } from "@/lib/inspiration/connected-account-popular-sync";

function account(overrides: Partial<AccountFixture> & { id: string }): AccountFixture {
  return {
    userId: `u-${overrides.id}`,
    platform: "INSTAGRAM",
    username: `handle_${overrides.id}`,
    campaignId: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    disconnectedAt: null,
    ...overrides,
  };
}

function seedCreator(c: CreatorFixture) {
  store.creators.set(creatorKey(c.platform, c.username), c);
}

beforeEach(() => {
  vi.clearAllMocks();
  store.accounts = [];
  store.creators = new Map();
  store.created = [];
  store.updated = [];
  store.updateManyCalls = [];

  resolveCampaignNicheIdMock.mockResolvedValue(null);

  prismaMock.connectedAccount.findUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) =>
      store.accounts.find((a) => a.id === where.id) ?? null,
  );
  prismaMock.connectedAccount.findMany.mockImplementation(
    async (args: {
      where?: {
        disconnectedAt?: unknown;
        userId?: string;
        id?: { not?: string };
        campaignId?: { not?: null };
        platform?: { in?: string[] };
      };
    }) => {
      const where = args?.where ?? {};
      return store.accounts.filter((a) => {
        if ("disconnectedAt" in where && a.disconnectedAt !== null) return false;
        if (where.userId && a.userId !== where.userId) return false;
        if (where.id?.not && a.id === where.id.not) return false;
        if (where.campaignId && a.campaignId === null) return false;
        if (where.platform?.in && !where.platform.in.includes(a.platform)) return false;
        return true;
      });
    },
  );

  prismaMock.publicCreator.findUnique.mockImplementation(
    async ({
      where,
    }: {
      where: { platform_username: { platform: string; username: string } };
    }) => {
      const c = store.creators.get(
        creatorKey(where.platform_username.platform, where.platform_username.username),
      );
      return c ?? null;
    },
  );
  prismaMock.publicCreator.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      store.created.push(data);
      const c: CreatorFixture = {
        id: `pc-${store.creators.size + 1}`,
        platform: data.platform as string,
        username: data.username as string,
        source: data.source as "ADMIN" | "PLATFORM",
        popularNicheId: (data.popularNicheId as string | null) ?? null,
        autoActive: data.autoActive as boolean,
        excludedByAdmin: data.excludedByAdmin as boolean,
      };
      seedCreator(c);
      return c;
    },
  );
  prismaMock.publicCreator.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      store.updated.push({ id: where.id, data });
      for (const c of store.creators.values()) {
        if (c.id === where.id) {
          if (data.popularNicheId !== undefined)
            c.popularNicheId = data.popularNicheId as string | null;
          if (data.autoActive !== undefined) c.autoActive = data.autoActive as boolean;
        }
      }
      return { id: where.id };
    },
  );
  prismaMock.publicCreator.findMany.mockImplementation(
    async ({ where }: { where?: { source?: string; autoActive?: boolean } }) => {
      return [...store.creators.values()].filter((c) => {
        if (where?.source && c.source !== where.source) return false;
        if (where?.autoActive !== undefined && c.autoActive !== where.autoActive)
          return false;
        return true;
      });
    },
  );
  prismaMock.publicCreator.updateMany.mockImplementation(
    async ({ where, data }: { where: { id: { in: string[] } }; data: Record<string, unknown> }) => {
      store.updateManyCalls.push({ where, data });
      let count = 0;
      for (const c of store.creators.values()) {
        if (where.id.in.includes(c.id)) {
          if (data.autoActive !== undefined) c.autoActive = data.autoActive as boolean;
          count++;
        }
      }
      return { count };
    },
  );
});

describe("reconcileConnectedAccountsIntoPopularCreators — full tick", () => {
  it("creates a PLATFORM row for a brand-new connected account", async () => {
    store.accounts = [account({ id: "a1", platform: "INSTAGRAM", username: "NewCreator" })];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.scannedAccounts).toBe(1);
    expect(result.created).toBe(1);
    expect(result.updated).toBe(0);
    expect(result.skippedAdminOwned).toBe(0);
    expect(store.created[0]).toMatchObject({
      platform: "INSTAGRAM",
      // lower-cased to match publicCreatorDedupKeyFor's convention.
      username: "newcreator",
      source: "PLATFORM",
      sourcedFromConnectedAccountId: "a1",
      autoActive: true,
      excludedByAdmin: false,
      isPopular: false,
    });
  });

  it("is idempotent — a second identical tick creates nothing new", async () => {
    store.accounts = [account({ id: "a1", username: "steady" })];

    const first = await reconcileConnectedAccountsIntoPopularCreators();
    expect(first.created).toBe(1);

    const second = await reconcileConnectedAccountsIntoPopularCreators();
    expect(second.created).toBe(0);
    expect(second.updated).toBe(1);
    expect(store.creators.size).toBe(1);
  });

  it("dedupes two active accounts sharing the same (platform, username) onto ONE row", async () => {
    store.accounts = [
      account({
        id: "a1",
        userId: "u1",
        username: "shared",
        createdAt: new Date("2026-01-01T00:00:00Z"),
      }),
      account({
        id: "a2",
        userId: "u2",
        username: "shared",
        createdAt: new Date("2026-01-02T00:00:00Z"),
      }),
    ];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.scannedAccounts).toBe(2);
    expect(result.created).toBe(1);
    expect(store.creators.size).toBe(1);
    // Earliest-connected (a1) wins as the canonical backing account.
    expect(store.created[0]).toMatchObject({ sourcedFromConnectedAccountId: "a1" });
  });

  it("never touches an ADMIN-owned row on a (platform, username) collision", async () => {
    seedCreator({
      id: "pc-admin",
      platform: "INSTAGRAM",
      username: "curated",
      source: "ADMIN",
      popularNicheId: null,
      autoActive: true,
      excludedByAdmin: false,
    });
    store.accounts = [account({ id: "a1", username: "curated" })];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.skippedAdminOwned).toBe(1);
    expect(result.created).toBe(0);
    expect(result.updated).toBe(0);
    expect(prismaMock.publicCreator.update).not.toHaveBeenCalled();
    expect(prismaMock.publicCreator.create).not.toHaveBeenCalled();
  });

  it("respects excludedByAdmin — refreshes provenance but the row stays excluded (isPopular untouched by the reconciler)", async () => {
    seedCreator({
      id: "pc-excl",
      platform: "INSTAGRAM",
      username: "removed",
      source: "PLATFORM",
      popularNicheId: null,
      autoActive: false, // was churned or otherwise deactivated previously
      excludedByAdmin: true,
    });
    store.accounts = [account({ id: "a1", username: "removed" })];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.updated).toBe(1);
    // The reconciler marks it active again (still connected) but NEVER
    // writes isPopular — that stays exclusively owned by
    // recomputeAutoPopularity, which permanently respects excludedByAdmin.
    const update = store.updated.find((u) => u.id === "pc-excl");
    expect(update).toBeDefined();
    expect(update!.data).not.toHaveProperty("isPopular");
    expect(update!.data).not.toHaveProperty("excludedByAdmin");
  });

  it("churns a PLATFORM row whose account was disconnected — marks autoActive false and isPopular false", async () => {
    seedCreator({
      id: "pc-1",
      platform: "INSTAGRAM",
      username: "churnme",
      source: "PLATFORM",
      popularNicheId: null,
      autoActive: true,
      excludedByAdmin: false,
    });
    store.accounts = []; // the backing account is gone (disconnected/deleted)

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.churned).toBe(1);
    expect(store.updateManyCalls[0]).toMatchObject({
      data: { autoActive: false, isPopular: false },
    });
  });

  it("does NOT churn an ADMIN row even with no backing account", async () => {
    seedCreator({
      id: "pc-admin",
      platform: "INSTAGRAM",
      username: "handpicked",
      source: "ADMIN",
      popularNicheId: null,
      autoActive: true,
      excludedByAdmin: false,
    });
    store.accounts = [];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.churned).toBe(0);
    expect(store.updateManyCalls).toHaveLength(0);
  });

  it("a disconnected account (disconnectedAt set) is excluded from the active set and its row churns", async () => {
    seedCreator({
      id: "pc-1",
      platform: "TIKTOK",
      username: "gone",
      source: "PLATFORM",
      popularNicheId: null,
      autoActive: true,
      excludedByAdmin: false,
    });
    store.accounts = [
      account({
        id: "a1",
        platform: "TIKTOK",
        username: "gone",
        disconnectedAt: new Date("2026-07-20T00:00:00Z"),
      }),
    ];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    // Disconnected accounts are filtered out of findMany's active set (the
    // mock's `disconnectedAt: null` filter mirrors the real Prisma where),
    // so this behaves identically to the account having vanished entirely
    // (the "creator deleted" case) — one code path covers both.
    expect(result.created).toBe(0);
    expect(result.churned).toBe(1);
  });

  it("excludes FACEBOOK accounts — no PublicCreator row is ever created for them", async () => {
    store.accounts = [account({ id: "a1", platform: "FACEBOOK", username: "fbpage" })];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.scannedAccounts).toBe(0);
    expect(result.created).toBe(0);
    expect(prismaMock.publicCreator.create).not.toHaveBeenCalled();
  });
});

describe("reconcileConnectedAccountsIntoPopularCreators — niche inheritance", () => {
  it("uses the account's OWN campaign niche when it resolves", async () => {
    store.accounts = [
      account({ id: "a1", campaignId: "camp-own", username: "creator1" }),
    ];
    resolveCampaignNicheIdMock.mockImplementation(async (campaignId: string) =>
      campaignId === "camp-own" ? "niche-own" : null,
    );

    await reconcileConnectedAccountsIntoPopularCreators();

    expect(store.created[0]).toMatchObject({ popularNicheId: "niche-own" });
  });

  it("falls back to the creator's OTHER active account (first-with-niche, oldest first) when this account has no campaign", async () => {
    store.accounts = [
      // The account being reconciled — no campaign of its own.
      account({
        id: "a1",
        userId: "u1",
        username: "creator1",
        campaignId: null,
        createdAt: new Date("2026-01-03T00:00:00Z"),
      }),
      // Sibling connected LATER but its campaign has no niche.
      account({
        id: "a2",
        userId: "u1",
        username: "creator1-tt",
        platform: "TIKTOK",
        campaignId: "camp-no-niche",
        createdAt: new Date("2026-01-05T00:00:00Z"),
      }),
      // Sibling connected FIRST (oldest) — its campaign DOES resolve.
      account({
        id: "a3",
        userId: "u1",
        username: "creator1-yt",
        platform: "YOUTUBE",
        campaignId: "camp-primary",
        createdAt: new Date("2026-01-01T00:00:00Z"),
      }),
    ];
    resolveCampaignNicheIdMock.mockImplementation(async (campaignId: string) => {
      if (campaignId === "camp-primary") return "niche-primary";
      return null;
    });

    await reconcileConnectedAccountsIntoPopularCreators();

    const created = store.created.find(
      (c) => (c as { username: string }).username === "creator1",
    ) as { popularNicheId: string | null };
    expect(created.popularNicheId).toBe("niche-primary");
  });

  it("creates a nicheless row when no campaign (own or sibling) resolves a niche", async () => {
    store.accounts = [account({ id: "a1", username: "orphan", campaignId: null })];
    resolveCampaignNicheIdMock.mockResolvedValue(null);

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.nicheless).toBe(1);
    expect(store.created[0]).toMatchObject({ popularNicheId: null });
  });

  it("fill-if-null — never overwrites a niche an existing PLATFORM row already has", async () => {
    seedCreator({
      id: "pc-1",
      platform: "INSTAGRAM",
      username: "already-niched",
      source: "PLATFORM",
      popularNicheId: "niche-existing",
      autoActive: true,
      excludedByAdmin: false,
    });
    store.accounts = [
      account({ id: "a1", username: "already-niched", campaignId: "camp-other" }),
    ];
    resolveCampaignNicheIdMock.mockResolvedValue("niche-other");

    await reconcileConnectedAccountsIntoPopularCreators();

    const update = store.updated.find((u) => u.id === "pc-1");
    expect(update!.data).not.toHaveProperty("popularNicheId");
  });
});

describe("reconcileConnectedAccountsIntoPopularCreators — scoped (immediate hook) mode", () => {
  it("reconciles only the given account, no churn scan", async () => {
    seedCreator({
      id: "pc-stale",
      platform: "INSTAGRAM",
      username: "stale",
      source: "PLATFORM",
      popularNicheId: null,
      autoActive: true,
      excludedByAdmin: false,
    });
    // Note: `store.accounts` deliberately does NOT include a live account
    // backing "stale" — a full tick would churn it, but scoped mode must not.
    store.accounts = [account({ id: "a1", username: "fresh" })];

    const result = await reconcileConnectedAccountsIntoPopularCreators({
      connectedAccountId: "a1",
    });

    expect(result.scannedAccounts).toBe(1);
    expect(result.created).toBe(1);
    expect(result.churned).toBe(0);
    expect(prismaMock.publicCreator.updateMany).not.toHaveBeenCalled();
  });

  it("no-ops for an unknown, disconnected, or FACEBOOK account id", async () => {
    store.accounts = [
      account({ id: "a-disc", disconnectedAt: new Date() }),
      account({ id: "a-fb", platform: "FACEBOOK" }),
    ];

    for (const id of ["a-unknown", "a-disc", "a-fb"]) {
      const result = await reconcileConnectedAccountsIntoPopularCreators({
        connectedAccountId: id,
      });
      expect(result).toEqual({
        scannedAccounts: 0,
        created: 0,
        updated: 0,
        skippedAdminOwned: 0,
        churned: 0,
        nicheless: 0,
      });
    }
  });
});
