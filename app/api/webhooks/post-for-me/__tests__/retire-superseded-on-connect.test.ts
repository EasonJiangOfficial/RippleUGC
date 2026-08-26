/**
 * PFM webhook — the connect path must not be able to MINT a duplicate.
 *
 * The upsert keys on `(userId, platform, platformUserId)`, which never matches
 * across providers: Outstand hands back `2823…` for an Instagram account where
 * Post for Me hands back a `17841…` IGSID. So connecting one social account
 * through a second provider inserts a SECOND live ConnectedAccount and syncs a
 * second full set of PlatformPost rows for the same media — production reached
 * 247 duplicate Instagram rows this way.
 *
 * `lib/providers/pfm-reconcile.ts` retires the superseded row after its
 * upsert, as the Outstand callback did before PR #1509 deleted that provider.
 * THIS route — its own comment calls it "the PRIMARY connect path" — did not,
 * which is the gap.
 *
 * These tests run the REAL `retireSupersededAccounts` against a mocked Prisma,
 * so they fail if the call is removed AND if it is wired up wrongly.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUserFindUnique = vi.fn();
const mockAccountFindUnique = vi.fn();
const mockAccountFindMany = vi.fn();
const mockAccountUpsert = vi.fn();
const mockAccountUpdate = vi.fn();
const mockAccountUpdateMany = vi.fn();
const mockTargetFindMany = vi.fn();
const mockTargetUpdateMany = vi.fn();
const mockPlatformPostFindFirst = vi.fn();
const mockConsume = vi.fn();
const mockRecordLinked = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    campaign: { findFirst: vi.fn() },
    connectedAccount: {
      findUnique: (...a: unknown[]) => mockAccountFindUnique(...a),
      findMany: (...a: unknown[]) => mockAccountFindMany(...a),
      upsert: (...a: unknown[]) => mockAccountUpsert(...a),
      update: (...a: unknown[]) => mockAccountUpdate(...a),
      updateMany: (...a: unknown[]) => mockAccountUpdateMany(...a),
    },
    postTarget: {
      findMany: (...a: unknown[]) => mockTargetFindMany(...a),
      updateMany: (...a: unknown[]) => mockTargetUpdateMany(...a),
    },
    platformPost: {
      findFirst: (...a: unknown[]) => mockPlatformPostFindFirst(...a),
    },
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
vi.mock("next/server", async () => {
  const actual =
    await vi.importActual<typeof import("next/server")>("next/server");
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

/** The survivor: @creator on Instagram, freshly connected through PFM. */
const SURVIVOR = {
  id: "acct-pfm",
  userId: "u1",
  platform: "INSTAGRAM",
  username: "creator",
  provider: "POST_FOR_ME",
  platformUserId: "17841426004801",
  campaignId: null,
};

/** The row this connect supersedes: SAME handle, Outstand, still live. */
const OUTSTAND_TWIN = {
  id: "acct-outstand",
  username: "@Creator",
  provider: "OUTSTAND",
  campaignId: "camp1",
};

const connectedEvent = {
  event_type: "social.account.created",
  data: {
    id: "sa_ig",
    platform: "instagram",
    user_id: "17841426004801",
    external_id: "u1",
    status: "connected",
    username: "creator",
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.POST_FOR_ME_WEBHOOK_SECRET = "secret";
  mockUserFindUnique.mockResolvedValue({ id: "u1" });
  mockAccountFindUnique.mockResolvedValue(null);
  mockAccountUpsert.mockResolvedValue(SURVIVOR);
  mockPlatformPostFindFirst.mockResolvedValue(null);
  mockAccountUpdateMany.mockResolvedValue({ count: 1 });
  mockAccountUpdate.mockResolvedValue({});
  mockTargetFindMany.mockResolvedValue([]);
  mockTargetUpdateMany.mockResolvedValue({ count: 0 });
  // No pending campaign intent — keep this test about the retire leg only.
  mockConsume.mockResolvedValue(null);
});

describe("PFM webhook connect cannot leave a duplicate live", () => {
  it("retires the live Outstand row for the same handle", async () => {
    mockAccountFindMany.mockResolvedValue([OUTSTAND_TWIN]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await POST(webhookReq(connectedEvent) as any);
    expect(res.status).toBe(200);

    // Looked for LIVE siblings of a DIFFERENT provider — the safety rail that
    // stops two genuinely different PFM accounts from ever merging.
    expect(mockAccountFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: "u1",
          platform: "INSTAGRAM",
          disconnectedAt: null,
          id: { not: "acct-pfm" },
          provider: { not: "POST_FOR_ME" },
        }),
      }),
    );

    // Stamped disconnectedAt on the twin, and ONLY that.
    const retire = mockAccountUpdateMany.mock.calls.find(
      (c) =>
        JSON.stringify((c[0] as { where: unknown }).where).includes(
          "acct-outstand",
        ),
    );
    expect(retire).toBeDefined();
    const arg = retire![0] as {
      where: { id: { in: string[] } };
      data: Record<string, unknown>;
    };
    expect(arg.where.id.in).toEqual(["acct-outstand"]);
    expect(Object.keys(arg.data)).toEqual(["disconnectedAt"]);
    expect(arg.data.disconnectedAt).toBeInstanceOf(Date);
  });

  it("leaves a same-provider sibling alone (multi-account is legitimate)", async () => {
    // findSupersededAccounts filters by provider in the query; a caller that
    // dropped that rail would hand back a POST_FOR_ME row here, and the
    // handle filter would still match it. Assert we never retire it.
    mockAccountFindMany.mockResolvedValue([
      { id: "acct-other-pfm", username: "creator", provider: "POST_FOR_ME", campaignId: null },
    ]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await POST(webhookReq(connectedEvent) as any);

    const where = mockAccountFindMany.mock.calls[0][0] as {
      where: { provider: unknown };
    };
    expect(where.where.provider).toEqual({ not: "POST_FOR_ME" });
  });

  it("a failure in the retire leg never fails the connect", async () => {
    mockAccountFindMany.mockRejectedValue(new Error("db down"));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await POST(webhookReq(connectedEvent) as any);
    expect(res.status).toBe(200);
  });
});
