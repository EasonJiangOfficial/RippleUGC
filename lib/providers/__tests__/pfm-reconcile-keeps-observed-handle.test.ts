/**
 * Reconcile reads the row, then upserts it later with no lock. The feed sync
 * (lib/connected-account/observed-handle.ts) can write a real TikTok handle in
 * between. A provider-id fallback must never overwrite the stored username on
 * UPDATE, or the sync's fix is reverted to `spc_…` on the next page mount.
 *
 * Mock pattern mirrors pfm-reconcile.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockAxiosGet = vi.fn();
const mockFindUnique = vi.fn();
const mockUpsert = vi.fn();

vi.mock("axios", () => ({
  default: { get: (...args: unknown[]) => mockAxiosGet(...args) },
  isAxiosError: () => false,
}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      findFirst: vi.fn().mockResolvedValue(null),
      upsert: (...args: unknown[]) => mockUpsert(...args),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    platformPost: { findFirst: vi.fn().mockResolvedValue({ id: "pp1" }) },
  },
}));
vi.mock("@/lib/encrypt", () => ({ encrypt: (value: string) => `encrypted:${value}` }));
vi.mock("@/lib/queue", () => ({
  matchJobId: (userId: string) => `match:${userId}`,
  matchQueue: { add: vi.fn() },
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }) }));
vi.mock("@/lib/providers/post-for-me", () => ({ postForMeProvider: { syncPosts: vi.fn() } }));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: vi.fn() }));

const ORIGINAL_ENV = process.env;
const BRENT_ID = "spc_4j2KAi1mn7h7";

function pfmAccount(overrides: Record<string, unknown> = {}) {
  mockAxiosGet.mockResolvedValueOnce({
    data: {
      data: [
        {
          id: BRENT_ID,
          platform: "tiktok",
          // PFM ships the DISPLAY name, never the @handle.
          username: "studywithbrent",
          user_id: "tt-brent",
          status: "connected",
          ...overrides,
        },
      ],
    },
  });
}

function existingRow(username: string | null) {
  mockFindUnique.mockResolvedValue(
    username === null
      ? null
      : { id: "acc-brent", username, provider: "POST_FOR_ME", campaignId: null, needsReauthAt: null },
  );
}

async function reconcile() {
  const { reconcilePfmAccounts } = await import("../pfm-reconcile");
  await reconcilePfmAccounts({ userId: "user-brent", attachCampaignId: null });
  expect(mockUpsert).toHaveBeenCalledTimes(1);
  return mockUpsert.mock.calls[0][0] as {
    create: Record<string, unknown>;
    update: Record<string, unknown>;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test" };
  mockUpsert.mockImplementation(async (args) => ({
    id: "acc-brent",
    platform: args.create.platform,
    username: args.create.username,
  }));
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
});

describe("reconcile never reverts a TikTok handle to the provider-id fallback", () => {
  it("race: reconcile read spc_, the sync then wrote buildwith_brent; the UPDATE leaves username alone", async () => {
    pfmAccount();
    existingRow(BRENT_ID); // what reconcile READ, before the sync's write landed
    const { update } = await reconcile();
    expect("username" in update).toBe(false);
    // The rest of the update is unchanged: the display name still writes.
    expect(update.displayName).toBe("studywithbrent");
  });

  it("a stored real handle is re-asserted as before", async () => {
    pfmAccount();
    existingRow("buildwith_brent");
    const { update } = await reconcile();
    expect(update.username).toBe("buildwith_brent");
  });

  it("a real handle from PFM metadata still updates", async () => {
    pfmAccount({ metadata: { unique_id: "meta_handle" } });
    existingRow(BRENT_ID);
    const { update } = await reconcile();
    expect(update.username).toBe("meta_handle");
  });

  it("CREATE still stores the fallback for a new row", async () => {
    pfmAccount();
    existingRow(null);
    const { create } = await reconcile();
    expect(create.username).toBe(BRENT_ID);
  });

  it("Instagram keeps its old behaviour", async () => {
    pfmAccount({ platform: "instagram", username: "ig_name", user_id: "ig-1" });
    existingRow("old_ig");
    const { update } = await reconcile();
    expect(update.username).toBe("ig_name");
  });
});
