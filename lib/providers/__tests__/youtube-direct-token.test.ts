/**
 * YOUTUBE_DIRECT refreshes an expired (or nearly expired) Google access token
 * before it touches the API. The worker refreshes before its own publish, but
 * the retry engine — which the 00:05 Pacific quota replay goes through — and
 * the syncs did not, and a Google access token lives ONE HOUR. Without this a
 * deferred retry on a converted channel would always 401.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  publishToYouTube: vi.fn(),
  syncYouTubePosts: vi.fn(),
  refreshAccountToken: vi.fn(),
  findUnique: vi.fn(),
}));

vi.mock("@/lib/posting/youtube", () => ({ publishToYouTube: mocks.publishToYouTube }));
vi.mock("@/lib/sync/youtube-sync", () => ({ syncYouTubePosts: mocks.syncYouTubePosts }));
vi.mock("@/lib/token-refresh", () => ({ refreshAccountToken: mocks.refreshAccountToken }));
vi.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findUnique: mocks.findUnique } } }));
vi.mock("@/lib/encrypt", () => ({ decrypt: (t: string) => `plain(${t})` }));

import { youtubeDirectProvider } from "@/lib/providers/youtube-direct";

const yt = { title: "T", privacyStatus: "public" as const, categoryId: "24", madeForKids: false };
const account = (tokenExpiresAt: Date | null) =>
  ({
    id: "ca_yt",
    platform: "YOUTUBE",
    platformUserId: "UCaaaaaaaaaaaaaaaaaaaaaa",
    provider: "YOUTUBE_DIRECT",
    accessToken: "enc-stale",
    tokenExpiresAt,
  }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.publishToYouTube.mockResolvedValue({ platformPostId: "v1" });
  mocks.syncYouTubePosts.mockResolvedValue({ synced: 0, errors: 0 });
  mocks.findUnique.mockResolvedValue({ id: "ca_yt", accessToken: "enc-fresh" });
});

describe("youtubeDirectProvider token freshness", () => {
  it("publish: an expired token is refreshed first and the FRESH one is used", async () => {
    await youtubeDirectProvider.publish(account(new Date(Date.now() - 60_000)), {
      videoUrl: "https://x/v.mp4",
      caption: "c",
      youtube: yt,
    });
    expect(mocks.refreshAccountToken).toHaveBeenCalledTimes(1);
    expect(mocks.publishToYouTube.mock.calls[0][0]).toBe("plain(enc-fresh)");
  });

  it("publish: a token expiring within 5 minutes is refreshed too", async () => {
    await youtubeDirectProvider.publish(account(new Date(Date.now() + 60_000)), {
      videoUrl: "https://x/v.mp4",
      caption: "c",
      youtube: yt,
    });
    expect(mocks.refreshAccountToken).toHaveBeenCalledTimes(1);
  });

  it("publish: a fresh token is used as-is, no refresh round trip", async () => {
    await youtubeDirectProvider.publish(account(new Date(Date.now() + 30 * 60_000)), {
      videoUrl: "https://x/v.mp4",
      caption: "c",
      youtube: yt,
    });
    expect(mocks.refreshAccountToken).not.toHaveBeenCalled();
    expect(mocks.publishToYouTube.mock.calls[0][0]).toBe("plain(enc-stale)");
  });

  it("sync: refreshes an expired token before reading the channel", async () => {
    await youtubeDirectProvider.syncPosts(account(new Date(Date.now() - 60_000)));
    expect(mocks.refreshAccountToken).toHaveBeenCalledTimes(1);
    expect(mocks.syncYouTubePosts.mock.calls[0][2]).toBe("plain(enc-fresh)");
  });

  it("a failed refresh fails the publish (reported as a reconnect), never posts", async () => {
    mocks.refreshAccountToken.mockRejectedValue(new Error("invalid_grant"));
    await expect(
      youtubeDirectProvider.publish(account(new Date(Date.now() - 60_000)), {
        videoUrl: "https://x/v.mp4",
        caption: "c",
        youtube: yt,
      }),
    ).rejects.toThrow("invalid_grant");
    expect(mocks.publishToYouTube).not.toHaveBeenCalled();
  });
});
