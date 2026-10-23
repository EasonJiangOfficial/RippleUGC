/**
 * One YouTube connect binds ONE channel (owner, 2026-10-23: "When I connect to
 * a specific YouTube account, it connects to all of them for the same
 * campaign" / "it shows multiple blocks of YouTube channels connected to the
 * same UGC deal").
 *
 * THE BUG: #1849 limited the per-platform slot block in reconcilePfmAccounts
 * to Facebook, so for every other platform the UNSCOPED connect poll
 * (POST /api/accounts/sync-from-pfm?attach=true&platform=youtube — it has no
 * PFM account ids) adopted EVERY unassigned or soft-disconnected channel of
 * the creator's Post for Me user onto the deal. One block per row is what the
 * deal page renders, so one connect showed every channel.
 *
 * A deal may still hold several accounts on one platform: a SCOPED reconcile
 * (the OAuth callback naming the exact PFM account) attaches that account even
 * when the deal already has one, and nothing is ever evicted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockAxiosGet = vi.fn();
const mockFindUnique = vi.fn();
const mockFindFirst = vi.fn();
const mockFindMany = vi.fn().mockResolvedValue([]);
const mockUpsert = vi.fn();
const mockUpdate = vi.fn();
const mockUpdateMany = vi.fn();

vi.mock("axios", () => ({
  default: { get: (...args: unknown[]) => mockAxiosGet(...args) },
  isAxiosError: () => false,
}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
      findMany: (...args: unknown[]) => mockFindMany(...args),
      upsert: (...args: unknown[]) => mockUpsert(...args),
      update: (...args: unknown[]) => mockUpdate(...args),
      updateMany: (...args: unknown[]) => mockUpdateMany(...args),
    },
    campaign: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
    platformPost: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));
vi.mock("@/lib/encrypt", () => ({ encrypt: (v: string) => `encrypted:${v}` }));
vi.mock("@/lib/queue", () => ({ matchJobId: (u: string) => `match:${u}`, matchQueue: { add: vi.fn() } }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }) }));
vi.mock("@/lib/providers/post-for-me", () => ({ postForMeProvider: { syncPosts: vi.fn() } }));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: vi.fn() }));

const ORIGINAL_ENV = process.env;
type Row = { id: string; platform: string; provider: string; campaignId: string | null; disconnectedAt: Date | null };

/** PFM lists these YouTube channels; `rows` are the local rows by channel id. */
function seed(channels: string[], rows: Record<string, Row | null>, dealHolder: { id: string } | null) {
  mockAxiosGet.mockResolvedValue({
    data: { data: channels.map((c) => ({ id: `sa_${c}`, platform: "youtube", username: c, user_id: c, status: "connected" })) },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mockFindUnique.mockImplementation(async (a: any) => rows[a.where.userId_platform_platformUserId.platformUserId] ?? null);
  mockFindFirst.mockResolvedValue(dealHolder);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mockUpsert.mockImplementation(async (a: any) => ({
    id: `${a.where.userId_platform_platformUserId.platformUserId}-row`,
    platform: "YOUTUBE",
    username: "c",
    campaignId: a.update?.campaignId ?? a.create?.campaignId ?? null,
  }));
  mockUpdateMany.mockResolvedValue({ count: 0 });
}

/** Channel ids the reconcile wrote `campaignId: "deal-1"` for. */
function attached(): string[] {
  return mockUpsert.mock.calls
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .filter(([a]: any[]) => (a.update?.campaignId ?? a.create?.campaignId) === "deal-1")
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .map(([a]: any[]) => a.where.userId_platform_platformUserId.platformUserId);
}

const orphan = (id: string): Row => ({ id, platform: "YOUTUBE", provider: "POST_FOR_ME", campaignId: null, disconnectedAt: null });

async function run(providerAccountIds?: string[]) {
  const { reconcilePfmAccounts } = await import("../pfm-reconcile");
  return reconcilePfmAccounts({
    userId: "user-1",
    attachCampaignId: "deal-1",
    connectedPlatform: "YOUTUBE",
    ...(providerAccountIds ? { providerAccountIds } : {}),
  });
}

describe("reconcilePfmAccounts — one YouTube connect binds one channel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test" };
  });
  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("the unscoped connect poll never adopts the creator's other channels once the deal has its channel (the reported bug)", async () => {
    // The webhook already bound the picked channel; three older channels of
    // the same PFM user sit unassigned. Production 2026-10-23: 3 such rows.
    seed(["picked", "old-a", "old-b", "old-c"], {
      picked: { ...orphan("picked-row"), campaignId: "deal-1" },
      "old-a": orphan("a-row"),
      "old-b": orphan("b-row"),
      "old-c": { ...orphan("c-row"), disconnectedAt: new Date("2026-10-01") },
    }, { id: "picked-row" });
    await run();
    expect(attached()).toEqual([]);
    // A soft-disconnected loser comes back unassigned, never on a stale deal.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = mockUpsert.mock.calls.find(([a]: any[]) => a.where.userId_platform_platformUserId.platformUserId === "old-c")![0];
    expect(c.update.campaignId).toBeNull();
    // Nothing is ever evicted from the deal.
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("the unscoped poll fills an EMPTY deal with exactly one channel, never all of them", async () => {
    seed(["old-a", "old-b", "old-c"], { "old-a": orphan("a-row"), "old-b": orphan("b-row"), "old-c": orphan("c-row") }, null);
    await run();
    expect(attached()).toHaveLength(1);
  });

  it("a brand-new channel (no row yet) attaches on the unscoped poll even when the deal already has a channel — no eviction", async () => {
    seed(["picked", "old-a"], { picked: null, "old-a": orphan("a-row") }, { id: "existing-row" });
    await run();
    expect(attached()).toEqual(["picked"]);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("a SCOPED reconcile attaches exactly the named channel, alongside the deal's existing one", async () => {
    seed(["picked", "old-a"], { picked: orphan("p-row"), "old-a": orphan("a-row") }, { id: "existing-row" });
    await run(["sa_picked"]);
    expect(attached()).toEqual(["picked"]);
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});
