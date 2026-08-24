/**
 * Provider-routing tests for YouTube.
 *
 * Routing rules (lib/providers/registry.ts):
 *   - Reviewers (adminRole === "REVIEWER")  → YOUTUBE_DIRECT
 *   - USER / ADMIN / anyone else            → POST_FOR_ME
 *   - resolveDirectProviderFor(YOUTUBE)     → YOUTUBE_DIRECT
 *   - getProvider("YOUTUBE_DIRECT")         → youtubeDirectProvider
 *
 * The YOUTUBE_DIRECT provider is platform-locked to YouTube; POST_FOR_ME
 * is an aggregator that also supports YouTube.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// publishToYouTube / syncYouTubePosts are pulled in transitively when
// getProvider("YOUTUBE_DIRECT") dynamically imports youtube-direct — stub
// them so no real network module load matters.
vi.mock("@/lib/posting/youtube", () => ({ publishToYouTube: vi.fn() }));
vi.mock("@/lib/sync/youtube-sync", () => ({ syncYouTubePosts: vi.fn() }));
vi.mock("@/lib/encrypt", () => ({
  decrypt: vi.fn((t: string) => `decrypted:${t}`),
  encrypt: vi.fn((v: string) => `encrypted:${v}`),
}));

import {
  resolveDirectProviderFor,
  resolveProviderForNewConnection,
  resolveNonAdminProvider,
  getProvider,
} from "../registry";

describe("resolveDirectProviderFor — YouTube", () => {
  it("maps YOUTUBE → YOUTUBE_DIRECT", () => {
    expect(resolveDirectProviderFor("YOUTUBE")).toBe("YOUTUBE_DIRECT");
  });

  it("maps INSTAGRAM and TIKTOK to their own direct providers", () => {
    expect(resolveDirectProviderFor("INSTAGRAM")).toBe("META_DIRECT");
    expect(resolveDirectProviderFor("TIKTOK")).toBe("TIKTOK_DIRECT");
  });
});

describe("resolveProviderForNewConnection — YouTube", () => {
  it("routes a REVIEWER's YouTube connection to YOUTUBE_DIRECT", () => {
    expect(
      resolveProviderForNewConnection({
        adminRole: "REVIEWER",
        email: "reviewer@example.com",
        platform: "YOUTUBE",
      }),
    ).toBe("YOUTUBE_DIRECT");
  });

  it("routes a plain USER's YouTube connection to POST_FOR_ME", () => {
    expect(
      resolveProviderForNewConnection({
        adminRole: null,
        email: "user@example.com",
        platform: "YOUTUBE",
      }),
    ).toBe("POST_FOR_ME");
  });

  it("routes an ADMIN (non-reviewer) YouTube connection to POST_FOR_ME", () => {
    expect(
      resolveProviderForNewConnection({
        adminRole: "ADMIN",
        email: "admin@example.com",
        platform: "YOUTUBE",
      }),
    ).toBe("POST_FOR_ME");
  });

  it("routes an undefined adminRole to POST_FOR_ME", () => {
    expect(
      resolveProviderForNewConnection({
        adminRole: undefined,
        email: undefined,
        platform: "YOUTUBE",
      }),
    ).toBe("POST_FOR_ME");
  });
});

describe("resolveNonAdminProvider", () => {
  const ORIGINAL_ENV = process.env;
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
    delete process.env.NON_ADMIN_PROVIDER;
  });

  it("defaults to POST_FOR_ME", () => {
    expect(resolveNonAdminProvider()).toBe("POST_FOR_ME");
  });

  it("ignores an invalid NON_ADMIN_PROVIDER override and falls back to POST_FOR_ME", () => {
    process.env.NON_ADMIN_PROVIDER = "YOUTUBE_DIRECT"; // not a valid non-admin provider
    expect(resolveNonAdminProvider()).toBe("POST_FOR_ME");
  });

  it("ignores NON_ADMIN_PROVIDER=OUTSTAND — the provider is retired", () => {
    // The env var was the last switch that could still point every new
    // connection at a provider that answers HTTP 402 on every route.
    process.env.NON_ADMIN_PROVIDER = "OUTSTAND";
    expect(resolveNonAdminProvider()).toBe("POST_FOR_ME");
  });
});

describe("getProvider — YouTube providers", () => {
  it("resolves YOUTUBE_DIRECT to the youtubeDirectProvider", async () => {
    const provider = await getProvider("YOUTUBE_DIRECT");
    expect(provider.name).toBe("YOUTUBE_DIRECT");
    expect(provider.supportsPlatform("YOUTUBE")).toBe(true);
  });

  it("YOUTUBE_DIRECT is platform-locked — does NOT support IG/TikTok", async () => {
    const provider = await getProvider("YOUTUBE_DIRECT");
    expect(provider.supportsPlatform("INSTAGRAM")).toBe(false);
    expect(provider.supportsPlatform("TIKTOK")).toBe(false);
  });

  it("resolves POST_FOR_ME and it supports YouTube", async () => {
    const provider = await getProvider("POST_FOR_ME");
    expect(provider.name).toBe("POST_FOR_ME");
    expect(provider.supportsPlatform("YOUTUBE")).toBe(true);
  });
});

describe("youtubeDirectProvider — publish guards", () => {
  it("throws when publishing a non-YouTube account", async () => {
    const { youtubeDirectProvider } = await import("../youtube-direct");
    await expect(
      youtubeDirectProvider.publish(
        { platform: "INSTAGRAM", accessToken: "x" } as never,
        {
          videoUrl: "https://x/v.mp4",
          caption: "c",
          youtube: {
            title: "T",
            privacyStatus: "public",
            categoryId: "22",
            madeForKids: false,
          },
        },
      ),
    ).rejects.toThrow(/can only publish to YOUTUBE/);
  });

  it("throws when options.youtube is missing", async () => {
    const { youtubeDirectProvider } = await import("../youtube-direct");
    await expect(
      youtubeDirectProvider.publish(
        { platform: "YOUTUBE", accessToken: "enc" } as never,
        { videoUrl: "https://x/v.mp4", caption: "c" },
      ),
    ).rejects.toThrow(/requires options\.youtube/);
  });

  it("forwards decrypted token + youtube metadata (incl. categoryId) to publishToYouTube", async () => {
    const { publishToYouTube } = await import("@/lib/posting/youtube");
    vi.mocked(publishToYouTube).mockResolvedValueOnce({
      platformPostId: "yt-direct-1",
    });
    const { youtubeDirectProvider } = await import("../youtube-direct");

    const result = await youtubeDirectProvider.publish(
      { platform: "YOUTUBE", accessToken: "enc-token" } as never,
      {
        videoUrl: "https://x/v.mp4",
        caption: "desc",
        youtube: {
          title: "My Title",
          privacyStatus: "unlisted",
          categoryId: "27",
          madeForKids: true,
        },
      },
    );

    expect(result.platformPostId).toBe("yt-direct-1");
    expect(vi.mocked(publishToYouTube)).toHaveBeenCalledWith(
      "decrypted:enc-token",
      "https://x/v.mp4",
      "My Title",
      "desc",
      {
        privacyStatus: "unlisted",
        categoryId: "27",
        selfDeclaredMadeForKids: true,
      },
    );
  });
});
