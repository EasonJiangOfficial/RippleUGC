/**
 * Integration tests for the YouTube pipeline seams in worker/index.ts.
 *
 * These tests extract and mirror the logic from the worker's publish dispatch
 * and auto-refresh sync loop, mocking all external dependencies (Prisma,
 * publishToYouTube, syncYouTubePosts, decrypt, refreshAccountToken) so no
 * real network calls or DB writes occur.
 *
 * Covered:
 *  1. YOUTUBE publish dispatch — happy path (correct args, platformPostId persisted)
 *  2. Title derivation — multi-line caption → whole caption, flattened, ≤100 chars
 *  3. Token refresh on 401 → retry via refreshAccountToken
 *  4. Auto-refresh views — syncYouTubePosts called and counts accumulated
 *  5. Warmup filter — YOUTUBE accounts excluded from warmup queue
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks ───────────────────────────────────────────────────────────────────

// Mock lib/posting/youtube before any imports that transitively pull it
vi.mock("@/lib/posting/youtube", () => ({
  publishToYouTube: vi.fn(),
}));

vi.mock("@/lib/posting/instagram", () => ({
  publishToInstagram: vi.fn(),
}));

vi.mock("@/lib/posting/tiktok", () => ({
  publishToTikTok: vi.fn(),
}));

vi.mock("@/lib/sync/youtube-sync", () => ({
  syncYouTubePosts: vi.fn(),
}));

vi.mock("@/lib/sync/instagram-sync", () => ({
  syncInstagramPosts: vi.fn(),
}));

vi.mock("@/lib/sync/tiktok-sync", () => ({
  syncTikTokPosts: vi.fn(),
}));

vi.mock("@/lib/encrypt", () => ({
  decrypt: vi.fn((token: string) => `decrypted:${token}`),
  encrypt: vi.fn((val: string) => `encrypted:${val}`),
}));

vi.mock("@/lib/token-refresh", () => ({
  refreshAccountToken: vi.fn(),
  refreshExpiringTokens: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    postTarget: { update: vi.fn() },
    scheduledPost: { update: vi.fn(), findUnique: vi.fn() },
    connectedAccount: { findUnique: vi.fn() },
    platformPost: { upsert: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    postLog: { create: vi.fn() },
  },
}));

// ─── Imports ─────────────────────────────────────────────────────────────────

import { publishToYouTube } from "@/lib/posting/youtube";
import { syncYouTubePosts } from "@/lib/sync/youtube-sync";
import { decrypt } from "@/lib/encrypt";
import { refreshAccountToken } from "@/lib/token-refresh";
import { prisma } from "@/lib/prisma";
import { buildYouTubePublishTitle } from "@/lib/posts/final-caption";

// ─── Types (mirrors worker internals) ────────────────────────────────────────

interface MockConnectedAccount {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  platformUserId: string;
  username: string;
  accessToken: string;
  tokenExpiresAt: Date | null;
  disconnectedAt: Date | null;
  browserCookies: string | null;
}

interface MockTarget {
  id: string;
  status: string;
  connectedAccount: MockConnectedAccount;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * The worker calls the real thing (worker/index.ts → buildYouTubePublishTitle),
 * so this seam calls it too rather than re-deriving a title that can drift.
 * Title = the WHOLE caption, flattened to one line and capped at 100.
 */
function deriveYouTubeTitle(caption: string): string {
  return buildYouTubePublishTitle(null, caption, null, null);
}

/**
 * Mirrors worker dispatch logic for a single target.
 * Returns the platformPostId written to the DB, or throws on error.
 */
async function dispatchYouTubeTarget(
  target: MockTarget,
  videoUrl: string,
  finalCaption: string,
): Promise<string> {
  const decryptedToken = vi.mocked(decrypt)(target.connectedAccount.accessToken);
  const ytTitle = deriveYouTubeTitle(finalCaption);
  const result = await vi.mocked(publishToYouTube)(
    decryptedToken,
    videoUrl,
    ytTitle,
    finalCaption,
  );

  await prisma.postTarget.update({
    where: { id: target.id },
    data: {
      status: "PUBLISHED",
      platformPostId: result.platformPostId,
      publishedAt: new Date(),
    },
  });

  return result.platformPostId;
}

/**
 * Mirrors worker token-refresh-then-retry logic.
 */
async function dispatchWithTokenRefreshRetry(
  target: MockTarget,
  videoUrl: string,
  caption: string,
): Promise<string> {
  const decryptedToken = vi.mocked(decrypt)(target.connectedAccount.accessToken);
  const ytTitle = deriveYouTubeTitle(caption);

  try {
    const result = await vi.mocked(publishToYouTube)(
      decryptedToken,
      videoUrl,
      ytTitle,
      caption,
    );
    return result.platformPostId;
  } catch (err: unknown) {
    const isAxiosLike = (e: unknown): e is { response?: { status?: number } } =>
      typeof e === "object" && e !== null && "response" in e;
    const status = isAxiosLike(err) ? err.response?.status : undefined;

    if (status === 401) {
      await vi.mocked(refreshAccountToken)(target.connectedAccount as Parameters<typeof refreshAccountToken>[0]);
      // Re-fetch updated token (mocked)
      const refreshed = await prisma.connectedAccount.findUnique({
        where: { id: target.connectedAccount.id },
        select: { accessToken: true },
      });
      const newRawToken = refreshed?.accessToken ?? target.connectedAccount.accessToken;
      const newDecryptedToken = vi.mocked(decrypt)(newRawToken);
      const retryResult = await vi.mocked(publishToYouTube)(
        newDecryptedToken,
        videoUrl,
        ytTitle,
        caption,
      );
      return retryResult.platformPostId;
    }
    throw err;
  }
}

/**
 * Mirrors auto-refresh sync loop for a single YOUTUBE account.
 */
async function syncYouTubeAccountViews(
  accountId: string,
  channelId: string,
  rawToken: string,
  viewFreezeDays: number,
): Promise<{ synced: number; errors: number }> {
  const token = vi.mocked(decrypt)(rawToken);
  return vi.mocked(syncYouTubePosts)(accountId, channelId, token, viewFreezeDays);
}

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeYouTubeAccount(overrides: Partial<MockConnectedAccount> = {}): MockConnectedAccount {
  return {
    id: "acct-yt-1",
    platform: "YOUTUBE",
    platformUserId: "channel-abc123",
    username: "mychannel",
    accessToken: "raw-encrypted-token",
    tokenExpiresAt: null,
    disconnectedAt: null,
    browserCookies: '{"session":"abc"}',
    ...overrides,
  };
}

function makeYouTubeTarget(overrides: Partial<MockTarget> = {}): MockTarget {
  return {
    id: "target-yt-1",
    status: "SCHEDULED",
    connectedAccount: makeYouTubeAccount(),
    ...overrides,
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("Worker dispatch — YouTube publish", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls publishToYouTube with decrypted token, signed videoUrl, derived title, and full caption", async () => {
    const caption = "My first Short\nThis is a great video\n#youtube";
    const videoUrl = "https://storage.example.com/signed/video.mp4?token=xyz";
    const target = makeYouTubeTarget();

    vi.mocked(publishToYouTube).mockResolvedValueOnce({ platformPostId: "yt-vid-123" });

    await dispatchYouTubeTarget(target, videoUrl, caption);

    expect(vi.mocked(publishToYouTube)).toHaveBeenCalledOnce();
    expect(vi.mocked(publishToYouTube)).toHaveBeenCalledWith(
      "decrypted:raw-encrypted-token",
      videoUrl,
      "My first Short This is a great video #youtube",
      caption,
    );
  });

  it("persists the returned platformPostId on the PostTarget", async () => {
    const target = makeYouTubeTarget();
    vi.mocked(publishToYouTube).mockResolvedValueOnce({ platformPostId: "yt-vid-999" });

    const platformPostId = await dispatchYouTubeTarget(target, "https://vid.url", "Caption");

    expect(platformPostId).toBe("yt-vid-999");
    expect(prisma.postTarget.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "target-yt-1" },
        data: expect.objectContaining({
          status: "PUBLISHED",
          platformPostId: "yt-vid-999",
        }),
      }),
    );
  });
});

describe("Worker dispatch — title derivation", () => {
  it("uses the WHOLE multi-line caption as the title, flattened to one line", () => {
    const caption = "First line is my title\nSecond line\nThird line";
    expect(deriveYouTubeTitle(caption)).toBe(
      "First line is my title Second line Third line",
    );
  });

  it("trims and collapses the caption's whitespace", () => {
    expect(deriveYouTubeTitle("  Trimmed Title  \nLine 2")).toBe(
      "Trimmed Title Line 2",
    );
  });

  it("falls back to Untitled when caption is empty", () => {
    expect(deriveYouTubeTitle("")).toBe("Untitled");
  });

  it("uses the later lines when the first line is only whitespace", () => {
    expect(deriveYouTubeTitle("   \nSome content")).toBe("Some content");
  });

  it("title is at most 100 chars", () => {
    const caption = `${"A".repeat(120)}\nSecond line`;
    // The cap is enforced here now (buildYouTubePublishTitle), not only in
    // publishToYouTube's safeTitle — the Data API refuses a >100 title.
    expect(deriveYouTubeTitle(caption)).toBe("A".repeat(100));
  });

  it("single-line caption uses the entire caption as title", () => {
    expect(deriveYouTubeTitle("Single line caption")).toBe("Single line caption");
  });
});

describe("Worker dispatch — token-refresh on 401", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls refreshAccountToken on 401 and retries publishToYouTube", async () => {
    const target = makeYouTubeTarget();
    const error401 = Object.assign(new Error("Unauthorized"), {
      response: { status: 401 },
    });

    vi.mocked(publishToYouTube)
      .mockRejectedValueOnce(error401)
      .mockResolvedValueOnce({ platformPostId: "yt-retry-ok" });

    vi.mocked(prisma.connectedAccount.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      accessToken: "fresh-encrypted-token",
    });

    const platformPostId = await dispatchWithTokenRefreshRetry(
      target,
      "https://vid.url",
      "Caption\nLine 2",
    );

    expect(vi.mocked(refreshAccountToken)).toHaveBeenCalledOnce();
    expect(vi.mocked(publishToYouTube)).toHaveBeenCalledTimes(2);
    expect(platformPostId).toBe("yt-retry-ok");
  });

  it("uses the refreshed (re-fetched) token for the retry call", async () => {
    const target = makeYouTubeTarget({
      connectedAccount: makeYouTubeAccount({ accessToken: "old-token" }),
    });
    const error401 = Object.assign(new Error("Unauthorized"), {
      response: { status: 401 },
    });

    vi.mocked(publishToYouTube)
      .mockRejectedValueOnce(error401)
      .mockResolvedValueOnce({ platformPostId: "yt-refreshed" });

    vi.mocked(prisma.connectedAccount.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      accessToken: "new-encrypted-token",
    });

    await dispatchWithTokenRefreshRetry(target, "https://vid.url", "Caption");

    // Second call to publishToYouTube must use the decrypted NEW token
    const secondCallToken = vi.mocked(publishToYouTube).mock.calls[1]?.[0];
    expect(secondCallToken).toBe("decrypted:new-encrypted-token");
  });

  it("does not retry on non-401 errors (rethrows)", async () => {
    const target = makeYouTubeTarget();
    const error500 = Object.assign(new Error("Server Error"), {
      response: { status: 500 },
    });

    vi.mocked(publishToYouTube).mockRejectedValueOnce(error500);

    await expect(
      dispatchWithTokenRefreshRetry(target, "https://vid.url", "Caption"),
    ).rejects.toThrow("Server Error");

    expect(vi.mocked(refreshAccountToken)).not.toHaveBeenCalled();
    expect(vi.mocked(publishToYouTube)).toHaveBeenCalledOnce();
  });
});

describe("Worker auto-refresh — syncYouTubePosts called with correct args", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("decrypts the token before passing to syncYouTubePosts", async () => {
    vi.mocked(syncYouTubePosts).mockResolvedValueOnce({ synced: 5, errors: 0 });

    const result = await syncYouTubeAccountViews(
      "acct-yt-1",
      "channel-abc123",
      "raw-encrypted-token",
      30,
    );

    expect(vi.mocked(syncYouTubePosts)).toHaveBeenCalledWith(
      "acct-yt-1",
      "channel-abc123",
      "decrypted:raw-encrypted-token",
      30,
    );
    expect(result.synced).toBe(5);
    expect(result.errors).toBe(0);
  });

  it("accumulates synced + error counts from multiple accounts", async () => {
    vi.mocked(syncYouTubePosts)
      .mockResolvedValueOnce({ synced: 3, errors: 0 })
      .mockResolvedValueOnce({ synced: 7, errors: 2 });

    const result1 = await syncYouTubeAccountViews("acct-1", "ch-1", "tok-1", 30);
    const result2 = await syncYouTubeAccountViews("acct-2", "ch-2", "tok-2", 30);

    const totalSynced = result1.synced + result2.synced;
    const totalErrors = result1.errors + result2.errors;

    expect(totalSynced).toBe(10);
    expect(totalErrors).toBe(2);
  });

  it("passes custom viewFreezeDays through to syncYouTubePosts", async () => {
    vi.mocked(syncYouTubePosts).mockResolvedValueOnce({ synced: 0, errors: 0 });

    await syncYouTubeAccountViews("acct-1", "ch-1", "tok", 14);

    expect(vi.mocked(syncYouTubePosts)).toHaveBeenCalledWith(
      "acct-1",
      "ch-1",
      "decrypted:tok",
      14,
    );
  });
});

/*
 * TOMBSTONE (2026-08-08): `describe("Worker warmup filter — YOUTUBE excluded")`
 * lived here, alongside the `filterWarmupAccounts` mirror of the worker's
 * eligibility filter (`autoWarmup && browserCookies !== null && platform ∈
 * {INSTAGRAM, TIKTOK}`). Its point was that YouTube is API-only and never warms
 * up. The whole in-app warmup product — the filter, the `autoWarmup` column and
 * the publish-time warmup enqueue — was deleted, so the filter it mirrored no
 * longer exists to drift from. See the tombstone in lib/posts/warmup-gate.ts.
 */
