/**
 * Tests for reconcilePfmAccounts — specifically the platform fence that fixes
 * the wrong-platform connect bug.
 *
 * Regression: a "Connect TikTok" flow could bind a YouTube channel (PFM
 * imports every account the browser session can access) to the campaign,
 * because campaign attachment didn't check the account's platform against the
 * platform the user actually clicked. These tests pin:
 *   - A typed TikTok connect attaches ONLY the TikTok account to the campaign,
 *     never a YouTube account PFM happened to return.
 *   - requestedPlatformPresent reflects whether the clicked platform came back
 *     (false ⇒ wrong-account connect ⇒ caller shows a warning).
 *   - Passive reconcile (no connectedPlatform) attaches nothing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockAxiosGet = vi.fn();
const mockFindUnique = vi.fn();
const mockFindFirst = vi.fn();
const mockUpsert = vi.fn();
const mockUpdate = vi.fn();
const mockUpdateMany = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
    },
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findUnique: (...a: unknown[]) => mockFindUnique(...a),
      findFirst: (...a: unknown[]) => mockFindFirst(...a),
      upsert: (...a: unknown[]) => mockUpsert(...a),
      update: (...a: unknown[]) => mockUpdate(...a),
      updateMany: (...a: unknown[]) => mockUpdateMany(...a),
    },
  },
}));

vi.mock("@/lib/encrypt", () => ({ encrypt: (s: string) => `enc:${s}` }));
// `after()` schedules the post-response feed sync + match enqueue. Make it a
// no-op so the reconcile body returns without touching the queue/Redis.
vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("@/lib/queue", () => ({
  matchQueue: { add: vi.fn() },
  matchJobId: (u: string) => `match:${u}`,
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: false }),
}));
vi.mock("@/lib/providers/post-for-me", () => ({
  postForMeProvider: { syncPosts: vi.fn() },
}));

import { reconcilePfmAccounts } from "@/lib/providers/pfm-reconcile";

type Sa = {
  id: string;
  platform: string;
  username: string;
  user_id: string;
};
const tiktok: Sa = {
  id: "sa_tt",
  platform: "tiktok",
  username: "tt_user",
  user_id: "tt-123",
};
const youtube: Sa = {
  id: "sa_yt",
  platform: "youtube",
  username: "yt_user",
  user_id: "yt-456",
};

/** Pull the upsert call for a given platform and return its `create` object. */
function createArgsFor(platform: string): Record<string, unknown> | undefined {
  const call = mockUpsert.mock.calls.find(
    (c) => (c[0] as { create?: { platform?: string } })?.create?.platform === platform,
  );
  return (call?.[0] as { create?: Record<string, unknown> })?.create;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.POST_FOR_ME_API_KEY = "test-key";
  // Every account is brand-new (no existing row) and unconflicted.
  mockFindUnique.mockResolvedValue(null);
  mockFindFirst.mockResolvedValue(null);
  mockUpdateMany.mockResolvedValue({ count: 0 });
  // upsert echoes back a row built from the create payload.
  mockUpsert.mockImplementation(async (args: { create: { platform: string; username: string } }) => ({
    id: `row-${args.create.platform}`,
    platform: args.create.platform,
    username: args.create.username,
  }));
});

describe("reconcilePfmAccounts — platform fence", () => {
  it("a TikTok connect attaches ONLY the TikTok account, not a stray YouTube", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [tiktok, youtube] } });

    await reconcilePfmAccounts({
      userId: "u1",
      attachCampaignId: "camp1",
      connectedPlatform: "TIKTOK",
    });

    const ttCreate = createArgsFor("TIKTOK");
    const ytCreate = createArgsFor("YOUTUBE");
    expect(ttCreate).toBeDefined();
    expect(ytCreate).toBeDefined();
    // TikTok (the clicked platform) gets the campaign...
    expect(ttCreate?.campaignId).toBe("camp1");
    // ...the YouTube channel PFM also returned does NOT.
    expect("campaignId" in (ytCreate as object)).toBe(false);
  });

  it("never moves an existing same-campaign account off for a non-matching platform", async () => {
    // A YouTube already holds the campaign's slot; connecting TikTok must not
    // touch it (the conflict-move path is platform-scoped via canAttach).
    mockAxiosGet.mockResolvedValue({ data: { data: [youtube] } });

    await reconcilePfmAccounts({
      userId: "u1",
      attachCampaignId: "camp1",
      connectedPlatform: "TIKTOK",
    });

    // YouTube is not the clicked platform → no campaign write, no conflict move.
    const ytCreate = createArgsFor("YOUTUBE");
    expect("campaignId" in (ytCreate as object)).toBe(false);
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

describe("reconcilePfmAccounts — requestedPlatformPresent", () => {
  it("is false when you click TikTok but only a YouTube account comes back", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [youtube] } });
    const res = await reconcilePfmAccounts({
      userId: "u1",
      attachCampaignId: "camp1",
      connectedPlatform: "TIKTOK",
    });
    expect(res.requestedPlatformPresent).toBe(false);
  });

  it("is true when the clicked platform actually comes back", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [tiktok, youtube] } });
    const res = await reconcilePfmAccounts({
      userId: "u1",
      attachCampaignId: "camp1",
      connectedPlatform: "TIKTOK",
    });
    expect(res.requestedPlatformPresent).toBe(true);
  });
});

describe("reconcilePfmAccounts — passive reconcile", () => {
  it("attaches nothing when no connectedPlatform is given", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [tiktok, youtube] } });
    const res = await reconcilePfmAccounts({
      userId: "u1",
      attachCampaignId: "camp1", // even with a campaign id...
      connectedPlatform: null, // ...passive mode binds nothing
    });
    expect("campaignId" in (createArgsFor("TIKTOK") as object)).toBe(false);
    expect("campaignId" in (createArgsFor("YOUTUBE") as object)).toBe(false);
    expect(res.requestedPlatformPresent).toBe(false);
  });
});

describe("reconcilePfmAccounts — heal-disconnect never trusts an empty list", () => {
  it("does NOT disconnect anything when PFM returns an empty list", async () => {
    // The "connect defaults to nothing" race: PFM's /social-accounts is briefly
    // eventually-consistent and can come back empty right after a connect. The
    // old `["__none__"]` sentinel turned that into "disconnect EVERY active PFM
    // account" — wiping the account a user just connected. An empty list must
    // heal NOTHING.
    mockAxiosGet.mockResolvedValue({ data: { data: [] } });

    await reconcilePfmAccounts({
      userId: "u1",
      attachCampaignId: null,
      connectedPlatform: null,
    });

    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("disconnects rows NOT in a non-empty list (notIn the real ids, no sentinel)", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [tiktok] } });

    await reconcilePfmAccounts({
      userId: "u1",
      attachCampaignId: null,
      connectedPlatform: null,
    });

    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
    const where = (mockUpdateMany.mock.calls[0][0] as {
      where: { providerAccountId: { notIn: string[] } };
    }).where;
    expect(where.providerAccountId.notIn).toEqual(["sa_tt"]);
    expect(where.providerAccountId.notIn).not.toContain("__none__");
  });
});
