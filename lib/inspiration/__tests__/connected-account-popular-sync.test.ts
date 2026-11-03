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
  displayName: string | null;
  campaignId: string | null;
  createdAt: Date;
  disconnectedAt: Date | null;
  /** "" = no API rail (tracking-only / partner). */
  accessToken: string;
  provider: string;
}

interface CreatorFixture {
  id: string;
  platform: string;
  username: string;
  displayName: string | null;
  source: "ADMIN" | "PLATFORM";
  popularNicheId: string | null;
  autoActive: boolean;
  excludedByAdmin: boolean;
  createdAt: Date;
}

const store = vi.hoisted(() => ({
  accounts: [] as AccountFixture[],
  creators: [] as CreatorFixture[],
  created: [] as unknown[],
  updated: [] as Array<{ id: string; data: unknown }>,
  updateManyCalls: [] as unknown[],
}));

/**
 * The creator store is a flat ARRAY, not a map keyed by a folded username,
 * and that is load-bearing.
 *
 * `PublicCreator.@@unique([platform, username])` is a CASE-SENSITIVE Postgres
 * index, so `findUnique` matches the stored string EXACTLY — "Rence" is not
 * found by looking up "rence". A mock that folded on lookup would silently do
 * the de-duplication the production code is supposed to do, and every
 * regression test below would pass against the very implementation that
 * forked 74 duplicate creators in production. So: `findUnique` here compares
 * raw strings (Postgres semantics), and only the raw-SQL fold — which is what
 * the fix actually added — matches case-insensitively.
 */
function foldUsername(username: string) {
  return username.trim().replace(/^@/, "").toLowerCase();
}

const prismaMock = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  connectedAccount: {
    findFirst: vi.fn(),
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
    displayName: null,
    campaignId: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    disconnectedAt: null,
    accessToken: "cipher",
    provider: "POST_FOR_ME",
    ...overrides,
  };
}

/** `sameRailWhere` renders `""` (no rail) or `{ not: "" }` (API rail). */
function railMatches(a: AccountFixture, rail: unknown): boolean {
  if (rail === undefined) return true;
  if (rail === "") return a.accessToken === "";
  return a.accessToken !== "";
}

function creator(
  overrides: Partial<CreatorFixture> & { id: string; username: string },
): CreatorFixture {
  return {
    platform: "INSTAGRAM",
    displayName: null,
    source: "PLATFORM",
    popularNicheId: null,
    autoActive: true,
    excludedByAdmin: false,
    createdAt: new Date("2026-05-27T00:00:00Z"),
    ...overrides,
  };
}

function seedCreator(c: CreatorFixture) {
  store.creators.push(c);
}

beforeEach(() => {
  vi.clearAllMocks();
  store.accounts = [];
  store.creators = [];
  store.created = [];
  store.updated = [];
  store.updateManyCalls = [];

  resolveCampaignNicheIdMock.mockResolvedValue(null);

  prismaMock.connectedAccount.findFirst.mockImplementation(
    async ({ where }: { where: { id: string; accessToken?: unknown } }) =>
      store.accounts.find(
        (a) => a.id === where.id && railMatches(a, where.accessToken),
      ) ?? null,
  );
  prismaMock.connectedAccount.findMany.mockImplementation(
    async (args: {
      where?: {
        disconnectedAt?: unknown;
        userId?: string;
        id?: { not?: string };
        campaignId?: { not?: null };
        platform?: { in?: string[] };
        provider?: { not?: string };
        accessToken?: unknown;
      };
    }) => {
      const where = args?.where ?? {};
      return store.accounts.filter((a) => {
        if (!railMatches(a, where.accessToken)) return false;
        if (where.provider?.not && a.provider === where.provider.not) return false;
        if ("disconnectedAt" in where && a.disconnectedAt !== null) return false;
        if (where.userId && a.userId !== where.userId) return false;
        if (where.id?.not && a.id === where.id.not) return false;
        if (where.campaignId && a.campaignId === null) return false;
        if (where.platform?.in && !where.platform.in.includes(a.platform)) return false;
        return true;
      });
    },
  );

  // The production lookup is raw SQL folding on `lower(btrim(username))` —
  // Prisma cannot express btrim in a `where`, and `mode: "insensitive"` alone
  // would still miss the real trailing-space collisions ("Lokiemployed ").
  // `Prisma.sql` exposes its interpolated values, so the mock reads the two
  // bound parameters positionally: [platform, canonicalUsername].
  prismaMock.$queryRaw.mockImplementation(
    async (query: { values: unknown[] }) => {
      const [platform, username] = query.values as [string, string];
      // `ORDER BY "createdAt" ASC LIMIT 1` — adopt the OLDEST match, matching
      // resolvePublicCreatorIdentity's #SEC-7 determinism rule.
      const matches = store.creators
        .filter(
          (c) => c.platform === platform && foldUsername(c.username) === username,
        )
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      return matches.slice(0, 1);
    },
  );
  // Postgres semantics: the unique index is case-sensitive, so this matches
  // the stored string byte-for-byte. See the foldUsername doc comment.
  prismaMock.publicCreator.findUnique.mockImplementation(
    async ({
      where,
    }: {
      where: { platform_username: { platform: string; username: string } };
    }) => {
      const { platform, username } = where.platform_username;
      return (
        store.creators.find(
          (c) => c.platform === platform && c.username === username,
        ) ?? null
      );
    },
  );
  prismaMock.publicCreator.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      store.created.push(data);
      const c: CreatorFixture = {
        id: `pc-${store.creators.length + 1}`,
        platform: data.platform as string,
        username: data.username as string,
        displayName: (data.displayName as string | undefined) ?? null,
        source: data.source as "ADMIN" | "PLATFORM",
        popularNicheId: (data.popularNicheId as string | null) ?? null,
        autoActive: data.autoActive as boolean,
        excludedByAdmin: data.excludedByAdmin as boolean,
        createdAt: new Date("2026-07-25T00:00:00Z"),
      };
      seedCreator(c);
      return c;
    },
  );
  prismaMock.publicCreator.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      store.updated.push({ id: where.id, data });
      for (const c of store.creators) {
        if (c.id === where.id) {
          if (data.popularNicheId !== undefined)
            c.popularNicheId = data.popularNicheId as string | null;
          if (data.autoActive !== undefined) c.autoActive = data.autoActive as boolean;
          if (data.displayName !== undefined)
            c.displayName = data.displayName as string | null;
        }
      }
      return { id: where.id };
    },
  );
  prismaMock.publicCreator.findMany.mockImplementation(
    async ({ where }: { where?: { source?: string; autoActive?: boolean } }) => {
      return store.creators.filter((c) => {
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
      for (const c of store.creators) {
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
      // Canonical form — lower(btrim(strip-@)), the same fold the DB's
      // case-insensitive unique index uses.
      username: "newcreator",
      source: "PLATFORM",
      sourcedFromConnectedAccountId: "a1",
      autoActive: true,
      excludedByAdmin: false,
      isPopular: false,
      // The raw ConnectedAccount.username was "NewCreator" — the capitalized
      // form is a display string, not a handle, so it lands in displayName
      // instead of being laundered into username.
      displayName: "NewCreator",
    });
  });

  it("is idempotent — a second identical tick creates nothing new", async () => {
    store.accounts = [account({ id: "a1", username: "steady" })];

    const first = await reconcileConnectedAccountsIntoPopularCreators();
    expect(first.created).toBe(1);

    const second = await reconcileConnectedAccountsIntoPopularCreators();
    expect(second.created).toBe(0);
    expect(second.updated).toBe(1);
    expect(store.creators.length).toBe(1);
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
    expect(store.creators.length).toBe(1);
    // Earliest-connected (a1) wins as the canonical backing account.
    expect(store.created[0]).toMatchObject({ sourcedFromConnectedAccountId: "a1" });
  });

  it("never touches an ADMIN-owned row on a (platform, username) collision", async () => {
    seedCreator(creator({
      id: "pc-admin",
      platform: "INSTAGRAM",
      username: "curated",
      source: "ADMIN",
      popularNicheId: null,
      autoActive: true,
      excludedByAdmin: false,
    }));
    store.accounts = [account({ id: "a1", username: "curated" })];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.skippedAdminOwned).toBe(1);
    expect(result.created).toBe(0);
    expect(result.updated).toBe(0);
    expect(prismaMock.publicCreator.update).not.toHaveBeenCalled();
    expect(prismaMock.publicCreator.create).not.toHaveBeenCalled();
  });

  it("respects excludedByAdmin — refreshes provenance but the row stays excluded (isPopular untouched by the reconciler)", async () => {
    seedCreator(creator({
      id: "pc-excl",
      platform: "INSTAGRAM",
      username: "removed",
      source: "PLATFORM",
      popularNicheId: null,
      autoActive: false, // was churned or otherwise deactivated previously
      excludedByAdmin: true,
    }));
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
    seedCreator(creator({
      id: "pc-1",
      platform: "INSTAGRAM",
      username: "churnme",
      source: "PLATFORM",
      popularNicheId: null,
      autoActive: true,
      excludedByAdmin: false,
    }));
    store.accounts = []; // the backing account is gone (disconnected/deleted)

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.churned).toBe(1);
    expect(store.updateManyCalls[0]).toMatchObject({
      data: { autoActive: false, isPopular: false },
    });
  });

  it("does NOT churn an ADMIN row even with no backing account", async () => {
    seedCreator(creator({
      id: "pc-admin",
      platform: "INSTAGRAM",
      username: "handpicked",
      source: "ADMIN",
      popularNicheId: null,
      autoActive: true,
      excludedByAdmin: false,
    }));
    store.accounts = [];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.churned).toBe(0);
    expect(store.updateManyCalls).toHaveLength(0);
  });

  it("a disconnected account (disconnectedAt set) is excluded from the active set and its row churns", async () => {
    seedCreator(creator({
      id: "pc-1",
      platform: "TIKTOK",
      username: "gone",
      source: "PLATFORM",
      popularNicheId: null,
      autoActive: true,
      excludedByAdmin: false,
    }));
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

  // ─── The 74-duplicate fork (2026-07-26 regression suite) ─────────────────
  //
  // Every test in this block FAILS against the pre-fix implementation, which
  // looked its row up with `findUnique({ platform_username: { platform,
  // username: raw.toLowerCase() } })` — an exact-case lookup against a
  // case-SENSITIVE Postgres unique index — and had no handle-shape guard.

  it("ADOPTS a Title-Case ADMIN row instead of forking a lowercase twin", async () => {
    // This is the exact shape of all 74 production duplicates: a legacy
    // ADMIN row written by an older producer that stored the raw
    // ConnectedAccount.username, and a connected account whose username
    // lower-cases onto it.
    seedCreator(
      creator({
        id: "pc-admin",
        platform: "TIKTOK",
        username: "Rence",
        source: "ADMIN",
      }),
    );
    store.accounts = [account({ id: "a1", platform: "TIKTOK", username: "Rence" })];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.created).toBe(0);
    expect(result.skippedAdminOwned).toBe(1);
    expect(prismaMock.publicCreator.create).not.toHaveBeenCalled();
    expect(store.creators.length).toBe(1);
  });

  it("folds TRAILING WHITESPACE too — `lower()` alone left two production pairs behind", async () => {
    // YOUTUBE "Lokiemployed " (an untrimmed YouTube channel title) vs
    // "lokiemployed". A case-only fold does not collapse these.
    seedCreator(
      creator({
        id: "pc-admin",
        platform: "TIKTOK",
        username: "Jiro ",
        source: "ADMIN",
      }),
    );
    store.accounts = [account({ id: "a1", platform: "TIKTOK", username: "Jiro " })];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.created).toBe(0);
    expect(result.skippedAdminOwned).toBe(1);
    expect(store.creators.length).toBe(1);
  });

  it("adopts an existing PLATFORM row across a case difference and fills its displayName", async () => {
    seedCreator(
      creator({
        id: "pc-1",
        platform: "TIKTOK",
        username: "henryscreations",
        source: "PLATFORM",
      }),
    );
    store.accounts = [
      account({ id: "a1", platform: "TIKTOK", username: "HENRYSCreations" }),
    ];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.created).toBe(0);
    expect(result.updated).toBe(1);
    const update = store.updated.find((u) => u.id === "pc-1");
    expect(update!.data).toMatchObject({ displayName: "HENRYSCreations" });
  });

  it("never overwrites a displayName the row already has", async () => {
    seedCreator(
      creator({
        id: "pc-1",
        platform: "TIKTOK",
        username: "henryscreations",
        displayName: "Henry's Creations",
      }),
    );
    store.accounts = [
      account({ id: "a1", platform: "TIKTOK", username: "HENRYSCreations" }),
    ];

    await reconcileConnectedAccountsIntoPopularCreators();

    const update = store.updated.find((u) => u.id === "pc-1");
    expect(update!.data).not.toHaveProperty("displayName");
  });

  it("REFUSES to mint a row for a YouTube channel title — no fabricated handle", async () => {
    // app/api/oauth/youtube/callback/route.ts stores `snippet.title` as the
    // ConnectedAccount username. Before the fix this became a PublicCreator
    // "handle" that could never be scraped and could never render a link.
    store.accounts = [
      account({ id: "a1", platform: "YOUTUBE", username: "Creating Digital Art with Ryan" }),
    ];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.created).toBe(0);
    expect(result.skippedUnresolvableHandle).toBe(1);
    expect(prismaMock.publicCreator.create).not.toHaveBeenCalled();
  });

  it("REFUSES to mint a row for a Post-for-Me `spc_` placeholder id", async () => {
    store.accounts = [
      account({ id: "a1", platform: "TIKTOK", username: "spc_zN5IuhJMvD6U" }),
    ];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.created).toBe(0);
    expect(result.skippedUnresolvableHandle).toBe(1);
    expect(prismaMock.publicCreator.create).not.toHaveBeenCalled();
  });

  it("prefers the provider's own displayName over the raw username string", async () => {
    store.accounts = [
      account({
        id: "a1",
        platform: "TIKTOK",
        username: "ssina9",
        displayName: "Sina",
      }),
    ];

    await reconcileConnectedAccountsIntoPopularCreators();

    expect(store.created[0]).toMatchObject({
      username: "ssina9",
      displayName: "Sina",
    });
  });

  it("does NOT churn a legacy row just because its account is no longer creatable today", async () => {
    // The shape guard is on the CREATE path only. Churn asks "is the backing
    // account still live?", never "would we create this row today?" — folding
    // the guard into churn would deactivate (and force isPopular:false on)
    // every `spc_*` and channel-title row a previous, looser tick created, on
    // the very first tick after deploy.
    seedCreator(
      creator({
        id: "pc-spc",
        platform: "TIKTOK",
        username: "spc_zn5iuhjmvd6u",
        source: "PLATFORM",
      }),
    );
    store.accounts = [
      account({ id: "a1", platform: "TIKTOK", username: "spc_zN5IuhJMvD6U" }),
    ];

    const result = await reconcileConnectedAccountsIntoPopularCreators();

    expect(result.skippedUnresolvableHandle).toBe(1);
    expect(result.churned).toBe(0);
    expect(prismaMock.publicCreator.updateMany).not.toHaveBeenCalled();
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
        username: "creator1_tt",
        platform: "TIKTOK",
        campaignId: "camp-no-niche",
        createdAt: new Date("2026-01-05T00:00:00Z"),
      }),
      // Sibling connected FIRST (oldest) — its campaign DOES resolve.
      account({
        id: "a3",
        userId: "u1",
        username: "creator1_yt",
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
    seedCreator(creator({
      id: "pc-1",
      platform: "INSTAGRAM",
      username: "already_niched",
      source: "PLATFORM",
      popularNicheId: "niche-existing",
      autoActive: true,
      excludedByAdmin: false,
    }));
    store.accounts = [
      account({ id: "a1", username: "already_niched", campaignId: "camp-other" }),
    ];
    resolveCampaignNicheIdMock.mockResolvedValue("niche-other");

    await reconcileConnectedAccountsIntoPopularCreators();

    const update = store.updated.find((u) => u.id === "pc-1");
    expect(update!.data).not.toHaveProperty("popularNicheId");
  });
});

describe("reconcileConnectedAccountsIntoPopularCreators — scoped (immediate hook) mode", () => {
  it("reconciles only the given account, no churn scan", async () => {
    seedCreator(creator({
      id: "pc-stale",
      platform: "INSTAGRAM",
      username: "stale",
      source: "PLATFORM",
      popularNicheId: null,
      autoActive: true,
      excludedByAdmin: false,
    }));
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
        skippedUnresolvableHandle: 0,
      });
    }
  });
});

describe("reconcileConnectedAccountsIntoPopularCreators — the rail (tracking-only accounts)", () => {
  const tracking = (id: string, username: string) =>
    account({ id, username, accessToken: "", provider: "PUBLIC_HANDLE" });

  it("a PUBLIC_HANDLE account never creates a pool row", async () => {
    store.accounts = [tracking("t1", "coach_typed")];
    const result = await reconcileConnectedAccountsIntoPopularCreators();
    expect(result.scannedAccounts).toBe(0);
    expect(result.created).toBe(0);
    expect(store.created).toHaveLength(0);
  });

  it("a token-less partner row never creates one either", async () => {
    store.accounts = [account({ id: "p1", username: "partner_handle", accessToken: "", provider: "PARTNER" })];
    const result = await reconcileConnectedAccountsIntoPopularCreators();
    expect(result.created).toBe(0);
  });

  it("a login row beside it still creates its own row", async () => {
    store.accounts = [tracking("t1", "coach_typed"), account({ id: "a1", username: "real_login" })];
    const result = await reconcileConnectedAccountsIntoPopularCreators();
    expect(result.created).toBe(1);
    expect(store.created[0]).toMatchObject({ username: "real_login" });
  });

  it("a PUBLIC_HANDLE account does not keep a pool row alive", async () => {
    seedCreator(creator({ id: "pc-t", username: "coach_typed" }));
    store.accounts = [tracking("t1", "coach_typed")];
    const result = await reconcileConnectedAccountsIntoPopularCreators();
    expect(result.churned).toBe(1);
  });

  it("a live legacy partner row DOES keep its existing pool row (no mass demotion)", async () => {
    seedCreator(creator({ id: "pc-p", username: "partner_handle" }));
    store.accounts = [account({ id: "p1", username: "partner_handle", accessToken: "", provider: "PARTNER" })];
    const result = await reconcileConnectedAccountsIntoPopularCreators();
    expect(result.churned).toBe(0);
  });

  it("scoped mode no-ops for a PUBLIC_HANDLE account", async () => {
    store.accounts = [tracking("t1", "coach_typed")];
    const result = await reconcileConnectedAccountsIntoPopularCreators({ connectedAccountId: "t1" });
    expect(result.scannedAccounts).toBe(0);
    expect(store.created).toHaveLength(0);
  });
});
