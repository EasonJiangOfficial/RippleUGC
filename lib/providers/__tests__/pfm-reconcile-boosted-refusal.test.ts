/**
 * REGRESSION — the two PFM write paths that validated OWNERSHIP and never
 * CONNECT MODE.
 *
 * `POST /api/accounts/sync-from-pfm` and `GET /api/oauth/post-for-me/callback`
 * each check that the requested campaign belongs to the caller and then hand it
 * straight to `reconcilePfmAccounts`. Neither ever asked whether the campaign is
 * BOOSTED — i.e. one whose posting account an ADMIN binds, not the creator.
 *
 * They both bind through THIS function, so the check lives here rather than in
 * two routes: a third caller gets it for free. That is the whole point of the
 * shared guard — the invariant reached only 4 of 7 write paths precisely because
 * each new path re-derived its own campaign lookup.
 *
 * ⚠️ THE FAIL-OPEN CASE IS TESTED TOO, AND IT IS NOT AN OVERSIGHT. On a database
 * error — realistically the `fulfilment` column not existing yet — the guard
 * returns "allowed" and the attach proceeds exactly as it did before the
 * feature. `campaignConnectMode` fails closed to CREATOR_CONNECTED for the same
 * reason: the NEW power is the admin's, so a bad read must never lock every
 * creator out of binding their own accounts. Sibling suites in this directory
 * mock `campaign` without `findMany`, and they still pass for this reason.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAxiosGet = vi.fn();
const mockFindUnique = vi.fn();
const mockFindFirst = vi.fn();
const mockUpsert = vi.fn();
const mockUpdateMany = vi.fn();
const mockUpdate = vi.fn();
const mockCampaignFindFirst = vi.fn();
const mockCampaignFindMany = vi.fn();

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
    connectedAccount: {
      findUnique: (...a: unknown[]) => mockFindUnique(...a),
      findFirst: (...a: unknown[]) => mockFindFirst(...a),
      upsert: (...a: unknown[]) => mockUpsert(...a),
      updateMany: (...a: unknown[]) => mockUpdateMany(...a),
      update: (...a: unknown[]) => mockUpdate(...a),
    },
    campaign: {
      findFirst: (...a: unknown[]) => mockCampaignFindFirst(...a),
      findMany: (...a: unknown[]) => mockCampaignFindMany(...a),
    },
    platformPost: { findFirst: vi.fn().mockResolvedValue(null) },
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

const BOOSTED = {
  id: "camp_boosted",
  userId: "user-1",
  fulfilment: "BOOSTED",
  archivedAt: null,
  masterCampaignId: null,
};
const NORMAL = {
  id: "camp_normal",
  userId: "user-1",
  fulfilment: "NORMAL",
  archivedAt: null,
  masterCampaignId: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test_key" };

  // One orphaned INSTAGRAM account waiting to be bound.
  mockAxiosGet.mockResolvedValue({
    data: {
      data: [
        {
          id: "sa_ig",
          platform: "instagram",
          username: "creator",
          user_id: "ig-1",
          status: "connected",
        },
      ],
    },
  });
  mockFindUnique.mockResolvedValue(null); // brand-new local row
  mockFindFirst.mockResolvedValue(null); // no platform-slot conflict
  mockUpdateMany.mockResolvedValue({ count: 0 });
  mockUpsert.mockImplementation(async (args: Record<string, never>) => ({
    id: "local-new",
    platform: "INSTAGRAM",
    username: "creator",
    campaignId:
      (args as { create?: { campaignId?: string } }).create?.campaignId ?? null,
  }));
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
});

async function reconcile(attachCampaignId: string | null) {
  const { reconcilePfmAccounts } = await import("../pfm-reconcile");
  return reconcilePfmAccounts({
    userId: "user-1",
    attachCampaignId,
    connectedPlatform: "INSTAGRAM",
  });
}

/** The campaignId the upsert actually wrote, or null when it wrote none. */
function boundCampaignId(): string | null {
  const call = mockUpsert.mock.calls[0]?.[0] as
    | { create?: { campaignId?: string }; update?: { campaignId?: string } }
    | undefined;
  return call?.create?.campaignId ?? call?.update?.campaignId ?? null;
}

describe("a PFM connect cannot bind an account to a boosted campaign", () => {
  it("binds nothing when the requested campaign is BOOSTED", async () => {
    mockCampaignFindMany.mockResolvedValue([BOOSTED]);

    await reconcile("camp_boosted");

    expect(mockUpsert).toHaveBeenCalled(); // the account still syncs…
    expect(boundCampaignId()).toBeNull(); // …it is just not bound
  });

  it("never evicts the boosted campaign's current account either", async () => {
    // The attach path moves any OTHER account off the campaign's platform slot.
    // Refusing before that runs is what stops a creator's stray reconnect from
    // detaching the account an admin bound.
    mockCampaignFindMany.mockResolvedValue([BOOSTED]);

    await reconcile("camp_boosted");

    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("still binds normally on a NORMAL campaign", async () => {
    mockCampaignFindMany.mockResolvedValue([NORMAL]);

    await reconcile("camp_normal");

    expect(boundCampaignId()).toBe("camp_normal");
  });

  it("a passive sync asks nothing — no campaign id, no query", async () => {
    await reconcile(null);

    expect(mockCampaignFindMany).not.toHaveBeenCalled();
  });

  it("fails open to the pre-feature behaviour when the campaign read throws", async () => {
    // e.g. the `fulfilment` migration is not deployed. Locking creators out on
    // a bad read would be a total outage of account binding.
    mockCampaignFindMany.mockRejectedValue(
      Object.assign(new Error("column does not exist"), { code: "P2022" }),
    );

    await reconcile("camp_normal");

    expect(boundCampaignId()).toBe("camp_normal");
  });
});
