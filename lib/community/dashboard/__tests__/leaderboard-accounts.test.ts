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
    expect(args.select).toEqual({
      userId: true,
      platform: true,
      username: true,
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
      { userId: "c1", platform: "INSTAGRAM", username: "alice.ig" },
      { userId: "c1", platform: "TIKTOK", username: "alice.tt" },
      { userId: "c2", platform: "TIKTOK", username: "bob.tt" },
    ]);
    const out = await attachLeaderboardAccounts(entries(2));
    expect(out[0].accounts).toEqual([
      { platform: "INSTAGRAM", username: "alice.ig" },
      { platform: "TIKTOK", username: "alice.tt" },
    ]);
    expect(out[1].accounts).toEqual([
      { platform: "TIKTOK", username: "bob.tt" },
    ]);
  });

  it("dedupes per (platform, case-insensitive handle) and drops null usernames", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { userId: "c1", platform: "TIKTOK", username: "Alice" },
      { userId: "c1", platform: "TIKTOK", username: "alice" }, // case dupe
      { userId: "c1", platform: "INSTAGRAM", username: "alice" }, // diff platform OK
      { userId: "c1", platform: "YOUTUBE", username: null }, // legacy row
    ]);
    const out = await attachLeaderboardAccounts(entries(1));
    expect(out[0].accounts).toEqual([
      { platform: "TIKTOK", username: "Alice" },
      { platform: "INSTAGRAM", username: "alice" },
    ]);
  });

  it("carries a FACEBOOK handle through with its own platform discriminator", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { userId: "c1", platform: "FACEBOOK", username: "alice.fb" },
      { userId: "c1", platform: "INSTAGRAM", username: "alice.ig" },
    ]);
    const out = await attachLeaderboardAccounts(entries(1));
    // The FB account renders an FB chip — never the old YouTube fall-through.
    expect(out[0].accounts).toEqual([
      { platform: "FACEBOOK", username: "alice.fb" },
      { platform: "INSTAGRAM", username: "alice.ig" },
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
