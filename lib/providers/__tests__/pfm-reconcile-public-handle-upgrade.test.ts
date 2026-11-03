/**
 * D10 on the Post for Me rail: every account reconcilePfmAccounts writes (the
 * PFM callback, sync-from-pfm, passive page mounts) asks to retire a
 * tracking-only row for the same handle, with the username it STORED and the
 * row it wrote. The retire itself is unit-tested in
 * lib/connected-account/__tests__/public-handle-upgrade.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
};

let table: Row[] = [];
const mockAxiosGet = vi.fn();
const mockRetirePublicHandle = vi.fn();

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

type Key = { userId: string; platform: string; platformUserId: string };
const byKey = (key: Key) =>
  table.find(
    (r) =>
      r.userId === key.userId &&
      r.platform === key.platform &&
      r.platformUserId === key.platformUserId,
  );

const connectedAccount = {
  findUnique: vi.fn(async ({ where }: { where: { userId_platform_platformUserId?: Key } }) =>
    where.userId_platform_platformUserId ? (byKey(where.userId_platform_platformUserId) ?? null) : null,
  ),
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
      where: { userId_platform_platformUserId: Key };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }) => {
      const existing = byKey(where.userId_platform_platformUserId);
      if (existing) {
        Object.assign(existing, update);
        return { ...existing };
      }
      const row = {
        id: `local-${table.length + 1}`,
        campaignId: null,
        providerAccountId: null,
        disconnectedAt: null,
      } as Row;
      Object.assign(row, create);
      table.push(row);
      return { ...row };
    },
  ),
  update: vi.fn(async () => ({})),
  updateMany: vi.fn(
    async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const hit = table.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    },
  ),
};

vi.mock("axios", () => ({
  default: { get: (...args: unknown[]) => mockAxiosGet(...args) },
  isAxiosError: () => false,
}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount,
    postTarget: { findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 0 })) },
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
vi.mock("@/lib/connected-account/public-handle-upgrade", () => ({
  retireMatchingPublicHandleAfterConnect: (...args: unknown[]) =>
    mockRetirePublicHandle(...args),
}));

const ORIGINAL_ENV = process.env;

function pfmList(accounts: Array<Record<string, unknown>>) {
  mockAxiosGet.mockResolvedValue({ data: { data: accounts } });
}

describe("reconcilePfmAccounts retires a tracking-only row for each login it writes (D10)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm-key" };
    table = [];
    mockRetirePublicHandle.mockResolvedValue({
      retiredAccountIds: [],
      movedCampaignId: null,
      failed: false,
    });
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    vi.resetModules();
  });

  it("passes the stored username and the written row, per account", async () => {
    pfmList([
      { id: "sa_ig", platform: "instagram", username: "maya.ugc", user_id: "1784", status: "connected" },
      {
        id: "sa_tt",
        platform: "tiktok",
        username: "Maya Display Name",
        user_id: "tt-open",
        status: "connected",
        metadata: { unique_id: "maya_tt" },
      },
    ]);
    const { reconcilePfmAccounts } = await import("../pfm-reconcile");

    await reconcilePfmAccounts({ userId: "student-1", attachCampaignId: null, connectedPlatform: null });

    const ig = table.find((r) => r.platform === "INSTAGRAM")!;
    const tt = table.find((r) => r.platform === "TIKTOK")!;
    expect(mockRetirePublicHandle).toHaveBeenCalledTimes(2);
    expect(mockRetirePublicHandle).toHaveBeenCalledWith({
      userId: "student-1",
      platform: "INSTAGRAM",
      username: "maya.ugc",
      loginAccountId: ig.id,
    });
    // TikTok: the @handle, never PFM's display name.
    expect(mockRetirePublicHandle).toHaveBeenCalledWith({
      userId: "student-1",
      platform: "TIKTOK",
      username: "maya_tt",
      loginAccountId: tt.id,
    });
  });

  it("also runs on a scoped reconnect of an existing row", async () => {
    table.push({
      id: "ca_ig",
      userId: "student-1",
      platform: "INSTAGRAM",
      username: "maya.ugc",
      provider: "POST_FOR_ME",
      platformUserId: "1784",
      providerAccountId: "sa_ig",
      campaignId: "deal_a",
      disconnectedAt: new Date("2026-11-01T00:00:00Z"),
    });
    pfmList([{ id: "sa_ig", platform: "instagram", username: "maya.ugc", user_id: "1784", status: "connected" }]);
    const { reconcilePfmAccounts } = await import("../pfm-reconcile");

    await reconcilePfmAccounts({
      userId: "student-1",
      attachCampaignId: null,
      connectedPlatform: "INSTAGRAM",
      providerAccountIds: ["sa_ig"],
    });

    expect(mockRetirePublicHandle).toHaveBeenCalledWith(
      expect.objectContaining({ platform: "INSTAGRAM", username: "maya.ugc", loginAccountId: "ca_ig" }),
    );
  });

  it("asks nothing when PFM returns no accounts", async () => {
    pfmList([]);
    const { reconcilePfmAccounts } = await import("../pfm-reconcile");
    await reconcilePfmAccounts({ userId: "student-1", attachCampaignId: null, connectedPlatform: null });
    expect(mockRetirePublicHandle).not.toHaveBeenCalled();
  });
});
