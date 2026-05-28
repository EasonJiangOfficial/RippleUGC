/**
 * Unit tests for lib/dashboard-earnings — the dashboard earnings grouping
 * and calculation logic extracted from app/api/dashboard/route.ts.
 *
 * These tests lock the correctness of the O(n) grouping fix and the
 * earnings math on small fixtures so regressions are caught immediately.
 */
import { describe, it, expect } from "vitest";
import {
  calcDashboardEarnings,
  type CampaignConfig,
  type PlatformPostSlim,
} from "@/lib/dashboard-earnings";

// ── Helpers ─────────────────────────────────────────────────────────────────

function makeConfig(overrides: Partial<CampaignConfig> = {}): CampaignConfig {
  return {
    paymentPerVideo: 25,
    basePayMinViews: 0,
    viewBonuses: [],
    viewBonusMode: "REPLACE",
    ...overrides,
  };
}

function makePost(
  connectedAccountId: string,
  viewCount: number,
  unifiedVideoId?: string,
): PlatformPostSlim {
  return {
    viewCount,
    connectedAccountId,
    unifiedVideoLink: unifiedVideoId ? { unifiedVideoId } : null,
  };
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe("calcDashboardEarnings", () => {
  it("returns 0 when no posts", () => {
    expect(calcDashboardEarnings([], new Map())).toBe(0);
  });

  it("returns 0 when posts exist but no matching campaign config", () => {
    const posts = [makePost("acct1", 50_000)];
    expect(calcDashboardEarnings(posts, new Map())).toBe(0);
  });

  // ── Standalone posts ──────────────────────────────────────────────────────

  it("pays base pay for a standalone post above 0 min views", () => {
    const posts = [makePost("acct1", 100_000)];
    const config = makeConfig({ paymentPerVideo: 30 });
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(30);
  });

  it("withholds base pay when standalone post is below basePayMinViews", () => {
    const posts = [makePost("acct1", 500)];
    const config = makeConfig({ paymentPerVideo: 30, basePayMinViews: 1_000 });
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(0);
  });

  it("applies bonus tier in REPLACE mode (max of base and bonus)", () => {
    const posts = [makePost("acct1", 15_000)];
    const config = makeConfig({
      paymentPerVideo: 20,
      viewBonuses: [{ views: 10_000, bonus: 50 }],
      viewBonusMode: "REPLACE",
    });
    // bonus=50 > base=20 → pay=50
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(50);
  });

  it("applies bonus tier in ADD mode (base + bonus)", () => {
    const posts = [makePost("acct1", 15_000)];
    const config = makeConfig({
      paymentPerVideo: 20,
      viewBonuses: [{ views: 10_000, bonus: 50 }],
      viewBonusMode: "ADD",
    });
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(70);
  });

  it("picks highest matching bonus tier for a standalone post", () => {
    const posts = [makePost("acct1", 120_000)];
    const config = makeConfig({
      paymentPerVideo: 20,
      viewBonuses: [
        { views: 1_000, bonus: 10 },
        { views: 10_000, bonus: 50 },
        { views: 100_000, bonus: 200 },
      ],
      viewBonusMode: "REPLACE",
    });
    // 120k ≥ 100k → bonus=200, max(20, 200) = 200
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(200);
  });

  it("sums earnings across multiple standalone posts", () => {
    const posts = [makePost("acct1", 50_000), makePost("acct1", 50_000)];
    const config = makeConfig({ paymentPerVideo: 25 });
    expect(calcDashboardEarnings(posts, new Map([["acct1", config]]))).toBe(50);
  });

  // ── Grouped (unified video) posts ─────────────────────────────────────────

  it("deduplicates grouped posts — counts the group once, uses MAX view count", () => {
    // IG: 80k views, TikTok: 120k views — same unified video.
    // Expected: one payment based on 120k (the max).
    const posts = [
      makePost("acct-ig", 80_000, "uv1"),
      makePost("acct-tiktok", 120_000, "uv1"),
    ];
    const igConfig = makeConfig({ paymentPerVideo: 25 });
    const tiktokConfig = makeConfig({ paymentPerVideo: 25 });
    const map = new Map([
      ["acct-ig", igConfig],
      ["acct-tiktok", tiktokConfig],
    ]);
    // Group pays ONCE using the first-seen account's config (acct-ig here).
    // basePay = 25 (no tiers, no min).
    expect(calcDashboardEarnings(posts, map)).toBe(25);
  });

  it("uses MAX view count in the group for bonus tier selection", () => {
    // IG: 8k, TikTok: 12k — 12k should hit the 10k bonus tier.
    const posts = [
      makePost("acct-ig", 8_000, "uv2"),
      makePost("acct-tiktok", 12_000, "uv2"),
    ];
    const config = makeConfig({
      paymentPerVideo: 20,
      viewBonuses: [{ views: 10_000, bonus: 50 }],
      viewBonusMode: "REPLACE",
    });
    // First-seen account is acct-ig → its config has the 10k tier.
    // bestViews=12k ≥ 10k → bonus=50 > base=20 → pay=50.
    const map = new Map([["acct-ig", config], ["acct-tiktok", config]]);
    expect(calcDashboardEarnings(posts, map)).toBe(50);
  });

  it("handles multiple unified video groups independently", () => {
    // uv1: IG 50k, TikTok 40k → max=50k → base pay $25
    // uv2: IG 10k              → base pay $25
    // total = $50
    const posts = [
      makePost("acct-ig", 50_000, "uv1"),
      makePost("acct-tiktok", 40_000, "uv1"),
      makePost("acct-ig", 10_000, "uv2"),
    ];
    const config = makeConfig({ paymentPerVideo: 25 });
    const map = new Map([["acct-ig", config], ["acct-tiktok", config]]);
    expect(calcDashboardEarnings(posts, map)).toBe(50);
  });

  it("mixes grouped and standalone posts correctly", () => {
    // Grouped: uv1 posts → $25
    // Standalone: 1 post → $25
    // total = $50
    const posts = [
      makePost("acct1", 30_000, "uv1"),
      makePost("acct2", 20_000, "uv1"),
      makePost("acct1", 10_000), // standalone
    ];
    const config = makeConfig({ paymentPerVideo: 25 });
    const map = new Map([["acct1", config], ["acct2", config]]);
    expect(calcDashboardEarnings(posts, map)).toBe(50);
  });

  it("skips grouped posts whose first account has no campaign config", () => {
    // acct-unknown has no entry in the map → group is skipped.
    const posts = [
      makePost("acct-unknown", 100_000, "uv1"),
      makePost("acct1", 80_000, "uv1"),
    ];
    // acct-unknown is first-seen → config lookup fails → skipped entirely.
    const config = makeConfig({ paymentPerVideo: 25 });
    const map = new Map([["acct1", config]]);
    expect(calcDashboardEarnings(posts, map)).toBe(0);
  });

  it("first-seen account within a group determines config (O(n) correctness)", () => {
    // Group uv1 has two posts.  The first account seen determines the config.
    // Account A: $10/video.  Account B: $100/video.
    // If A is first-seen → $10.  If B is first-seen → $100.
    // Posts are ordered A then B here, so we expect $10.
    const posts = [
      makePost("acct-A", 50_000, "uv1"),
      makePost("acct-B", 60_000, "uv1"),
    ];
    const configA = makeConfig({ paymentPerVideo: 10 });
    const configB = makeConfig({ paymentPerVideo: 100 });
    const map = new Map([["acct-A", configA], ["acct-B", configB]]);
    expect(calcDashboardEarnings(posts, map)).toBe(10);
  });
});
