/**
 * GET /api/posts/[id]/insights — an aggregator-published target must not reach
 * the Graph API.
 *
 * This route had NO provider guard at all: a published OUTSTAND (or
 * POST_FOR_ME) Instagram target decrypted its PLACEHOLDER accessToken — which
 * decrypts fine — and sent it to Graph, so the creator got "Could not decrypt /
 * Graph did not return data" plus a "reconnect this account" prompt that can
 * never help. It now answers 200 with null insights and an honest reason.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  scopeControlledCampaignIds: vi.fn(),
  connectedAccountScopeWhere: vi.fn(),
  decrypt: vi.fn((v: string) => v),
  fetchMediaInsights: vi.fn(),
  prisma: {
    scheduledPost: { findFirst: vi.fn() },
    platformPost: { findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/community/session-scope", () => ({
  scopeControlledCampaignIds: (o: string, ids: string[]) =>
    mocks.scopeControlledCampaignIds(o, ids),
  connectedAccountScopeWhere: (o: string, u: string) =>
    mocks.connectedAccountScopeWhere(o, u),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/encrypt", () => ({ decrypt: (v: string) => mocks.decrypt(v) }));
vi.mock("@/lib/instagram/insights", () => ({
  fetchMediaInsights: (...a: unknown[]) => mocks.fetchMediaInsights(...a),
}));

import { GET } from "@/app/api/posts/[id]/insights/route";

function post(provider: string) {
  return {
    id: "p1",
    status: "PUBLISHED",
    campaignId: "camp1",
    targets: [
      {
        platformPostId: "ig-media-1",
        status: "PUBLISHED",
        connectedAccount: {
          id: "acc1",
          platformUserId: "pu1",
          accessToken: "outstand:12345",
          provider,
        },
      },
    ],
  };
}

function call() {
  return GET(new Request("http://localhost/api/posts/p1/insights"), {
    params: Promise.resolve({ id: "p1" }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: "u1",
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
  mocks.prisma.platformPost.findFirst.mockResolvedValue({ mediaType: "VIDEO" });
  // What Graph gives back for a placeholder token.
  mocks.fetchMediaInsights.mockResolvedValue(null);
});

describe("aggregator-published targets answer 200/null instead of calling Graph", () => {
  it.each(["OUTSTAND", "POST_FOR_ME"])(
    "%s: no decrypt, no Graph call, no reconnect advice",
    async (provider) => {
      mocks.prisma.scheduledPost.findFirst.mockResolvedValue(post(provider));

      const res = await call();
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.insights).toBeNull();
      expect(mocks.fetchMediaInsights).not.toHaveBeenCalled();
      expect(mocks.decrypt).not.toHaveBeenCalled();
      expect(body.error).toMatch(/not available for this account/i);
      expect(body.error).not.toMatch(/reconnect/i);
    },
  );

  it("selects the provider column, or the guard reads undefined and never fires", async () => {
    mocks.prisma.scheduledPost.findFirst.mockResolvedValue(post("OUTSTAND"));

    await call();

    const arg = mocks.prisma.scheduledPost.findFirst.mock.calls[0][0];
    expect(arg.select.targets.select.connectedAccount.select.provider).toBe(true);
  });
});
