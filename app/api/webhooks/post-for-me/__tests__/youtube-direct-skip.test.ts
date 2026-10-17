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

function webhookReq(): NextRequest {
  return new Request("http://localhost/api/webhooks/post-for-me", {
    method: "POST",
    headers: { "content-type": "application/json", "post-for-me-webhook-secret": "secret" },
    body: JSON.stringify({
      event_type: "social.account.updated",
      data: { id: "spc_yt", platform: "youtube", user_id: CHANNEL, external_id: "u1", status: "connected" },
    }),
  }) as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("POST_FOR_ME_WEBHOOK_SECRET", "secret");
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

  it("off: today's behaviour, the row is re-asserted as Post for Me", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "off");
    await POST(webhookReq());
    expect(mockAccountUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: expect.objectContaining({ provider: "POST_FOR_ME" }) }),
    );
  });
});
