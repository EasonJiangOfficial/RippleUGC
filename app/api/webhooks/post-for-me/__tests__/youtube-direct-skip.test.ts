/**
 * A Post for Me account event for a channel the creator moved onto
 * YOUTUBE_DIRECT must not turn the row back into a Post for Me row while the
 * rollout is on (lib/providers/youtube-rollout.ts `pfmMayOverwriteRow`).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockUserFindUnique = vi.fn();
const mockAccountFindUnique = vi.fn();
const mockAccountUpsert = vi.fn();
const mockAccountUpdateMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    campaign: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
    connectedAccount: {
      findUnique: (...a: unknown[]) => mockAccountFindUnique(...a),
      upsert: (...a: unknown[]) => mockAccountUpsert(...a),
      update: vi.fn(),
      updateMany: (...a: unknown[]) => mockAccountUpdateMany(...a),
      findMany: vi.fn(async () => []),
    },
    platformPost: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));
vi.mock("@/lib/encrypt", () => ({ encrypt: (s: string) => `enc:${s}` }));
vi.mock("@/lib/queue", () => ({ matchQueue: { add: vi.fn() }, matchJobId: (u: string) => `m:${u}` }));
vi.mock("@/lib/providers/post-for-me", () => ({ postForMeProvider: { syncPosts: vi.fn() } }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: vi.fn() }));
vi.mock("@/lib/oauth-pfm-pending-attach", () => ({
  consumePfmPendingAttach: vi.fn(async () => null),
  recordPfmLinkedAccount: vi.fn(),
}));
vi.mock("@/lib/campaign/niche-stamp", () => ({ stampCreatorNicheFromCampaign: vi.fn() }));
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

const CHANNEL = "UCaaaaaaaaaaaaaaaaaaaaaa";

function webhookReq(platform = "youtube"): NextRequest {
  return new Request("http://localhost/api/webhooks/post-for-me", {
    method: "POST",
    headers: { "content-type": "application/json", "post-for-me-webhook-secret": "secret" },
    body: JSON.stringify({
      event_type: "social.account.updated",
      data: { id: "spc_yt", platform, user_id: CHANNEL, external_id: "u1", status: "connected" },
    }),
  }) as unknown as NextRequest;
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubEnv("POST_FOR_ME_WEBHOOK_SECRET", "secret");
  const { prisma } = await import("@/lib/prisma");
  vi.mocked(prisma.campaign.findFirst).mockResolvedValue(null);
  const { consumePfmPendingAttach } = await import("@/lib/oauth-pfm-pending-attach");
  vi.mocked(consumePfmPendingAttach).mockResolvedValue(null);
  mockUserFindUnique.mockResolvedValue({ id: "u1" });
  mockAccountFindUnique.mockResolvedValue({
    id: "ca_yt",
    campaignId: "camp_1",
    disconnectedAt: null,
    platform: "YOUTUBE",
    provider: "YOUTUBE_DIRECT",
  });
  mockAccountUpsert.mockResolvedValue({ id: "ca_yt", platform: "YOUTUBE" });
  mockAccountUpdateMany.mockResolvedValue({ count: 0 });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("PFM account webhook vs a YOUTUBE_DIRECT row", () => {
  it.each(["quota", "all"])("%s: acks and writes nothing", async (mode) => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", mode);
    const res = await POST(webhookReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, skipped: "youtube_direct" });
    expect(mockAccountUpsert).not.toHaveBeenCalled();
  });

  it("conversion after its initial read skips all follow-on account work", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "all");
    mockAccountFindUnique.mockResolvedValueOnce({ id: "ca_yt", platform: "YOUTUBE", provider: "POST_FOR_ME", campaignId: null, disconnectedAt: null });
    const response = await POST(webhookReq());
    expect(await response.json()).toEqual({ ok: true, skipped: "youtube_direct" });
    expect(mockAccountUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ provider: { not: "YOUTUBE_DIRECT" } }) }));
    expect(mockAccountUpsert).toHaveBeenCalledWith(expect.objectContaining({ update: {} }));
    const { consumePfmPendingAttach, recordPfmLinkedAccount } = await import("@/lib/oauth-pfm-pending-attach");
    expect(consumePfmPendingAttach).not.toHaveBeenCalled();
    expect(recordPfmLinkedAccount).not.toHaveBeenCalled();
  });

  it.each(["quota", "all"])("%s: late conversion cannot overwrite the linked identity or consume an unrelated pending intent", async (mode) => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", mode);
    const live = { id: "ca_yt", platform: "YOUTUBE", provider: "POST_FOR_ME", campaignId: null, disconnectedAt: null };
    mockAccountFindUnique.mockImplementation(async () => ({ ...live }));
    mockAccountUpdateMany.mockResolvedValueOnce({ count: 1 });
    const { consumePfmPendingAttach, recordPfmLinkedAccount } = await import("@/lib/oauth-pfm-pending-attach");
    let linkedIdentity = "chosen-channel-B";
    let pendingIntent: string | null = "chosen-deal";
    vi.mocked(recordPfmLinkedAccount).mockImplementationOnce(async () => { linkedIdentity = "stale-channel-A"; });
    vi.mocked(consumePfmPendingAttach).mockImplementationOnce(async () => { const value = pendingIntent; pendingIntent = null; return value; });
    const retirement = await import("@/lib/accounts/retire-superseded");
    const spy = vi.spyOn(retirement, "retireSupersededAccounts").mockImplementationOnce(async () => {
      Object.assign(live, { provider: "YOUTUBE_DIRECT", campaignId: "direct-deal" });
      return { retiredAccountIds: [], repointedTargetIds: [], duplicateTargetIds: [], adoptedCampaignId: null };
    });
    try {
      expect((await POST(webhookReq())).status).toBe(200);
      expect(linkedIdentity).toBe("chosen-channel-B");
      expect(pendingIntent).toBe("chosen-deal");
      expect(recordPfmLinkedAccount).not.toHaveBeenCalled();
      expect(consumePfmPendingAttach).not.toHaveBeenCalled();
      expect(live).toMatchObject({ provider: "YOUTUBE_DIRECT", campaignId: "direct-deal" });
    } finally { spy.mockRestore(); }
  });

  it("all: other platforms still record the linked identity and consume their attach intent", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "all");
    mockAccountFindUnique.mockResolvedValue({ id: "ca_ig", platform: "INSTAGRAM", provider: "POST_FOR_ME", campaignId: null, disconnectedAt: null });
    mockAccountUpsert.mockResolvedValue({ id: "ca_ig", platform: "INSTAGRAM", provider: "POST_FOR_ME" });
    await POST(webhookReq("instagram"));
    const { consumePfmPendingAttach, recordPfmLinkedAccount } = await import("@/lib/oauth-pfm-pending-attach");
    expect(recordPfmLinkedAccount).toHaveBeenCalledWith("u1", "INSTAGRAM", "spc_yt");
    expect(consumePfmPendingAttach).toHaveBeenCalledWith("u1", "INSTAGRAM");
  });

  it("off: today's behaviour, the row is re-asserted as Post for Me", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "off");
    await POST(webhookReq());
    expect(mockAccountUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: expect.objectContaining({ provider: "POST_FOR_ME" }) }),
    );
    const { consumePfmPendingAttach, recordPfmLinkedAccount } = await import("@/lib/oauth-pfm-pending-attach");
    expect(recordPfmLinkedAccount).toHaveBeenCalledWith("u1", "YOUTUBE", "spc_yt");
    expect(consumePfmPendingAttach).toHaveBeenCalledWith("u1", "YOUTUBE");
  });
});
