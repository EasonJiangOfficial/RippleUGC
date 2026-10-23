/**
 * PFM webhook — Facebook Page pick (owner 2026-10-22: "it just auto assigns
 * it").
 *
 * PFM sends ONE event per Page, and Meta grants several Pages per approval —
 * PFM's own list lags those events, so no single event can tell "the only
 * Page" from "the first of three". A FACEBOOK event therefore never binds a
 * Page to a deal; the reconcile does (lib/providers/pfm-reconcile.ts
 * `facebookAttachPlan`). Other platforms are untouched.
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
const mockPeek = vi.fn();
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
  peekPfmPendingAttach: (...a: unknown[]) => mockPeek(...a),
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
  // Redis as it behaves: GETDEL hands the intent out ONCE; GET leaves it.
  let intent: string | null = "deal-B";
  mockConsume.mockImplementation(async () => {
    const v = intent;
    intent = null;
    return v;
  });
  mockPeek.mockImplementation(async () => intent);
  mockCampaignFindFirst.mockResolvedValue({ id: "deal-B", brandId: null });
});

describe("PFM webhook — Facebook Page pick", () => {
  it("a Facebook Page never takes the deal from its event — even when PFM lists only that Page", async () => {
    mockListPfm.mockResolvedValue([PAGES[0]]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await POST(created("facebook", "sa_p1", "page-1") as any);
    expect(res.status).toBe(200);

    expect(mockListPfm).not.toHaveBeenCalled();
    expect(mockAccountUpdate).not.toHaveBeenCalled();
    expect(mockAccountUpdateMany).not.toHaveBeenCalled();
    expect(mockAccountUpsert.mock.calls[0][0].create).not.toHaveProperty("campaignId");
  });

  it("the first of three Pages does NOT take the deal or evict its Page", async () => {
    mockListPfm.mockResolvedValue(PAGES);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(created("facebook", "sa_p1", "page-1") as any);

    expect(mockAccountUpdate).not.toHaveBeenCalled();
    expect(mockAccountUpdateMany).not.toHaveBeenCalled();
  });

  it("a soft-disconnected Page coming back during a deal connect comes back UNASSIGNED, not onto its stale deal", async () => {
    // Page P still points at deal B (where Page Q is live); the creator approves P again.
    mockAccountFindUnique.mockResolvedValue({
      id: "acct-page-1",
      campaignId: "deal-B",
      disconnectedAt: new Date("2026-10-01"),
      platform: "FACEBOOK",
      provider: "POST_FOR_ME",
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(created("facebook", "sa_p1", "page-1") as any);

    expect(mockAccountUpsert.mock.calls[0][0].update).toMatchObject({
      disconnectedAt: null,
      campaignId: null,
    });
  });

  it("every soft-disconnected Page of the approval comes back UNASSIGNED, not just the first event's", async () => {
    // Pages P and R both still point at deal B; the creator approves both again.
    // PFM sends one event per Page, so the intent must still be there for R.
    mockAccountFindUnique.mockResolvedValue({
      id: "acct-page",
      campaignId: "deal-B",
      disconnectedAt: new Date("2026-10-01"),
      platform: "FACEBOOK",
      provider: "POST_FOR_ME",
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(created("facebook", "sa_p1", "page-1") as any);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(created("facebook", "sa_p2", "page-2") as any);

    expect(mockAccountUpsert).toHaveBeenCalledTimes(2);
    for (const [args] of mockAccountUpsert.mock.calls) {
      expect(args.update).toMatchObject({ disconnectedAt: null, campaignId: null });
    }
  });

  it("with no deal connect in flight, a soft-disconnected Page keeps its deal (unchanged)", async () => {
    mockConsume.mockResolvedValue(null);
    mockPeek.mockResolvedValue(null);
    mockAccountFindUnique.mockResolvedValue({
      id: "acct-page-1",
      campaignId: "deal-B",
      disconnectedAt: new Date("2026-10-01"),
      platform: "FACEBOOK",
      provider: "POST_FOR_ME",
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(created("facebook", "sa_p1", "page-1") as any);

    expect(mockAccountUpsert.mock.calls[0][0].update).not.toHaveProperty("campaignId");
  });

  it("Instagram is unchanged: attaches from its event, with no PFM read", async () => {
    mockAccountUpsert.mockResolvedValue({ id: "acct-ig", platform: "INSTAGRAM" });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(created("instagram", "sa_ig", "ig-1") as any);

    expect(mockListPfm).not.toHaveBeenCalled();
    expect(mockConsume).toHaveBeenCalledTimes(1);
    expect(mockAccountUpdate).toHaveBeenCalledWith({
      where: { id: "acct-ig" },
      data: { campaignId: "deal-B" },
    });
  });
});
