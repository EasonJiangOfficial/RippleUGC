/**
 * YOUTUBE_DIRECT_ROLLOUT — every value, every decision it owns.
 * See lib/providers/youtube-rollout.ts.
 */
import { describe, it, expect, afterEach, vi } from "vitest";

vi.mock("@/lib/posting/youtube", () => ({ publishToYouTube: vi.fn() }));
vi.mock("@/lib/sync/youtube-sync", () => ({ syncYouTubePosts: vi.fn() }));

import {
  youtubeDirectRolloutMode,
  youtubeConnectGoesDirect,
  youtubeDirectPublishAllowed,
  pfmMayOverwriteRow,
  shouldPromptYouTubeDirectReconnect,
} from "../youtube-rollout";
import { resolveProviderForNewConnection } from "../registry";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("youtubeDirectRolloutMode", () => {
  it.each([
    [undefined, "off"],
    ["", "off"],
    ["off", "off"],
    ["quota", "quota"],
    ["all", "all"],
    [" QUOTA ", "quota"],
    ["All", "all"],
    ["on", "off"],
    ["true", "off"],
    ["1", "off"],
    ["quota,all", "off"],
  ])("%j → %s (any unknown value is off)", (raw, mode) => {
    expect(youtubeDirectRolloutMode(raw as string | undefined)).toBe(mode);
  });

  it("reads YOUTUBE_DIRECT_ROLLOUT by default", () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "quota");
    expect(youtubeDirectRolloutMode()).toBe("quota");
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "nonsense");
    expect(youtubeDirectRolloutMode()).toBe("off");
  });
});

describe("youtubeConnectGoesDirect / youtubeDirectPublishAllowed", () => {
  it.each([
    ["off", null, false],
    ["off", "ADMIN", false],
    ["off", "REVIEWER", true],
    ["quota", null, true],
    ["quota", "ADMIN", true],
    ["quota", "REVIEWER", true],
    ["all", null, true],
    ["all", "REVIEWER", true],
  ] as const)("mode %s, adminRole %s → %s", (mode, role, direct) => {
    expect(youtubeConnectGoesDirect(role, mode)).toBe(direct);
    expect(youtubeDirectPublishAllowed(role, mode)).toBe(direct);
  });
});

describe("resolveProviderForNewConnection follows the switch for YouTube only", () => {
  const route = (platform: "YOUTUBE" | "INSTAGRAM" | "TIKTOK", adminRole: string | null = null) =>
    resolveProviderForNewConnection({ adminRole, email: null, platform });

  it("off: byte-for-byte today's routing", () => {
    expect(route("YOUTUBE")).toBe("POST_FOR_ME");
    expect(route("YOUTUBE", "ADMIN")).toBe("POST_FOR_ME");
    expect(route("YOUTUBE", "REVIEWER")).toBe("YOUTUBE_DIRECT");
    expect(route("INSTAGRAM", "REVIEWER")).toBe("META_DIRECT");
  });

  it.each(["quota", "all"])("%s: every YouTube connect goes direct, nothing else moves", (mode) => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", mode);
    expect(route("YOUTUBE")).toBe("YOUTUBE_DIRECT");
    expect(route("YOUTUBE", "ADMIN")).toBe("YOUTUBE_DIRECT");
    expect(route("YOUTUBE", "REVIEWER")).toBe("YOUTUBE_DIRECT");
    expect(route("INSTAGRAM")).toBe("POST_FOR_ME");
    expect(route("TIKTOK")).toBe("POST_FOR_ME");
  });
});

describe("pfmMayOverwriteRow", () => {
  const direct = { platform: "YOUTUBE", provider: "YOUTUBE_DIRECT" };
  it("off: Post for Me always wins again (that is the rollback)", () => {
    expect(pfmMayOverwriteRow(direct, "off")).toBe(true);
  });
  it.each(["quota", "all"] as const)("%s: a YOUTUBE_DIRECT row is left alone", (mode) => {
    expect(pfmMayOverwriteRow(direct, mode)).toBe(false);
    expect(pfmMayOverwriteRow({ platform: "YOUTUBE", provider: "POST_FOR_ME" }, mode)).toBe(true);
    expect(pfmMayOverwriteRow({ platform: "INSTAGRAM", provider: "META_DIRECT" }, mode)).toBe(true);
    expect(pfmMayOverwriteRow(null, mode)).toBe(true);
    expect(pfmMayOverwriteRow(undefined, mode)).toBe(true);
  });
});

describe("shouldPromptYouTubeDirectReconnect", () => {
  const pfmYt = { platform: "YOUTUBE", provider: "POST_FOR_ME" };
  it.each([
    ["off", true, false],
    ["off", false, false],
    ["quota", true, true],
    ["quota", false, false],
    ["all", true, true],
    ["all", false, true],
  ] as const)("mode %s, shared-quota failure %s → %s", (mode, hit, shown) => {
    expect(shouldPromptYouTubeDirectReconnect(pfmYt, hit, mode)).toBe(shown);
  });

  it.each(["quota", "all"] as const)("%s: never for a converted, partner or non-YouTube row", (mode) => {
    for (const a of [
      { platform: "YOUTUBE", provider: "YOUTUBE_DIRECT" },
      { platform: "YOUTUBE", provider: "PARTNER" },
      { platform: "TIKTOK", provider: "POST_FOR_ME" },
      { platform: "INSTAGRAM", provider: "POST_FOR_ME" },
    ]) {
      expect(shouldPromptYouTubeDirectReconnect(a, true, mode)).toBe(false);
    }
  });
});
