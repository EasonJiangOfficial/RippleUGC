/**
 * REGRESSION — the PRODUCTION-PRIMARY bind path never asked the boosted question.
 *
 * The PFM webhook is the dependable "account connected" signal, so most real
 * connects bind here. It re-validated OWNERSHIP of the pending campaign ("the
 * intent could be stale / the campaign deleted") and stopped there — the one
 * path most traffic travels was the one path that never checked CONNECT MODE.
 *
 * An OAuth-start intent is a CREATOR's intent. It does not become an admin's
 * because a webhook is what carries it.
 *
 * The attach here also EVICTS whatever account currently holds the campaign's
 * per-platform slot, so an unguarded webhook could detach the very account an
 * admin bound to a boosted campaign — the reported damage, reached through the
 * back door instead of the front.
 *
 * Sibling suite `attach.test.ts` mocks `campaign` without `findMany`, so the
 * shared guard fails open there (deliberately — see campaign-bind-guard.ts) and
 * those tests keep passing unchanged. This file mocks it properly.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUserFindUnique = vi.fn();
const mockCampaignFindFirst = vi.fn();
const mockCampaignFindMany = vi.fn();
const mockAccountFindUnique = vi.fn();
const mockAccountUpsert = vi.fn();
const mockAccountUpdate = vi.fn();
const mockAccountUpdateMany = vi.fn();
const mockConsume = vi.fn();
const mockRecordLinked = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    campaign: {
      findFirst: (...a: unknown[]) => mockCampaignFindFirst(...a),
      findMany: (...a: unknown[]) => mockCampaignFindMany(...a),
    },
    connectedAccount: {
      findUnique: (...a: unknown[]) => mockAccountFindUnique(...a),
      upsert: (...a: unknown[]) => mockAccountUpsert(...a),
      update: (...a: unknown[]) => mockAccountUpdate(...a),
      updateMany: (...a: unknown[]) => mockAccountUpdateMany(...a),
    },
    platformPost: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));
vi.mock("@/lib/encrypt", () => ({ encrypt: (s: string) => `enc:${s}` }));
vi.mock("@/lib/queue", () => ({
  matchQueue: { add: vi.fn() },
  matchJobId: (u: string) => `m:${u}`,
}));
vi.mock("@/lib/providers/post-for-me", () => ({
  postForMeProvider: { syncPosts: vi.fn() },
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: vi.fn() }));
vi.mock("@/lib/oauth-pfm-pending-attach", () => ({
  consumePfmPendingAttach: (...a: unknown[]) => mockConsume(...a),
  recordPfmLinkedAccount: (...a: unknown[]) => mockRecordLinked(...a),
}));
vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampCreatorNicheFromCampaign: vi.fn(),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  syncBrandInspirationForCreator: vi.fn(),
  syncAllGroupInspirationsForCreator: vi.fn(),
}));
vi.mock("@/lib/notification-service", () => ({ createNotification: vi.fn() }));
vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>("next/server");
  return { ...actual, after: () => {} };
});

import type { NextRequest } from "next/server";
import { POST } from "@/app/api/webhooks/post-for-me/route";

/**
 * The handler is typed `NextRequest`, but only ever reads `headers` and `json()`
 * off it — both plain `Request` members. One cast here beats an `as any` at
 * every call site (which is what the sibling suite does).
 */
function webhookReq(body: unknown): NextRequest {
  return new Request("http://localhost/api/webhooks/post-for-me", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "post-for-me-webhook-secret": "secret",
    },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

const connectEvent = {
  event_type: "social.account.created",
  data: {
    id: "sa_tt",
    platform: "tiktok",
    user_id: "tiktok-uid",
    external_id: "u1",
    status: "connected",
  },
};

const BOOSTED = {
  id: "camp_boosted",
  userId: "u1",
  fulfilment: "BOOSTED",
  archivedAt: null,
  masterCampaignId: null,
};
const NORMAL = {
  id: "camp_normal",
  userId: "u1",
  fulfilment: "NORMAL",
  archivedAt: null,
  masterCampaignId: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.POST_FOR_ME_WEBHOOK_SECRET = "secret";
  mockUserFindUnique.mockResolvedValue({ id: "u1" });
  mockAccountFindUnique.mockResolvedValue(null); // a genuinely new connect
  mockAccountUpsert.mockResolvedValue({ id: "acct-new", platform: "TIKTOK" });
  mockAccountUpdateMany.mockResolvedValue({ count: 0 });
  mockAccountUpdate.mockResolvedValue({});
});

describe("the PFM webhook cannot bind an account to a boosted campaign", () => {
  it("does not bind, and does not evict the slot's current holder", async () => {
    mockConsume.mockResolvedValue("camp_boosted");
    mockCampaignFindFirst.mockResolvedValue({ id: "camp_boosted", brandId: null });
    mockCampaignFindMany.mockResolvedValue([BOOSTED]);

    const res = await POST(webhookReq(connectEvent));

    expect(res.status).toBe(200); // the webhook still acks
    expect(mockAccountUpsert).toHaveBeenCalled(); // the account still syncs
    expect(mockAccountUpdate).not.toHaveBeenCalled(); // …but is not bound
    expect(mockAccountUpdateMany).not.toHaveBeenCalled(); // …and nothing evicted
  });

  it("still binds on a NORMAL campaign — the untouched path", async () => {
    mockConsume.mockResolvedValue("camp_normal");
    mockCampaignFindFirst.mockResolvedValue({ id: "camp_normal", brandId: null });
    mockCampaignFindMany.mockResolvedValue([NORMAL]);

    await POST(webhookReq(connectEvent));

    expect(mockAccountUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { campaignId: "camp_normal" } }),
    );
  });

  it("asks nothing when there is no pending campaign intent", async () => {
    mockConsume.mockResolvedValue(null);

    await POST(webhookReq(connectEvent));

    expect(mockCampaignFindMany).not.toHaveBeenCalled();
  });
});
