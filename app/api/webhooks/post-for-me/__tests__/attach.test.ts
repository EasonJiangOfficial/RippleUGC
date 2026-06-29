/**
 * PFM webhook — reliable campaign attach (the "connect defaults back to nothing"
 * fix). The webhook is the dependable "account connected" signal but has no
 * campaign context, so it consumes the pending-attach intent recorded at
 * OAuth-start (keyed by userId+platform) and binds the EXACT just-connected
 * account to the campaign, taking the single per-platform slot.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUserFindUnique = vi.fn();
const mockCampaignFindFirst = vi.fn();
const mockAccountFindUnique = vi.fn();
const mockAccountUpsert = vi.fn();
const mockAccountUpdate = vi.fn();
const mockAccountUpdateMany = vi.fn();
const mockPlatformPostFindFirst = vi.fn();
const mockConsume = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    // The slot takeover runs in a transaction; execute the batched writes.
    $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    campaign: { findFirst: (...a: unknown[]) => mockCampaignFindFirst(...a) },
    connectedAccount: {
      findUnique: (...a: unknown[]) => mockAccountFindUnique(...a),
      upsert: (...a: unknown[]) => mockAccountUpsert(...a),
      update: (...a: unknown[]) => mockAccountUpdate(...a),
      updateMany: (...a: unknown[]) => mockAccountUpdateMany(...a),
    },
    platformPost: { findFirst: (...a: unknown[]) => mockPlatformPostFindFirst(...a) },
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
}));
// Keep the real NextResponse; neutralise the post-response after() callback.
vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>("next/server");
  return { ...actual, after: () => {} };
});

import { POST } from "@/app/api/webhooks/post-for-me/route";

function webhookReq(body: unknown): Request {
  return new Request("http://localhost/api/webhooks/post-for-me", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "post-for-me-webhook-secret": "secret",
    },
    body: JSON.stringify(body),
  });
}

const createdEvent = (platform: string, id: string) => ({
  event_type: "social.account.created",
  data: {
    id,
    platform,
    user_id: `${platform}-uid`,
    external_id: "u1",
    status: "connected",
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env.POST_FOR_ME_WEBHOOK_SECRET = "secret";
  mockUserFindUnique.mockResolvedValue({ id: "u1" });
  // No prior row → this webhook is a genuinely NEW connect (wasNew=true).
  mockAccountFindUnique.mockResolvedValue(null);
  mockAccountUpsert.mockResolvedValue({ id: "acct-new", platform: "TIKTOK" });
  mockPlatformPostFindFirst.mockResolvedValue(null);
  mockAccountUpdateMany.mockResolvedValue({ count: 0 });
  mockAccountUpdate.mockResolvedValue({});
});

describe("PFM webhook — reliable campaign attach", () => {
  it("binds the just-connected account to the pending campaign, taking the slot", async () => {
    mockConsume.mockResolvedValue("camp1");
    mockCampaignFindFirst.mockResolvedValue({ id: "camp1" });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await POST(webhookReq(createdEvent("tiktok", "sa_tt")) as any);
    expect(res.status).toBe(200);

    // Consumed the intent for (user, platform).
    expect(mockConsume).toHaveBeenCalledWith("u1", "TIKTOK");
    // Moved any OTHER active account off this campaign+platform slot.
    expect(mockAccountUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          campaignId: "camp1",
          platform: "TIKTOK",
          disconnectedAt: null,
          NOT: { id: "acct-new" },
        }),
        data: { campaignId: null },
      }),
    );
    // Bound the just-connected account.
    expect(mockAccountUpdate).toHaveBeenCalledWith({
      where: { id: "acct-new" },
      data: { campaignId: "camp1" },
    });
  });

  it("does NOT attach when there is no pending intent (account stays where it is)", async () => {
    mockConsume.mockResolvedValue(null);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(webhookReq(createdEvent("instagram", "sa_ig")) as any);

    expect(mockCampaignFindFirst).not.toHaveBeenCalled();
    expect(mockAccountUpdate).not.toHaveBeenCalled();
  });

  it("does NOT attach when the pending campaign no longer belongs to the user", async () => {
    mockConsume.mockResolvedValue("camp-gone");
    mockCampaignFindFirst.mockResolvedValue(null); // ownership check fails

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(webhookReq(createdEvent("instagram", "sa_ig")) as any);

    expect(mockAccountUpdateMany).not.toHaveBeenCalled();
    expect(mockAccountUpdate).not.toHaveBeenCalled();
  });

  it("does NOT rebind a PRE-EXISTING account on a token-refresh `updated` event", async () => {
    // The account already exists locally (wasNew=false), e.g. PFM redelivers an
    // `updated` for a token refresh. Even if an abandoned connect left a pending
    // intent, it must not hijack this account onto that campaign.
    mockAccountFindUnique.mockResolvedValue({ id: "acct-old" });
    mockConsume.mockResolvedValue("camp1");
    mockCampaignFindFirst.mockResolvedValue({ id: "camp1" });

    await POST(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      webhookReq({
        event_type: "social.account.updated",
        data: {
          id: "sa_tt",
          platform: "tiktok",
          user_id: "tt-uid",
          external_id: "u1",
          status: "connected",
        },
      }) as any,
    );

    expect(mockConsume).not.toHaveBeenCalled(); // intent left for the real connect
    expect(mockAccountUpdate).not.toHaveBeenCalled();
    expect(mockAccountUpdateMany).not.toHaveBeenCalled();
  });

  it("a disconnect event never consumes the pending intent", async () => {
    mockConsume.mockResolvedValue("camp1");
    mockAccountUpdateMany.mockResolvedValue({ count: 1 });

    await POST(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      webhookReq({
        event_type: "social.account.updated",
        data: {
          id: "sa_tt",
          platform: "tiktok",
          user_id: "tt-uid",
          external_id: "u1",
          status: "disconnected",
        },
      }) as any,
    );

    // Disconnect path returns before the upsert/attach — intent untouched.
    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockAccountUpdate).not.toHaveBeenCalled();
  });
});
