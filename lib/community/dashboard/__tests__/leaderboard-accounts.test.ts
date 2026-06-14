/**
 * Unit tests for `attachLeaderboardAccounts`
 * (`lib/community/dashboard/leaderboard-accounts.ts`).
 *
 * Pinned invariants:
 *  - Only the first `limit` (default 10) entries get a handle lookup; deeper
 *    rows pass through WITHOUT an `accounts` key.
 *  - COMMUNITY scope (no brand id): the account query is NOT pinned to a
 *    campaign/brand — a member's handles span all their campaigns. BRAND
 *    scope: pinned to `campaign.brandId` (#244). Both exclude disconnected
 *    accounts and select ONLY userId/platform/username — never emails, never
 *    money.
 *  - Handles dedupe per (creator, platform, lowercased username) in a stable
 *    order; null usernames are dropped.
 *  - Inputs are never mutated (new rows out); empty input runs NO query.
 *
 * `prisma` is mocked; the real decoration logic runs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { CommunityLeaderboardEntry } from "@/lib/community/types";

const mockPrisma = vi.hoisted(() => ({
  connectedAccount: { findMany: vi.fn() },
  // buildProfileUrlMap (the profile-URL resolver) queries the latest TikTok
  // permalink per account; default to none so TikTok handles fall back to the
  // username and the existing assertions stay deterministic.
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  attachLeaderboardAccounts,
  LEADERBOARD_ACCOUNTS_LIMIT,
} from "@/lib/community/dashboard/leaderboard-accounts";

/** A ranked, money-free leaderboard entry stub. */
function entry(rank: number, creatorId: string): CommunityLeaderboardEntry {
  return {
    rank,
    creatorId,
    name: `Creator ${creatorId}`,
    image: null,
    totalViews: 1000 - rank,
    videoCount: 10 - (rank % 10),
  };
}

/** N ranked entries: creator ids "c1".."cN". */
function entries(n: number): CommunityLeaderboardEntry[] {
  return Array.from({ length: n }, (_, i) => entry(i + 1, `c${i + 1}`));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

describe("attachLeaderboardAccounts · query scoping", () => {
  it("COMMUNITY (no brand id): queries connected accounts with NO campaign pin", async () => {
    await attachLeaderboardAccounts(entries(3));
    const args = mockPrisma.connectedAccount.findMany.mock.calls[0][0];
    expect(args.where.userId.in).toEqual(["c1", "c2", "c3"]);
    expect(args.where.disconnectedAt).toBeNull();
    expect(args.where).not.toHaveProperty("campaign");
  });

  it("BRAND: pins the lookup to this brand's campaign accounts (#244)", async () => {
    await attachLeaderboardAccounts(entries(2), { scopeBrandId: "brand-z" });
    const args = mockPrisma.connectedAccount.findMany.mock.calls[0][0];
    expect(args.where.campaign).toEqual({ brandId: "brand-z" });
  });

  it("selects ONLY userId/platform/username — no emails, no money fields", async () => {
    await attachLeaderboardAccounts(entries(1));
    const args = mockPrisma.connectedAccount.findMany.mock.calls[0][0];
    // id + platformUserId are needed by the profile-URL resolver (YouTube
    // channel id / TikTok permalink lookup). Still NO emails, NO money.
    expect(args.select).toEqual({
      id: true,
      userId: true,
      platform: true,
      username: true,
      platformUserId: true,
    });
  });

  it("runs NO query for an empty leaderboard", async () => {
    const out = await attachLeaderboardAccounts([]);
    expect(out).toEqual([]);
    expect(mockPrisma.connectedAccount.findMany).not.toHaveBeenCalled();
  });

  it("runs NO query when limit is 0", async () => {
    const out = await attachLeaderboardAccounts(entries(3), { limit: 0 });
    expect(out).toHaveLength(3);
    expect(out[0]).not.toHaveProperty("accounts");
    expect(mockPrisma.connectedAccount.findMany).not.toHaveBeenCalled();
  });
});

describe("attachLeaderboardAccounts · top-N decoration", () => {
  it("decorates only the top 10 by default; deeper rows have NO accounts key", async () => {
    const out = await attachLeaderboardAccounts(entries(12));
    const args = mockPrisma.connectedAccount.findMany.mock.calls[0][0];
    expect(args.where.userId.in).toHaveLength(LEADERBOARD_ACCOUNTS_LIMIT);
    expect(args.where.userId.in).not.toContain("c11");
    expect(out[9]).toHaveProperty("accounts");
    expect(out[10]).not.toHaveProperty("accounts");
    expect(out[11]).not.toHaveProperty("accounts");
  });

  it("limit: entries.length decorates EVERY row (the all-creators rows contract)", async () => {
    const input = entries(12);
    const out = await attachLeaderboardAccounts(input, { limit: input.length });
    const args = mockPrisma.connectedAccount.findMany.mock.calls[0][0];
    expect(args.where.userId.in).toHaveLength(12);
    expect(args.where.userId.in).toContain("c12");
    // No undecorated tail — rows past the old top-10 cap carry accounts too.
    expect(out[10]).toHaveProperty("accounts");
    expect(out[11]).toHaveProperty("accounts");
  });

  it("a decorated creator with no connected accounts gets an EMPTY array", async () => {
    const out = await attachLeaderboardAccounts(entries(2));
    expect(out[0].accounts).toEqual([]);
    expect(out[1].accounts).toEqual([]);
  });

  it("maps each creator's handles, preserving the query's stable order", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { id: "a1", userId: "c1", platform: "INSTAGRAM", username: "alice.ig", platformUserId: null },
      { id: "a2", userId: "c1", platform: "TIKTOK", username: "alice.tt", platformUserId: null },
      { id: "a3", userId: "c2", platform: "TIKTOK", username: "bob.tt", platformUserId: null },
    ]);
    const out = await attachLeaderboardAccounts(entries(2));
    expect(out[0].accounts).toEqual([
      {
        platform: "INSTAGRAM",
        username: "alice.ig",
        profileUrl: "https://www.instagram.com/alice.ig/",
      },
      {
        platform: "TIKTOK",
        username: "alice.tt",
        profileUrl: "https://www.tiktok.com/@alice.tt",
      },
    ]);
    expect(out[1].accounts).toEqual([
      {
        platform: "TIKTOK",
        username: "bob.tt",
        profileUrl: "https://www.tiktok.com/@bob.tt",
      },
    ]);
  });

  it("resolves a YouTube channel-id URL (the title username would 404)", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      {
        id: "a1",
        userId: "c1",
        platform: "YOUTUBE",
        username: "Ryan Vee Thomas", // channel TITLE, not a handle
        platformUserId: "UCj2jPCdNn6f5reN4kPStkUw",
      },
    ]);
    const out = await attachLeaderboardAccounts(entries(1));
    expect(out[0].accounts).toEqual([
      {
        platform: "YOUTUBE",
        username: "Ryan Vee Thomas",
        profileUrl: "https://www.youtube.com/channel/UCj2jPCdNn6f5reN4kPStkUw",
      },
    ]);
  });

  it("resolves a TikTok handle from a permalink (display-name username would 404)", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { id: "a1", userId: "c1", platform: "TIKTOK", username: "Sina", platformUserId: "-000x" },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        connectedAccountId: "a1",
        permalinkUrl: "https://www.tiktok.com/@ssina9/video/7645105560680926495",
      },
    ]);
    const out = await attachLeaderboardAccounts(entries(1));
    expect(out[0].accounts).toEqual([
      {
        platform: "TIKTOK",
        username: "Sina",
        profileUrl: "https://www.tiktok.com/@ssina9",
      },
    ]);
  });

  it("dedupes per (platform, case-insensitive handle) and drops null usernames", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { id: "a1", userId: "c1", platform: "TIKTOK", username: "Alice", platformUserId: null },
      { id: "a2", userId: "c1", platform: "TIKTOK", username: "alice", platformUserId: null }, // case dupe
      { id: "a3", userId: "c1", platform: "INSTAGRAM", username: "alice", platformUserId: null }, // diff platform OK
      { id: "a4", userId: "c1", platform: "YOUTUBE", username: null, platformUserId: null }, // legacy row
    ]);
    const out = await attachLeaderboardAccounts(entries(1));
    expect(out[0].accounts).toEqual([
      {
        platform: "TIKTOK",
        username: "Alice",
        profileUrl: "https://www.tiktok.com/@Alice",
      },
      {
        platform: "INSTAGRAM",
        username: "alice",
        profileUrl: "https://www.instagram.com/alice/",
      },
    ]);
  });

  it("carries a FACEBOOK handle through with its own platform discriminator", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { id: "a1", userId: "c1", platform: "FACEBOOK", username: "alice.fb", platformUserId: null },
      { id: "a2", userId: "c1", platform: "INSTAGRAM", username: "alice.ig", platformUserId: null },
    ]);
    const out = await attachLeaderboardAccounts(entries(1));
    // The FB account renders an FB chip — never the old YouTube fall-through.
    expect(out[0].accounts).toEqual([
      {
        platform: "FACEBOOK",
        username: "alice.fb",
        profileUrl: "https://www.facebook.com/alice.fb",
      },
      {
        platform: "INSTAGRAM",
        username: "alice.ig",
        profileUrl: "https://www.instagram.com/alice.ig/",
      },
    ]);
  });

  it("never mutates the input entries (new rows out)", async () => {
    const input = entries(2);
    const snapshot = JSON.parse(JSON.stringify(input));
    const out = await attachLeaderboardAccounts(input);
    expect(input).toEqual(snapshot); // originals untouched (no accounts key)
    expect(out[0]).not.toBe(input[0]);
  });

  it("stays money-free: rows carry exactly the entry keys + accounts", async () => {
    const out = await attachLeaderboardAccounts(entries(1));
    expect(Object.keys(out[0]).sort()).toEqual([
      "accounts",
      "creatorId",
      "image",
      "name",
      "rank",
      "totalViews",
      "videoCount",
    ]);
  });
});
