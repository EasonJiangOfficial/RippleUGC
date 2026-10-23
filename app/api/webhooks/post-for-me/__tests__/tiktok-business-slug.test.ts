/**
 * The PFM webhook must stamp `providerPlatformSlug` at CONNECT time.
 *
 * WHY (owner report, 2026-09-03 — a screenshot of the "Reconnect your 2 TikTok
 * accounts" banner): "make sure this is not showing to new users with no tiktok
 * connections yet, only existing users."
 *
 * `needsTikTokBusinessReconnect` reads `providerPlatformSlug !== "tiktok_business"`,
 * and the docblock in lib/providers/pfm-tiktok-business.ts fixes NULL's meaning as
 * "written before the column existed" — i.e. legacy `tiktok`. That contract only
 * holds if EVERY path that creates a PFM row stamps the slug. This webhook is the
 * primary connect path and it did not, so a row it created carried NULL and the
 * banner read it as legacy.
 *
 * Two separate holes, both closed here:
 *   1. `PLATFORM_SLUG_TO_ENUM` had no `tiktok_business` row, so every Business
 *      connect event was acked-and-dropped and the fast bind never happened for
 *      the ONLY connection type new creators get (pfm-reconcile.ts has the same
 *      map and the same comment, with the row present).
 *   2. The upsert never wrote `providerPlatformSlug`, so a row it did create was
 *      NULL until the next reconcile happened to stamp it.
 *
 * The slug is taken from PFM's own `SocialAccount.platform`, exactly as
 * lib/providers/pfm-reconcile.ts does, so the two connect paths cannot diverge.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { needsTikTokBusinessReconnect } from "@/lib/providers/pfm-tiktok-business";

const mockUserFindUnique = vi.fn();
const mockAccountUpsert = vi.fn();
const mockAccountUpdateMany = vi.fn();
const mockAccountFindUnique = vi.fn();
const mockPlatformPostFindFirst = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    connectedAccount: {
      findUnique: (...a: unknown[]) => mockAccountFindUnique(...a),
      upsert: (...a: unknown[]) => mockAccountUpsert(...a),
      updateMany: (...a: unknown[]) => mockAccountUpdateMany(...a),
    },
    platformPost: {
      findFirst: (...a: unknown[]) => mockPlatformPostFindFirst(...a),
    },
  },
}));

vi.mock("@/lib/encrypt", () => ({ encrypt: (v: string) => `enc:${v}` }));

const mockMatchQueueAdd = vi.fn();
vi.mock("@/lib/queue", () => ({
  matchQueue: { add: (...a: unknown[]) => mockMatchQueueAdd(...a) },
  matchJobId: (userId: string) => `match-${userId}`,
}));

const mockSyncPosts = vi.fn();
vi.mock("@/lib/providers/post-for-me", () => ({
  postForMeProvider: { syncPosts: (...a: unknown[]) => mockSyncPosts(...a) },
}));

vi.mock("@/lib/sync/follower-sync", () => ({
  syncFollowerCount: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/oauth-pfm-pending-attach", () => ({
  consumePfmPendingAttach: vi.fn().mockResolvedValue(null),
  recordPfmLinkedAccount: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  syncBrandInspirationForCreator: vi.fn().mockResolvedValue(undefined),
  syncAllGroupInspirationsForCreator: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampCreatorNicheFromCampaign: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
}));
vi.mock("@/lib/accounts/retire-superseded", () => ({
  // The real helper's empty result — a shape mismatch here makes the route's
  // catch swallow a TypeError and hides whatever it was about to assert.
  retireSupersededAccounts: vi.fn().mockResolvedValue({
    retiredAccountIds: [],
    repointedTargetIds: [],
    duplicateTargetIds: [],
    adoptedCampaignId: null,
  }),
}));

vi.mock("next/server", async () => {
  const actual =
    await vi.importActual<typeof import("next/server")>("next/server");
  return {
    ...actual,
    after: (cb: () => unknown) => {
      void cb();
    },
  };
});

import { POST } from "@/app/api/webhooks/post-for-me/route";

const SECRET = "whsec_test_secret";

function makeRequest(body: unknown): NextRequest {
  return new NextRequest("https://app.example.com/api/webhooks/post-for-me", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "post-for-me-webhook-secret": SECRET,
    },
    body: JSON.stringify(body),
  });
}

function connectEvent(platform: string, id: string) {
  return {
    event_type: "social.account.created",
    data: {
      id,
      platform,
      username: "creator",
      user_id: "tt-user-1",
      external_id: "user-1",
      status: "connected" as const,
    },
  };
}

/** The `create` payload the route handed prisma for the just-connected row. */
function createdRow(): Record<string, unknown> {
  expect(
    mockAccountUpsert,
    "the webhook never upserted a row for this event",
  ).toHaveBeenCalledTimes(1);
  return (mockAccountUpsert.mock.calls[0][0] as { create: Record<string, unknown> })
    .create;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.POST_FOR_ME_WEBHOOK_SECRET = SECRET;
  mockUserFindUnique.mockResolvedValue({ id: "user-1" });
  mockAccountFindUnique.mockResolvedValue(null);
  mockAccountUpsert.mockResolvedValue({ id: "acc-tt-1", platform: "TIKTOK" });
  mockAccountUpdateMany.mockResolvedValue({ count: 1 });
  mockPlatformPostFindFirst.mockResolvedValue(null);
  mockSyncPosts.mockResolvedValue({ synced: 0, errors: 0 });
  mockMatchQueueAdd.mockResolvedValue(undefined);
});

afterEach(() => {
  delete process.env.POST_FOR_ME_WEBHOOK_SECRET;
});

describe("a NEW creator connecting TikTok today (the Business rail)", () => {
  it("binds the account and stamps tiktok_business immediately, so the banner never fires", async () => {
    const res = await POST(makeRequest(connectEvent("tiktok_business", "sa_b1")));
    expect(res.status).toBe(200);

    const row = createdRow();
    expect(row.platform).toBe("TIKTOK");
    expect(row.provider).toBe("POST_FOR_ME");
    expect(row.providerAccountId).toBe("sa_b1");
    // The whole point: the slug is on the row from the first millisecond, not
    // whenever the next reconcile happens to run.
    expect(row.providerPlatformSlug).toBe("tiktok_business");

    // ...which is exactly what the banner's predicate reads.
    expect(
      needsTikTokBusinessReconnect({
        platform: String(row.platform),
        provider: String(row.provider),
        providerPlatformSlug: row.providerPlatformSlug as string | null,
      }),
    ).toBe(false);
  });

  it("re-asserts the slug on the update half, so a reconnect moves the row at once", async () => {
    await POST(makeRequest(connectEvent("tiktok_business", "sa_b1")));
    const update = (
      mockAccountUpsert.mock.calls[0][0] as { update: Record<string, unknown> }
    ).update;
    expect(update.providerPlatformSlug).toBe("tiktok_business");
  });
});

describe("the legacy rail is untouched", () => {
  it("a `tiktok` connect event stamps `tiktok` and STILL needs reconnecting", async () => {
    await POST(makeRequest(connectEvent("tiktok", "sa_legacy")));

    const row = createdRow();
    expect(row.providerPlatformSlug).toBe("tiktok");
    expect(
      needsTikTokBusinessReconnect({
        platform: String(row.platform),
        provider: String(row.provider),
        providerPlatformSlug: row.providerPlatformSlug as string | null,
      }),
    ).toBe(true);
  });

  it("a row that predates the column (NULL) still reads as needing reconnect", () => {
    // No backfill, by contract: NULL means "written before the column existed",
    // which meant `tiktok`. Widening the predicate to treat NULL as fine would
    // silently stop nagging the creators the banner exists for.
    expect(
      needsTikTokBusinessReconnect({
        platform: "TIKTOK",
        provider: "POST_FOR_ME",
        providerPlatformSlug: null,
      }),
    ).toBe(true);
  });

  it("other platforms carry their own slug and are never flagged", async () => {
    await POST(makeRequest(connectEvent("instagram", "sa_ig")));
    const row = createdRow();
    expect(row.platform).toBe("INSTAGRAM");
    expect(row.providerPlatformSlug).toBe("instagram");
    expect(
      needsTikTokBusinessReconnect({
        platform: String(row.platform),
        provider: String(row.provider),
        providerPlatformSlug: row.providerPlatformSlug as string | null,
      }),
    ).toBe(false);
  });
});
