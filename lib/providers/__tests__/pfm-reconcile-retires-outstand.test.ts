/**
 * A RECONNECT THROUGH POST FOR ME MUST CLEAR THE "NEEDS RECONNECT" BADGE.
 *
 * Production report (2026-08-23): "I reconnected my accounts that I connected
 * with postforme to outsand so now it's back to postforme but the connect
 * again tag is still there."
 *
 * The seam is asymmetric. The Outstand callback (deleted with the provider in
 * PR #1509) called `retireSupersededAccounts` on every connect, so
 * PFM → Outstand retired the old Post-for-Me row. The return leg does not:
 * `reconcilePfmAccounts` — the
 * ONE path every Post-for-Me connect and sync goes through — retired nothing
 * across providers. Its only sweep is scoped `provider: "POST_FOR_ME"`.
 *
 * So the OUTSTAND row survives with `disconnectedAt: null`, and
 * `isAccountTokenExpired` reports every row on a RETIRED_PROVIDER dead no
 * matter what its timestamps say — a permanent "Needs Reconnect" badge on an
 * account the creator has already successfully reconnected. That badge also
 * bars the row from composer selection, so a stuck flag can quietly stop
 * posts going out.
 *
 * The rule this locks down is the user-visible one, not the wiring: after a
 * successful Post-for-Me reconnect, NO live row for that handle reports as
 * needing reconnection. `retireSupersededAccounts` is therefore driven for
 * real here (against an in-memory table), not mocked out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAccountTokenExpired } from "@/lib/accounts/token-expired";

type Row = {
  id: string;
  userId: string;
  platform: string;
  username: string;
  provider: string;
  platformUserId: string;
  providerAccountId: string | null;
  campaignId: string | null;
  disconnectedAt: Date | null;
  tokenExpiresAt: Date | null;
  needsReauthAt: Date | null;
};

/** The whole ConnectedAccount table, for one user, for one test. */
let table: Row[] = [];

const mockAxiosGet = vi.fn();

/**
 * A deliberately tiny `where` matcher — only the shapes pfm-reconcile and
 * retire-superseded actually use: scalar equality, `{ not: x }`, `{ in: [] }`,
 * `{ notIn: [] }`.
 */
function matches(row: Row, where: Record<string, unknown> = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = (row as unknown as Record<string, unknown>)[key];
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      if ("not" in c) return c.not === null ? value !== null : value !== c.not;
      if ("in" in c) return (c.in as unknown[]).includes(value);
      if ("notIn" in c) return !(c.notIn as unknown[]).includes(value);
      return true;
    }
    return value === cond;
  });
}

const connectedAccount = {
  findUnique: vi.fn(async ({ where }: { where: Record<string, never> }) => {
    const key = where.userId_platform_platformUserId as unknown as
      | { userId: string; platform: string; platformUserId: string }
      | undefined;
    if (!key) return null;
    return (
      table.find(
        (r) =>
          r.userId === key.userId &&
          r.platform === key.platform &&
          r.platformUserId === key.platformUserId,
      ) ?? null
    );
  }),
  findFirst: vi.fn(async () => null),
  findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> }) =>
    table.filter((r) => matches(r, where)),
  ),
  upsert: vi.fn(
    async ({
      where,
      create,
      update,
    }: {
      where: Record<string, never>;
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }) => {
      const key = where.userId_platform_platformUserId as unknown as {
        userId: string;
        platform: string;
        platformUserId: string;
      };
      const existing = table.find(
        (r) =>
          r.userId === key.userId &&
          r.platform === key.platform &&
          r.platformUserId === key.platformUserId,
      );
      if (existing) {
        Object.assign(existing, update);
        return { ...existing };
      }
      const row = {
        id: `local-${table.length + 1}`,
        campaignId: null,
        providerAccountId: null,
        disconnectedAt: null,
        tokenExpiresAt: null,
        needsReauthAt: null,
      } as Row;
      Object.assign(row, create);
      table.push(row);
      return { ...row };
    },
  ),
  update: vi.fn(
    async ({
      where,
      data,
    }: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => {
      const row = table.find((r) => r.id === where.id);
      if (row) Object.assign(row, data);
      return { ...(row as Row) };
    },
  ),
  updateMany: vi.fn(
    async ({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      const hit = table.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    },
  ),
};

const postTarget = {
  findMany: vi.fn(async () => []),
  updateMany: vi.fn(async () => ({ count: 0 })),
};

vi.mock("axios", () => ({
  default: { get: (...args: unknown[]) => mockAxiosGet(...args) },
  isAxiosError: (err: unknown): boolean =>
    Boolean(
      err &&
        typeof err === "object" &&
        (err as { isAxiosError?: boolean }).isAxiosError === true,
    ),
}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount,
    postTarget,
    campaign: { findFirst: vi.fn(async () => null) },
    platformPost: { findFirst: vi.fn(async () => null) },
  },
}));
vi.mock("@/lib/encrypt", () => ({ encrypt: (v: string) => `encrypted:${v}` }));
vi.mock("@/lib/queue", () => ({
  matchJobId: (u: string) => `match:${u}`,
  matchQueue: { add: vi.fn() },
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
}));
vi.mock("@/lib/providers/post-for-me", () => ({
  postForMeProvider: { syncPosts: vi.fn() },
}));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: vi.fn() }));

const ORIGINAL_ENV = process.env;

/**
 * The owner's real INSTAGRAM pair, from the ripple_live_copy snapshot: one
 * Post-for-Me row (platformUserId 17841480208600071) and one Outstand row for
 * the SAME handle with a different provider id (28098229906456384), both live.
 */
function seedInstagramPair(): void {
  table = [
    {
      id: "pfm-row",
      userId: "user-1",
      platform: "INSTAGRAM",
      username: "writingwitheason",
      provider: "POST_FOR_ME",
      platformUserId: "17841480208600071",
      providerAccountId: "sa_ig",
      campaignId: null,
      disconnectedAt: new Date("2026-08-20T22:30:00Z"),
      tokenExpiresAt: null,
      needsReauthAt: null,
    },
    {
      id: "outstand-row",
      userId: "user-1",
      platform: "INSTAGRAM",
      username: "writingwitheason",
      provider: "OUTSTAND",
      platformUserId: "28098229906456384",
      providerAccountId: "os_ig",
      campaignId: "camp-1",
      disconnectedAt: null,
      tokenExpiresAt: null,
      needsReauthAt: null,
    },
  ];

  mockAxiosGet.mockResolvedValue({
    data: {
      data: [
        {
          id: "sa_ig",
          platform: "instagram",
          username: "writingwitheason",
          user_id: "17841480208600071",
          status: "connected",
        },
      ],
    },
  });
}

/** Every live row for the handle, as the accounts list would return them. */
function liveRows(): Row[] {
  return table.filter(
    (r) => r.disconnectedAt === null && r.platform === "INSTAGRAM",
  );
}

describe("Post-for-Me reconnect clears the Needs Reconnect badge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm-key" };
    seedInstagramPair();
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    vi.resetModules();
  });

  it("retires the superseded Outstand row so no live row reports as expired", async () => {
    const { reconcilePfmAccounts } = await import("../pfm-reconcile");

    await reconcilePfmAccounts({
      userId: "user-1",
      attachCampaignId: "camp-1",
      connectedPlatform: "INSTAGRAM",
      providerAccountIds: ["sa_ig"],
    });

    const live = liveRows();

    // The reconnected Post-for-Me row is back, and it is the ONLY live row.
    expect(live.map((r) => r.provider)).toEqual(["POST_FOR_ME"]);

    // THE RULE: an account just successfully reconnected does not show as
    // needing reconnection.
    expect(live.map((r) => isAccountTokenExpired(r))).toEqual([false]);
  });

  it("leaves a same-provider sibling alone (never merges two real accounts)", async () => {
    // A SECOND, genuinely different Instagram account under the same provider.
    // `findSupersededAccounts`'s provider safety rail must keep it live.
    table.push({
      id: "pfm-sibling",
      userId: "user-1",
      platform: "INSTAGRAM",
      username: "writingwitheason",
      provider: "POST_FOR_ME",
      platformUserId: "99999999999",
      providerAccountId: "sa_ig_other",
      campaignId: null,
      disconnectedAt: null,
      tokenExpiresAt: null,
      needsReauthAt: null,
    });
    mockAxiosGet.mockResolvedValue({
      data: {
        data: [
          {
            id: "sa_ig",
            platform: "instagram",
            username: "writingwitheason",
            user_id: "17841480208600071",
            status: "connected",
          },
          {
            id: "sa_ig_other",
            platform: "instagram",
            username: "writingwitheason",
            user_id: "99999999999",
            status: "connected",
          },
        ],
      },
    });

    const { reconcilePfmAccounts } = await import("../pfm-reconcile");
    await reconcilePfmAccounts({
      userId: "user-1",
      attachCampaignId: null,
      connectedPlatform: null,
    });

    expect(table.find((r) => r.id === "pfm-sibling")!.disconnectedAt).toBeNull();
    expect(
      table.find((r) => r.id === "outstand-row")!.disconnectedAt,
    ).not.toBeNull();
  });
});
