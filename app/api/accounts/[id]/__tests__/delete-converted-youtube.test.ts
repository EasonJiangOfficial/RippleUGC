/**
 * DELETE /api/accounts/[id] on a channel converted in place from Post for Me
 * to YOUTUBE_DIRECT. The channel is still connected at Post for Me, so it must
 * be released there too; otherwise the next reconcile pulls it back in as a
 * fresh Post for Me row the creator just deleted.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  disconnect: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ userId: "user-1", error: null }),
}));
vi.mock("@/lib/prisma", () => {
  const tx = {
    unifiedVideoLink: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
    unifiedVideo: { delete: vi.fn(async () => ({})) },
    connectedAccount: { delete: vi.fn(async () => ({})) },
    postTarget: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
    scheduledPost: { delete: vi.fn(async () => ({})) },
  };
  return {
    prisma: {
      connectedAccount: { findFirst: (...a: unknown[]) => mocks.findFirst(...a) },
      brandMembership: { findMany: vi.fn(async () => []) },
      $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    },
  };
});
vi.mock("@/lib/providers/post-for-me", () => ({
  disconnectSocialAccount: (...a: unknown[]) => mocks.disconnect(...a),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/brand-inspiration", () => ({
  removeCreatorFromBrandInspiration: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/matching/trigger", () => ({
  triggerMatchIfCampaignCrossPlatform: vi.fn().mockResolvedValue(undefined),
}));

import { DELETE } from "@/app/api/accounts/[id]/route";

const params = { params: Promise.resolve({ id: "ca_yt" }) };
const req = () => new NextRequest("http://localhost/api/accounts/ca_yt", { method: "DELETE" });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.disconnect.mockResolvedValue(undefined);
});

describe("deleting a YOUTUBE_DIRECT channel", () => {
  it("converted from Post for Me (kept its PFM id): releases it at Post for Me", async () => {
    mocks.findFirst.mockResolvedValue({
      id: "ca_yt",
      platform: "YOUTUBE",
      username: "My Channel",
      provider: "YOUTUBE_DIRECT",
      providerAccountId: "spc_yt",
      campaignId: null,
    });
    const res = await DELETE(req(), params);
    expect(mocks.disconnect).toHaveBeenCalledWith("spc_yt");
    expect(await res.json()).toMatchObject({ success: true, pfmDisconnect: { attempted: true, success: true } });
  });

  it("connected direct from the start (no PFM id): never calls Post for Me", async () => {
    mocks.findFirst.mockResolvedValue({
      id: "ca_yt",
      platform: "YOUTUBE",
      username: "Reviewer Channel",
      provider: "YOUTUBE_DIRECT",
      providerAccountId: null,
      campaignId: null,
    });
    const res = await DELETE(req(), params);
    expect(mocks.disconnect).not.toHaveBeenCalled();
    expect(await res.json()).toMatchObject({ success: true, pfmDisconnect: { attempted: false } });
  });
});
