/**
 * Write-time + use-time guard: a ConnectedAccount whose provider cannot
 * serve its platform must be refused loudly, not discovered by a throw
 * inside syncPosts.
 *
 * The production symptom was FACEBOOK and TIKTOK rows on META_DIRECT
 * (schema default) with zero PlatformPost rows.
 */
import { describe, it, expect, vi } from "vitest";
import type { Platform } from "@prisma/client";

vi.mock("@/lib/encrypt", () => ({
  decrypt: vi.fn(),
  encrypt: vi.fn(),
}));
vi.mock("@/lib/oauth-state", () => ({
  storeOAuthNonce: vi.fn(),
  storePkceVerifier: vi.fn(),
}));
vi.mock("@/lib/posting/instagram", () => ({ publishToInstagram: vi.fn() }));
vi.mock("@/lib/posting/tiktok", () => ({ publishToTikTok: vi.fn() }));
vi.mock("@/lib/posting/youtube", () => ({ publishToYouTube: vi.fn() }));
vi.mock("@/lib/sync/instagram-sync", () => ({ syncInstagramPosts: vi.fn() }));
vi.mock("@/lib/sync/tiktok-sync", () => ({ syncTikTokPosts: vi.fn() }));
vi.mock("@/lib/sync/youtube-sync", () => ({ syncYouTubePosts: vi.fn() }));
import {
  assignedProvider,
  assertProviderSupportsPlatform,
  providerSupportsPlatform,
} from "../platform-support";
import { resolveProviderForNewConnection } from "../registry";

const PLATFORMS: readonly Platform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];

describe("assignedProvider — write-time refusal", () => {
  it("refuses assigning META_DIRECT to FACEBOOK", () => {
    expect(() => assignedProvider("META_DIRECT", "FACEBOOK")).toThrow(
      /PROVIDER_PLATFORM_MISMATCH.*META_DIRECT.*FACEBOOK/,
    );
  });

  it("refuses assigning META_DIRECT to TIKTOK", () => {
    expect(() => assignedProvider("META_DIRECT", "TIKTOK")).toThrow(
      /PROVIDER_PLATFORM_MISMATCH.*META_DIRECT.*TIKTOK/,
    );
  });

  it("refuses assigning META_DIRECT to YOUTUBE", () => {
    expect(() => assignedProvider("META_DIRECT", "YOUTUBE")).toThrow(
      /PROVIDER_PLATFORM_MISMATCH/,
    );
  });

  it("allows META_DIRECT for INSTAGRAM", () => {
    expect(assignedProvider("META_DIRECT", "INSTAGRAM")).toBe("META_DIRECT");
  });

  it("allows TIKTOK_DIRECT for TIKTOK", () => {
    expect(assignedProvider("TIKTOK_DIRECT", "TIKTOK")).toBe("TIKTOK_DIRECT");
  });

  it("allows POST_FOR_ME for FACEBOOK and TIKTOK", () => {
    expect(assignedProvider("POST_FOR_ME", "FACEBOOK")).toBe("POST_FOR_ME");
    expect(assignedProvider("POST_FOR_ME", "TIKTOK")).toBe("POST_FOR_ME");
  });

  it("refuses an unrecognized provider string", () => {
    expect(() => assignedProvider("NOT_A_PROVIDER", "INSTAGRAM")).toThrow(
      /PROVIDER_PLATFORM_MISMATCH.*unrecognized provider/,
    );
  });
});

describe("assertProviderSupportsPlatform", () => {
  it("throws a greppable mismatch naming the account id", () => {
    expect(() =>
      assertProviderSupportsPlatform("META_DIRECT", "FACEBOOK", {
        accountId: "acc-fb-1",
      }),
    ).toThrow(/Account acc-fb-1: PROVIDER_PLATFORM_MISMATCH/);
  });

  it("is a no-op for a legal pair", () => {
    expect(() =>
      assertProviderSupportsPlatform("META_DIRECT", "INSTAGRAM"),
    ).not.toThrow();
  });
});

describe("providerSupportsPlatform", () => {
  it("META_DIRECT is INSTAGRAM only", () => {
    expect(providerSupportsPlatform("META_DIRECT", "INSTAGRAM")).toBe(true);
    expect(providerSupportsPlatform("META_DIRECT", "FACEBOOK")).toBe(false);
    expect(providerSupportsPlatform("META_DIRECT", "TIKTOK")).toBe(false);
    expect(providerSupportsPlatform("META_DIRECT", "YOUTUBE")).toBe(false);
  });

  it("retired OUTSTAND supports nothing", () => {
    for (const platform of PLATFORMS) {
      expect(providerSupportsPlatform("OUTSTAND", platform)).toBe(false);
    }
  });
});

describe("resolveProviderForNewConnection — cannot pick a mismatched pair", () => {
  it("a reviewer FACEBOOK connect cannot land on META_DIRECT", () => {
    expect(() =>
      resolveProviderForNewConnection({
        adminRole: "REVIEWER",
        email: "reviewer@example.com",
        platform: "FACEBOOK",
      }),
    ).toThrow(/No direct provider for platform FACEBOOK|PROVIDER_PLATFORM_MISMATCH/);
  });

  it("a reviewer TIKTOK connect lands on TIKTOK_DIRECT, not META_DIRECT", () => {
    expect(
      resolveProviderForNewConnection({
        adminRole: "REVIEWER",
        email: "reviewer@example.com",
        platform: "TIKTOK",
      }),
    ).toBe("TIKTOK_DIRECT");
  });

  it("a non-reviewer FACEBOOK connect lands on POST_FOR_ME", () => {
    expect(
      resolveProviderForNewConnection({
        adminRole: null,
        email: "user@example.com",
        platform: "FACEBOOK",
      }),
    ).toBe("POST_FOR_ME");
  });
});

describe("capability table matches live supportsPlatform", () => {
  it("META_DIRECT", async () => {
    const { metaDirectProvider } = await import("../meta-direct");
    for (const platform of PLATFORMS) {
      expect(providerSupportsPlatform("META_DIRECT", platform)).toBe(
        metaDirectProvider.supportsPlatform(platform),
      );
    }
  });

  it("TIKTOK_DIRECT", async () => {
    const { tiktokDirectProvider } = await import("../tiktok-direct");
    for (const platform of PLATFORMS) {
      expect(providerSupportsPlatform("TIKTOK_DIRECT", platform)).toBe(
        tiktokDirectProvider.supportsPlatform(platform),
      );
    }
  });

  it("YOUTUBE_DIRECT", async () => {
    const { youtubeDirectProvider } = await import("../youtube-direct");
    for (const platform of PLATFORMS) {
      expect(providerSupportsPlatform("YOUTUBE_DIRECT", platform)).toBe(
        youtubeDirectProvider.supportsPlatform(platform),
      );
    }
  });
});
