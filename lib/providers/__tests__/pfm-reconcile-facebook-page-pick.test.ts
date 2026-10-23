/**
 * Facebook Page pick (owner 2026-10-22: "when I approve it approves multiple
 * accounts so there should be a selector of which one for each ugc deal").
 *
 * Meta's login grants several Pages at once and PFM returns one account per
 * Page. A campaign-scoped FACEBOOK connect that leaves MORE THAN ONE Page free
 * for the deal attaches none of them and reports `facebookPagePick`. Exactly
 * one free Page attaches as before. Every other platform is untouched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockAxiosGet = vi.fn();
const mockFindUnique = vi.fn();
const mockFindFirst = vi.fn();
const mockFindMany = vi.fn();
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
      findUnique: (...a: unknown[]) => mockFindUnique(...a),
      findFirst: (...a: unknown[]) => mockFindFirst(...a),
      findMany: (...a: unknown[]) => mockFindMany(...a),
      upsert: (...a: unknown[]) => mockUpsert(...a),
      update: (...a: unknown[]) => mockUpdate(...a),
      updateMany: (...a: unknown[]) => mockUpdateMany(...a),
    },
    campaign: { findFirst: vi.fn().mockResolvedValue(null) },
    platformPost: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));
vi.mock("@/lib/encrypt", () => ({ encrypt: (v: string) => `enc:${v}` }));
vi.mock("@/lib/queue", () => ({ matchJobId: () => "m", matchQueue: { add: vi.fn() } }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
}));
vi.mock("@/lib/providers/post-for-me", () => ({ postForMeProvider: { syncPosts: vi.fn() } }));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: vi.fn() }));
vi.mock("@/lib/accounts/retire-superseded", () => ({
  retireSupersededAccounts: vi.fn().mockResolvedValue({
    retiredAccountIds: [],
    repointedTargetIds: [],
    duplicateTargetIds: [],
  }),
}));

type Row = { id: string; campaignId: string | null; disconnectedAt: Date | null };

/** PFM list + existing local rows keyed by platformUserId. */
function seed(
  pfm: Array<{ id: string; platform: string; user_id: string }>,
  rows: Record<string, Row>,
  opts: { slotHolder?: string } = {},
) {
  mockAxiosGet.mockResolvedValue({
    data: { data: pfm.map((p) => ({ ...p, username: p.user_id, status: "connected" })) },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mockFindUnique.mockImplementation(async (args: any) => {
    const r = rows[args.where.userId_platform_platformUserId.platformUserId];
    return r ? { ...r, username: "x" } : null;
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mockFindMany.mockImplementation(async (args: any) =>
    (args.where.platformUserId.in as string[])
      .filter((pid) => rows[pid])
      .map((pid) => ({ platformUserId: pid, ...rows[pid] })),
  );
  mockFindFirst.mockResolvedValue(
    opts.slotHolder ? { id: opts.slotHolder, campaignId: "deal-B" } : null,
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mockUpsert.mockImplementation(async (args: any) => {
    const { platform, platformUserId } = args.where.userId_platform_platformUserId;
    return { id: `${platformUserId}-row`, platform, username: "x" };
  });
  mockUpdateMany.mockResolvedValue({ count: 0 });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function upsertFor(pid: string): any {
  return mockUpsert.mock.calls.find(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (c: any[]) => c[0].where.userId_platform_platformUserId.platformUserId === pid,
  )?.[0];
}

async function run(args: {
  connectedPlatform: "FACEBOOK" | "INSTAGRAM";
  attachCampaignId?: string | null;
  providerAccountIds?: string[];
}) {
  const { reconcilePfmAccounts } = await import("../pfm-reconcile");
  return reconcilePfmAccounts({
    userId: "user-1",
    attachCampaignId: args.attachCampaignId === undefined ? "deal-B" : args.attachCampaignId,
    connectedPlatform: args.connectedPlatform,
    ...(args.providerAccountIds ? { providerAccountIds: args.providerAccountIds } : {}),
  });
}

const PAGES = [
  { id: "sa_p1", platform: "facebook", user_id: "page-1" },
  { id: "sa_p2", platform: "facebook", user_id: "page-2" },
  { id: "sa_p3", platform: "facebook", user_id: "page-3" },
];

const ORIGINAL_ENV = process.env;
beforeEach(() => {
  vi.clearAllMocks();
  process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test" };
});
afterEach(() => {
  process.env = ORIGINAL_ENV;
});

describe("reconcilePfmAccounts — Facebook Page pick", () => {
  it("three new Pages from one approval → none attached, facebookPagePick", async () => {
    seed(PAGES, {});
    const result = await run({ connectedPlatform: "FACEBOOK" });

    expect(result.facebookPagePick).toBe(true);
    for (const pid of ["page-1", "page-2", "page-3"]) {
      expect(upsertFor(pid).create).not.toHaveProperty("campaignId");
      expect(upsertFor(pid).update).not.toHaveProperty("campaignId");
    }
    // Nothing evicted from the deal's slot either.
    expect(mockFindFirst).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("a Quickstart callback scoped to ONE Page still asks when the approval granted three", async () => {
    seed(PAGES, {});
    const result = await run({ connectedPlatform: "FACEBOOK", providerAccountIds: ["sa_p2"] });

    expect(result.facebookPagePick).toBe(true);
    expect(upsertFor("page-2").create).not.toHaveProperty("campaignId");
  });

  it("the deal already has a Page and a reconnect returns two free ones → the current Page stays, nothing moves", async () => {
    seed(PAGES, { "page-1": { id: "row-1", campaignId: "deal-B", disconnectedAt: null } });
    const result = await run({ connectedPlatform: "FACEBOOK" });

    expect(result.facebookPagePick).toBe(true);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(upsertFor("page-1").update).not.toHaveProperty("campaignId");
    expect(upsertFor("page-2").create).not.toHaveProperty("campaignId");
  });

  it("a single-Page connect still attaches, with no extra DB read", async () => {
    seed([PAGES[0]], {});
    const result = await run({ connectedPlatform: "FACEBOOK" });

    expect(result.facebookPagePick).toBe(false);
    expect(upsertFor("page-1").create).toMatchObject({ campaignId: "deal-B" });
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it("three Pages but only ONE free (two live on another deal) → that one attaches", async () => {
    seed(PAGES, {
      "page-1": { id: "row-1", campaignId: "deal-A", disconnectedAt: null },
      "page-2": { id: "row-2", campaignId: "deal-A", disconnectedAt: null },
    });
    const result = await run({ connectedPlatform: "FACEBOOK" });

    expect(result.facebookPagePick).toBe(false);
    expect(upsertFor("page-3").create).toMatchObject({ campaignId: "deal-B" });
    // Pages on deal A are never moved.
    expect(upsertFor("page-1").update).not.toHaveProperty("campaignId");
    expect(upsertFor("page-2").update).not.toHaveProperty("campaignId");
  });

  it("a soft-disconnected Page reconnected during a pick comes back unassigned, not on its stale deal", async () => {
    seed(PAGES, {
      "page-1": { id: "row-1", campaignId: "deal-old", disconnectedAt: new Date("2026-10-01") },
    });
    const result = await run({ connectedPlatform: "FACEBOOK" });

    expect(result.facebookPagePick).toBe(true);
    expect(upsertFor("page-1").update).toMatchObject({ campaignId: null, disconnectedAt: null });
  });

  it("a passive reconcile never counts or asks", async () => {
    seed(PAGES, {});
    const result = await run({ connectedPlatform: "FACEBOOK", attachCampaignId: null });

    expect(result.facebookPagePick).toBe(false);
    expect(mockFindMany).not.toHaveBeenCalled();
  });
});

describe("reconcilePfmAccounts — other platforms unchanged", () => {
  it("an Instagram connect returning two new accounts attaches the first, as before, and never asks", async () => {
    seed(
      [
        { id: "sa_ig1", platform: "instagram", user_id: "ig-1" },
        { id: "sa_ig2", platform: "instagram", user_id: "ig-2" },
      ],
      {},
    );
    const result = await run({ connectedPlatform: "INSTAGRAM" });

    expect(result.facebookPagePick).toBe(false);
    expect(upsertFor("ig-1").create).toMatchObject({ campaignId: "deal-B" });
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it("several Facebook Pages in the list do not stop an Instagram connect", async () => {
    seed([...PAGES, { id: "sa_ig1", platform: "instagram", user_id: "ig-1" }], {});
    const result = await run({ connectedPlatform: "INSTAGRAM" });

    expect(result.facebookPagePick).toBe(false);
    expect(upsertFor("ig-1").create).toMatchObject({ campaignId: "deal-B" });
  });
});
