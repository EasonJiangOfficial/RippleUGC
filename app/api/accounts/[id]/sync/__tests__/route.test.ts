/**
 * Tests for POST /api/accounts/[id]/sync — the manual per-account re-sync.
 *
 * Bug history (the "YouTube shows 0 posts" report): this route used to 400
 * with "Unsupported platform" for anything that wasn't INSTAGRAM/TIKTOK, so
 * YouTube + Facebook accounts had NO manual backfill path at all. A YouTube
 * account whose one-shot on-connect sync landed empty stayed at zero
 * PlatformPost rows forever.
 *
 * These tests pin:
 *   - All four platforms (IG, TikTok, YouTube, Facebook) are syncable.
 *   - Stale direct-provider tokens are refreshed before the sync
 *     (YouTube direct tokens expire after 1 hour).
 *   - Ownership (404) and rate-limit (429) guards still hold.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockAccountFindFirst = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findFirst: (...a: unknown[]) => mockAccountFindFirst(...a),
    },
  },
}));

const mockCheckRateLimit = vi.fn();
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
}));

const mockSyncPostsForAccount = vi.fn();
vi.mock("@/lib/providers", () => ({
  syncPostsForAccount: (...a: unknown[]) => mockSyncPostsForAccount(...a),
}));

const mockEnsureFreshAccountToken = vi.fn();
vi.mock("@/lib/token-refresh", () => ({
  ensureFreshAccountToken: (...a: unknown[]) =>
    mockEnsureFreshAccountToken(...a),
}));

const mockSyncFollowerCount = vi.fn();
vi.mock("@/lib/sync/follower-sync", () => ({
  syncFollowerCount: (...a: unknown[]) => mockSyncFollowerCount(...a),
}));

import { POST } from "@/app/api/accounts/[id]/sync/route";

function makeAccount(platform: string, overrides: Record<string, unknown> = {}) {
  return {
    id: "acc-1",
    userId: "u1",
    platform,
    provider: "POST_FOR_ME",
    username: "someone",
    ...overrides,
  };
}

async function invoke(id = "acc-1") {
  const req = new NextRequest(`http://localhost/api/accounts/${id}/sync`, {
    method: "POST",
  });
  return POST(req, { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockSyncPostsForAccount.mockResolvedValue({ synced: 5, errors: 0 });
  mockSyncFollowerCount.mockResolvedValue(null);
  // Default: token already fresh — pass the account straight through.
  mockEnsureFreshAccountToken.mockImplementation(async (a: unknown) => a);
});

describe("POST /api/accounts/[id]/sync — platform coverage", () => {
  it.each(["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"])(
    "syncs a %s account (200 + provider-routed sync call)",
    async (platform) => {
      const account = makeAccount(platform);
      mockAccountFindFirst.mockResolvedValue(account);

      const res = await invoke();

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ synced: 5, errors: 0 });
      expect(mockSyncPostsForAccount).toHaveBeenCalledTimes(1);
      expect(mockSyncPostsForAccount).toHaveBeenCalledWith(
        account,
        expect.objectContaining({ manualContext: expect.any(Object) }),
      );
      // Follower count (Audience tile) rides the same manual-sync trigger,
      // at the user-facing interactive budget tier.
      expect(mockSyncFollowerCount).toHaveBeenCalledTimes(1);
      expect(mockSyncFollowerCount).toHaveBeenCalledWith(account, {
        tier: "interactive",
      });
    },
  );

  it("still rejects an unknown platform value with 400", async () => {
    mockAccountFindFirst.mockResolvedValue(makeAccount("MYSPACE"));

    const res = await invoke();

    expect(res.status).toBe(400);
    expect(mockSyncPostsForAccount).not.toHaveBeenCalled();
  });
});

describe("POST /api/accounts/[id]/sync — token freshness", () => {
  it("syncs with the refreshed account row when the token was stale", async () => {
    const stale = makeAccount("YOUTUBE", { provider: "YOUTUBE_DIRECT" });
    const refreshed = { ...stale, accessToken: "enc:new-token" };
    mockAccountFindFirst.mockResolvedValue(stale);
    mockEnsureFreshAccountToken.mockResolvedValue(refreshed);

    const res = await invoke();

    expect(res.status).toBe(200);
    expect(mockEnsureFreshAccountToken).toHaveBeenCalledWith(stale);
    expect(mockSyncPostsForAccount).toHaveBeenCalledWith(
      refreshed,
      expect.objectContaining({ manualContext: expect.any(Object) }),
    );
    // The follower refresh also receives the REFRESHED row.
    expect(mockSyncFollowerCount).toHaveBeenCalledWith(refreshed, {
      tier: "interactive",
    });
  });

  it("returns 500 when the token refresh fails (caller surfaces reconnect)", async () => {
    mockAccountFindFirst.mockResolvedValue(
      makeAccount("YOUTUBE", { provider: "YOUTUBE_DIRECT" }),
    );
    mockEnsureFreshAccountToken.mockRejectedValue(new Error("invalid_grant"));

    const res = await invoke();

    expect(res.status).toBe(500);
    expect(mockSyncPostsForAccount).not.toHaveBeenCalled();
  });
});

describe("POST /api/accounts/[id]/sync — guards", () => {
  it("404s for an account the user does not own", async () => {
    mockAccountFindFirst.mockResolvedValue(null);

    const res = await invoke();

    expect(res.status).toBe(404);
    expect(mockSyncPostsForAccount).not.toHaveBeenCalled();
  });

  it("429s when the per-account sync rate limit is exhausted", async () => {
    mockAccountFindFirst.mockResolvedValue(makeAccount("YOUTUBE"));
    mockCheckRateLimit.mockResolvedValue({ allowed: false, retryAfterSec: 60 });

    const res = await invoke();

    expect(res.status).toBe(429);
    expect(mockSyncPostsForAccount).not.toHaveBeenCalled();
    // Guarded requests never reach the follower fetch either.
    expect(mockSyncFollowerCount).not.toHaveBeenCalled();
  });
});

/**
 * A retired account has no card on any surface, so nothing can legitimately
 * ask this route to re-sync it (2026-08-20). Before the fix the lookup matched
 * on id + userId only, so a stale tab — or a poll left running across a
 * reconnect — kept draining the dead row's feed. That is the report: a card
 * reading "Needs Reconnect" with a "Syncing posts… 191 so far" bar under it.
 *
 * The mock filters like the real query instead of returning a fixed row, so
 * the assertion is on the WHERE clause the route actually sends.
 */
describe("POST /api/accounts/[id]/sync — retired accounts", () => {
  /** Answers only rows that satisfy every clause the route asked for. */
  function findFirstOver(rows: Record<string, unknown>[]) {
    mockAccountFindFirst.mockImplementation(async (args: unknown) => {
      const where = (args as { where: Record<string, unknown> }).where;
      return (
        rows.find((row) =>
          Object.entries(where).every(([k, v]) =>
            v === null ? row[k] == null : row[k] === v,
          ),
        ) ?? null
      );
    });
  }

  it("404s a retired account instead of syncing it", async () => {
    findFirstOver([
      makeAccount("INSTAGRAM", { disconnectedAt: new Date("2026-08-20") }),
    ]);

    const res = await invoke();

    expect(res.status).toBe(404);
    expect(mockSyncPostsForAccount).not.toHaveBeenCalled();
    expect(mockSyncFollowerCount).not.toHaveBeenCalled();
  });

  it("still syncs the live row a reconnect left behind", async () => {
    // Same creator, same handle, same platform — only the retired twin must
    // be refused. Refusing both would break the manual re-sync button.
    findFirstOver([
      makeAccount("INSTAGRAM", { id: "acc-1", disconnectedAt: null }),
    ]);

    const res = await invoke();

    expect(res.status).toBe(200);
    expect(mockSyncPostsForAccount).toHaveBeenCalledTimes(1);
  });

  it("404s another user's account even when it is live", async () => {
    findFirstOver([
      makeAccount("INSTAGRAM", { userId: "u2", disconnectedAt: null }),
    ]);

    const res = await invoke();

    expect(res.status).toBe(404);
    expect(mockSyncPostsForAccount).not.toHaveBeenCalled();
  });
});
