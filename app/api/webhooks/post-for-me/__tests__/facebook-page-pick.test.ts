/**
 * PFM webhook — Facebook Page pick (owner 2026-10-22: "it just auto assigns
 * it").
 *
 * PFM sends ONE event per Page, and Meta grants several Pages per approval.
 * The first Page's event used to consume the deal's pending intent and take
 * the slot. Now a FACEBOOK event attaches only when it is the ONLY Page the
 * deal could take; otherwise it attaches nothing and the deal page asks.
 * Other platforms are untouched.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUserFindUnique = vi.fn();
const mockCampaignFindFirst = vi.fn();
const mockAccountFindUnique = vi.fn();
const mockAccountFindMany = vi.fn();
const mockAccountUpsert = vi.fn();
const mockAccountUpdate = vi.fn();
const mockAccountUpdateMany = vi.fn();
const mockConsume = vi.fn();
const mockListPfm = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    campaign: { findFirst: (...a: unknown[]) => mockCampaignFindFirst(...a) },
    connectedAccount: {
      findUnique: (...a: unknown[]) => mockAccountFindUnique(...a),
      findMany: (...a: unknown[]) => mockAccountFindMany(...a),
      upsert: (...a: unknown[]) => mockAccountUpsert(...a),
      update: (...a: unknown[]) => mockAccountUpdate(...a),
      updateMany: (...a: unknown[]) => mockAccountUpdateMany(...a),
    },
    platformPost: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));
vi.mock("@/lib/providers/pfm-reconcile", async () => {
  const actual = await vi.importActual<typeof import("@/lib/providers/pfm-reconcile")>(
    "@/lib/providers/pfm-reconcile",
  );
  return { ...actual, listPfmSocialAccounts: (...a: unknown[]) => mockListPfm(...a) };
});
vi.mock("@/lib/connected-account/campaign-bind-guard", () => ({
  refuseAdminControlledCampaignWrite: async () => null,
}));
vi.mock("@/lib/accounts/retire-superseded", () => ({
  retireSupersededAccounts: async () => ({
    retiredAccountIds: [],
    repointedTargetIds: [],
    duplicateTargetIds: [],
  }),
}));
vi.mock("@/lib/encrypt", () => ({ encrypt: (s: string) => `enc:${s}` }));
vi.mock("@/lib/queue", () => ({ matchQueue: { add: vi.fn() }, matchJobId: () => "m" }));
vi.mock("@/lib/providers/post-for-me", () => ({ postForMeProvider: { syncPosts: vi.fn() } }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: vi.fn() }));
vi.mock("@/lib/oauth-pfm-pending-attach", () => ({
  consumePfmPendingAttach: (...a: unknown[]) => mockConsume(...a),
  recordPfmLinkedAccount: vi.fn(),
}));
vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>("next/server");
  return { ...actual, after: () => {} };
});

import { POST } from "@/app/api/webhooks/post-for-me/route";

function created(platform: string, id: string, userId: string) {
  return new Request("http://localhost/api/webhooks/post-for-me", {
    method: "POST",
    headers: { "content-type": "application/json", "post-for-me-webhook-secret": "secret" },
    body: JSON.stringify({
      event_type: "social.account.created",
      data: { id, platform, user_id: userId, external_id: "u1", status: "connected" },
    }),
  });
}

const PAGES = [
  { id: "sa_p1", platform: "facebook", user_id: "page-1" },
  { id: "sa_p2", platform: "facebook", user_id: "page-2" },
  { id: "sa_p3", platform: "facebook", user_id: "page-3" },
];

beforeEach(() => {
  vi.clearAllMocks();
  process.env.POST_FOR_ME_WEBHOOK_SECRET = "secret";
  mockUserFindUnique.mockResolvedValue({ id: "u1" });
  mockAccountFindUnique.mockResolvedValue(null);
  mockAccountFindMany.mockResolvedValue([]);
  mockAccountUpsert.mockResolvedValue({ id: "acct-page-1", platform: "FACEBOOK" });
  mockAccountUpdateMany.mockResolvedValue({ count: 0 });
  mockAccountUpdate.mockResolvedValue({});
  mockConsume.mockResolvedValue("deal-B");
  mockCampaignFindFirst.mockResolvedValue({ id: "deal-B", brandId: null });
});

describe("PFM webhook — Facebook Page pick", () => {
  it("the first of three Pages does NOT take the deal or evict its Page", async () => {
    mockListPfm.mockResolvedValue(PAGES);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await POST(created("facebook", "sa_p1", "page-1") as any);
    expect(res.status).toBe(200);

    expect(mockListPfm).toHaveBeenCalledWith("u1");
    expect(mockAccountUpdate).not.toHaveBeenCalled();
    expect(mockAccountUpdateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { campaignId: null } }),
    );
  });

  it("the ONLY Page of the approval attaches as before", async () => {
    mockListPfm.mockResolvedValue([PAGES[0]]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(created("facebook", "sa_p1", "page-1") as any);

    expect(mockAccountUpdate).toHaveBeenCalledWith({
      where: { id: "acct-page-1" },
      data: { campaignId: "deal-B" },
    });
  });

  it("other Pages that are all on another deal do not block the attach", async () => {
    mockListPfm.mockResolvedValue(PAGES);
    mockAccountFindMany.mockResolvedValue([
      { platformUserId: "page-2", campaignId: "deal-A", disconnectedAt: null },
      { platformUserId: "page-3", campaignId: "deal-A", disconnectedAt: null },
    ]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(created("facebook", "sa_p1", "page-1") as any);

    expect(mockAccountUpdate).toHaveBeenCalledWith({
      where: { id: "acct-page-1" },
      data: { campaignId: "deal-B" },
    });
  });

  it("a failed PFM read attaches nothing (the Page stays in the picker)", async () => {
    mockListPfm.mockRejectedValue(new Error("429"));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await POST(created("facebook", "sa_p1", "page-1") as any);

    expect(res.status).toBe(200);
    expect(mockAccountUpdate).not.toHaveBeenCalled();
  });

  it("Instagram is unchanged: attaches with no PFM read", async () => {
    mockAccountUpsert.mockResolvedValue({ id: "acct-ig", platform: "INSTAGRAM" });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(created("instagram", "sa_ig", "ig-1") as any);

    expect(mockListPfm).not.toHaveBeenCalled();
    expect(mockAccountUpdate).toHaveBeenCalledWith({
      where: { id: "acct-ig" },
      data: { campaignId: "deal-B" },
    });
  });
});
