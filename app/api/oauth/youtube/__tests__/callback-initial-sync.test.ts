/**
 * GET /api/oauth/youtube/callback — initial full-history sync wiring.
 *
 * Bug history (the "YouTube shows 0 posts" report): the callback kicked the
 * initial sync with a BARE fire-and-forget promise chain. On Vercel the
 * serverless function is killed the moment the OAuth redirect response
 * returns, truncating syncYouTubePosts mid-loop — the exact failure mode the
 * IG + TikTok callbacks were already fixed for with `after()`. A freshly
 * connected channel could end up with zero/partial PlatformPost rows.
 *
 * These tests pin:
 *   - A successful connect SCHEDULES the full-history sync via after()
 *     (post-response, kept alive) with the saved account + channel + token.
 *   - A failing sync inside after() never breaks the connect response.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  verifyOAuthNonce: vi.fn(),
  isReviewer: vi.fn(),
  axiosPost: vi.fn(),
  axiosGet: vi.fn(),
  syncYouTubePosts: vi.fn(),
  migrateLinksAfterReconnect: vi.fn(),
  matchQueueAdd: vi.fn(),
  popupCloseOrRedirect: vi.fn(),
  syncBrandInspirationForCreator: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn() },
    connectedAccount: { upsert: vi.fn(), findFirst: vi.fn() },
    brandMembership: { findMany: vi.fn() },
  },
  afterCallbacks: [] as Array<() => Promise<void>>,
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/oauth-state", () => ({
  verifyOAuthNonce: (...a: unknown[]) => mocks.verifyOAuthNonce(...a),
}));
vi.mock("@/lib/feature-flags", () => ({
  isReviewer: (...a: unknown[]) => mocks.isReviewer(...a),
}));
vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: (...a: unknown[]) => mocks.axiosPost(...a),
      get: (...a: unknown[]) => mocks.axiosGet(...a),
    },
  };
});
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/encrypt", () => ({ encrypt: (s: string) => `enc:${s}` }));
vi.mock("@/lib/sync/youtube-sync", () => ({
  syncYouTubePosts: (...a: unknown[]) => mocks.syncYouTubePosts(...a),
}));
vi.mock("@/lib/queue", () => ({
  matchJobId: (id: string) => `match-user-${id}-${Math.floor(Date.now() / 60_000)}`,
  matchQueue: { add: (...a: unknown[]) => mocks.matchQueueAdd(...a) },
}));
// Happy path: the channel is not already claimed by another RippleUGC user.
vi.mock("@/lib/connected-account/claim-guard", () => ({
  findConflictingClaim: vi.fn().mockResolvedValue(null),
}));
// The row write moved into one transaction (lib/connected-account/
// youtube-direct-connect.ts, tested on its own). It hands back the saved row,
// which is what the after() sync below is scheduled with.
vi.mock("@/lib/connected-account/youtube-direct-connect", () => ({
  saveYouTubeDirectConnection: async (args: unknown) => ({
    ok: true,
    account: await mocks.prisma.connectedAccount.upsert(args),
    convertedFrom: null,
  }),
}));
// Happy path: not a trial-recycle (no fingerprint conflict).
vi.mock("@/lib/connected-account/trial-fingerprint", () => ({
  recordFingerprintAndEnforce: vi.fn().mockResolvedValue({ recycled: false }),
}));
vi.mock("@/lib/matching/migrate-links", () => ({
  migrateLinksAfterReconnect: (...a: unknown[]) =>
    mocks.migrateLinksAfterReconnect(...a),
}));
vi.mock("@/lib/oauth-callback", () => ({
  popupCloseOrRedirect: (...a: unknown[]) => mocks.popupCloseOrRedirect(...a),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  syncBrandInspirationForCreator: (...a: unknown[]) =>
    mocks.syncBrandInspirationForCreator(...a),
}));
vi.mock("@/lib/alerts/wrappers", () => ({
  withRouteAlerts: (_cfg: unknown, handler: unknown) => handler,
}));
vi.mock("@/lib/alerts/registry", () => ({
  ALERT_SOURCES: new Proxy({}, { get: () => "test-source" }),
  ALERT_CODES: new Proxy({}, { get: () => "test-code" }),
}));
vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>(
    "next/server",
  );
  return {
    ...actual,
    after: (cb: () => Promise<void>) => {
      mocks.afterCallbacks.push(cb);
    },
  };
});

import { GET } from "@/app/api/oauth/youtube/callback/route";

const CHANNEL_ID = "UC_chan_1";
const SAVED_ACCOUNT = { id: "acc-yt-1", platform: "YOUTUBE" };

function makeRequest() {
  return new NextRequest(
    "http://localhost/api/oauth/youtube/callback?code=auth-code&state=nonce-1",
  );
}

async function flushAfter() {
  for (const cb of mocks.afterCallbacks) {
    await cb();
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.afterCallbacks.length = 0;
  process.env.NEXTAUTH_URL = "http://localhost";
  process.env.GOOGLE_CLIENT_ID = "gid";
  process.env.GOOGLE_CLIENT_SECRET = "gsecret";
  mocks.requireSession.mockResolvedValue({
    session: { user: { adminRole: "REVIEWER", email: "r@example.com" } },
    userId: "u1",
    error: null,
  });
  mocks.isReviewer.mockReturnValue(true);
  mocks.verifyOAuthNonce.mockResolvedValue(true);
  mocks.axiosPost.mockResolvedValue({
    data: {
      access_token: "ya29.fresh",
      refresh_token: "1//refresh",
      expires_in: 3600,
    },
  });
  mocks.axiosGet.mockResolvedValue({
    data: {
      items: [{ id: CHANNEL_ID, snippet: { title: "My Channel" } }],
    },
  });
  mocks.prisma.campaign.findFirst.mockResolvedValue(null);
  mocks.prisma.connectedAccount.upsert.mockResolvedValue(SAVED_ACCOUNT);
  mocks.prisma.connectedAccount.findFirst.mockResolvedValue(SAVED_ACCOUNT);
  mocks.prisma.brandMembership.findMany.mockResolvedValue([]);
  mocks.syncYouTubePosts.mockResolvedValue({ synced: 10, errors: 0 });
  mocks.migrateLinksAfterReconnect.mockResolvedValue(undefined);
  mocks.matchQueueAdd.mockResolvedValue(undefined);
  // Return a NextResponse (not a bare web Response) so it faithfully mirrors
  // the real popupCloseOrRedirect return type — the handler calls
  // res.cookies.delete("wizard_return") on both the success and failure paths,
  // and only NextResponse carries a `.cookies` accessor.
  mocks.popupCloseOrRedirect.mockImplementation(
    () => new NextResponse("ok", { status: 200 }),
  );
});

describe("YouTube OAuth callback — initial sync wiring", () => {
  it("schedules the full-history sync via after() with account + channel + token", async () => {
    await GET(makeRequest());

    // The sync is REGISTERED post-response (not yet run)...
    expect(mocks.afterCallbacks.length).toBeGreaterThan(0);
    expect(mocks.syncYouTubePosts).not.toHaveBeenCalled();

    // ...and runs with the right wiring once the response is out.
    await flushAfter();
    expect(mocks.syncYouTubePosts).toHaveBeenCalledWith(
      SAVED_ACCOUNT.id,
      CHANNEL_ID,
      "ya29.fresh",
    );
    expect(mocks.migrateLinksAfterReconnect).toHaveBeenCalledWith(
      "u1",
      SAVED_ACCOUNT.id,
    );
    expect(mocks.matchQueueAdd).toHaveBeenCalledWith(
      "match-after-oauth",
      { userId: "u1" },
      { jobId: expect.stringMatching(/^match-user-u1-\d+$/) },
    );
  });

  it("reports success to the opener before the sync has run", async () => {
    await GET(makeRequest());

    const successCall = mocks.popupCloseOrRedirect.mock.calls[0];
    // popupCloseOrRedirect(req, url, platform, success)
    expect(successCall[2]).toBe("youtube");
    expect(successCall[3]).toBe(true);
  });

  it("a failing initial sync never breaks the connect (response already ok)", async () => {
    mocks.syncYouTubePosts.mockRejectedValue(new Error("quota exceeded"));

    await GET(makeRequest());
    await expect(flushAfter()).resolves.toBeUndefined();

    const successCall = mocks.popupCloseOrRedirect.mock.calls[0];
    expect(successCall[3]).toBe(true);
  });

  it("a failing brand-inspiration propagation is contained too", async () => {
    mocks.prisma.brandMembership.findMany.mockRejectedValue(
      new Error("db down"),
    );

    await GET(makeRequest());
    await expect(flushAfter()).resolves.toBeUndefined();
    expect(mocks.syncYouTubePosts).toHaveBeenCalledTimes(1);
  });
});
