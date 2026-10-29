/**
 * A channel converted to YOUTUBE_DIRECT is STILL connected at Post for Me, so
 * it is still in every reconcile's PFM list. Reconcile runs on every /accounts
 * and UGC deal page mount, and the connect poll fires it with
 * `platform=YOUTUBE` right after the direct reconnect itself. Without the guard
 * it would turn the converted row straight back into a Post for Me row with a
 * placeholder token. Off, Post for Me wins again — that is the rollback.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };
let table: Row[] = [];
const mockAxiosGet = vi.fn();

function matches(row: Row, where: Record<string, unknown> = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      if ("not" in c) return c.not === null ? value !== null : value !== c.not;
      if ("in" in c) return (c.in as unknown[]).includes(value);
      if ("notIn" in c) return !(c.notIn as unknown[]).includes(value);
      return true;
    }
    return (value ?? null) === cond;
  });
}

const byKey = (k: { userId: string; platform: string; platformUserId: string }) =>
  table.find(
    (r) => r.userId === k.userId && r.platform === k.platform && r.platformUserId === k.platformUserId,
  );

const connectedAccount = {
  findUnique: vi.fn(async ({ where }: any) => {
    const r = byKey(where.userId_platform_platformUserId);
    return r ? { ...r } : null;
  }),
  findFirst: vi.fn(async () => null),
  findMany: vi.fn(async ({ where }: any) => table.filter((r) => matches(r, where))),
  upsert: vi.fn(async ({ where, create, update }: any) => {
    const r = byKey(where.userId_platform_platformUserId);
    if (r) {
      Object.assign(r, update);
      return { ...r };
    }
    const row = { id: `local-${table.length + 1}`, disconnectedAt: null, ...create };
    table.push(row);
    return { ...row };
  }),
  update: vi.fn(async ({ where, data }: any) => {
    const r = table.find((x) => x.id === where.id)!;
    Object.assign(r, data);
    return { ...r };
  }),
  updateMany: vi.fn(async ({ where, data }: any) => {
    const hit = table.filter((r) => matches(r, where));
    hit.forEach((r) => Object.assign(r, data));
    return { count: hit.length };
  }),
};

vi.mock("axios", () => ({
  default: { get: (...a: unknown[]) => mockAxiosGet(...a) },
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
vi.mock("@/lib/queue", () => ({ matchJobId: (u: string) => `match:${u}`, matchQueue: { add: vi.fn() } }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }) }));
vi.mock("@/lib/providers/post-for-me", () => ({ postForMeProvider: { syncPosts: vi.fn() } }));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: vi.fn() }));

const CHANNEL = "UCaaaaaaaaaaaaaaaaaaaaaa";

function seed() {
  table = [
    {
      id: "ca_yt",
      userId: "u1",
      platform: "YOUTUBE",
      platformUserId: CHANNEL,
      username: "My Channel",
      provider: "YOUTUBE_DIRECT",
      providerAccountId: "spc_yt",
      accessToken: "gcm:direct-access",
      refreshToken: "gcm:direct-refresh",
      tokenExpiresAt: new Date("2026-10-16T20:00:00Z"),
      campaignId: "camp_1",
      disconnectedAt: null,
    },
    {
      id: "ca_ig",
      userId: "u1",
      platform: "INSTAGRAM",
      platformUserId: "1784",
      username: "ig",
      provider: "POST_FOR_ME",
      providerAccountId: "spc_ig",
      accessToken: "encrypted:pfm:spc_ig",
      campaignId: null,
      disconnectedAt: null,
    },
  ];
  mockAxiosGet.mockResolvedValue({
    data: {
      data: [
        { id: "spc_yt", platform: "youtube", username: "My Channel", user_id: CHANNEL, status: "connected" },
        { id: "spc_ig", platform: "instagram", username: "ig", user_id: "1784", status: "connected" },
      ],
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("POST_FOR_ME_API_KEY", "pfm-key");
  seed();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function reconcile(connectedPlatform: "YOUTUBE" | null) {
  const { reconcilePfmAccounts } = await import("@/lib/providers/pfm-reconcile");
  return reconcilePfmAccounts({ userId: "u1", attachCampaignId: null, connectedPlatform });
}

describe("reconcilePfmAccounts and a YOUTUBE_DIRECT row", () => {
  it.each(["quota", "all"])(
    "%s: the connect poll's platform=YOUTUBE reconcile leaves the converted row alone",
    async (mode) => {
      vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", mode);
      const res = await reconcile("YOUTUBE");

      expect(table.find((r) => r.id === "ca_yt")).toMatchObject({
        provider: "YOUTUBE_DIRECT",
        accessToken: "gcm:direct-access",
        refreshToken: "gcm:direct-refresh",
        campaignId: "camp_1",
        disconnectedAt: null,
      });
      expect(res.updated.map((r) => r.id)).toEqual(["ca_ig"]);
      // The other platforms still reconcile normally.
      expect(connectedAccount.upsert).toHaveBeenCalledTimes(1);
      // It still counts as "the YouTube channel is there", so no wrong_platform.
      expect(res.requestedPlatformPresent).toBe(true);
    },
  );

  it("quota: a passive page-mount reconcile leaves it alone too", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "quota");
    await reconcile(null);
    expect(table.find((r) => r.id === "ca_yt")!.provider).toBe("YOUTUBE_DIRECT");
  });

  it("quota: the disconnect-heal sweep never touches it, even when PFM drops the channel", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "quota");
    mockAxiosGet.mockResolvedValue({
      data: { data: [{ id: "spc_ig", platform: "instagram", username: "ig", user_id: "1784", status: "connected" }] },
    });
    await reconcile(null);
    expect(table.find((r) => r.id === "ca_yt")!.disconnectedAt).toBeNull();
  });

  it("does not retire a direct channel when PFM lists another UC id with the same title", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "all");
    mockAxiosGet.mockResolvedValue({ data: { data: [{ id: "spc_other", platform: "youtube", username: "My Channel", user_id: "UCbbbbbbbbbbbbbbbbbbbbbb", status: "connected" }] } });
    await reconcile(null);
    expect(table.find((r) => r.id === "ca_yt")).toMatchObject({ provider: "YOUTUBE_DIRECT", campaignId: "camp_1", disconnectedAt: null });
    expect(table.find((r) => r.platformUserId === "UCbbbbbbbbbbbbbbbbbbbbbb")).toMatchObject({ provider: "POST_FOR_ME" });
  });

  it("a direct conversion after the initial read wins and emits no stale updated row", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "all");
    const yt = table.find((r) => r.id === "ca_yt")!;
    yt.provider = "POST_FOR_ME";
    const original = connectedAccount.upsert.getMockImplementation()!;
    connectedAccount.upsert.mockImplementationOnce(async (args: any) => {
      Object.assign(yt, { provider: "YOUTUBE_DIRECT", accessToken: "fresh-direct-token" });
      return original(args);
    });
    const result = await reconcile("YOUTUBE");
    expect(yt).toMatchObject({ provider: "YOUTUBE_DIRECT", accessToken: "fresh-direct-token", campaignId: "camp_1", disconnectedAt: null });
    expect(result.updated.map((r) => r.id)).not.toContain("ca_yt");
  });

  it("off: Post for Me wins again, exactly as before the rollout (the rollback)", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "off");
    await reconcile("YOUTUBE");
    expect(table.find((r) => r.id === "ca_yt")).toMatchObject({
      provider: "POST_FOR_ME",
      accessToken: "encrypted:pfm:spc_yt",
    });
  });
});
