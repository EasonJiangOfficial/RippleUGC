/**
 * Tests for lib/platform-display — public post URLs and per-platform styling.
 *
 * Regression guard for the "video cards don't show YouTube" bug class: a
 * YouTube post must get its own URL and its own (red) styling — it must
 * NOT fall through to TikTok's null URL / neutral styling.
 */
import { describe, it, expect } from "vitest";
import { getPlatformPostUrl, platformStyles } from "@/lib/platform-display";

describe("getPlatformPostUrl", () => {
  it("builds an Instagram reel URL", () => {
    expect(getPlatformPostUrl("INSTAGRAM", "abc123", "eason.lifts")).toBe(
      "https://www.instagram.com/reel/abc123/",
    );
  });

  it("builds a TikTok video URL", () => {
    expect(getPlatformPostUrl("TIKTOK", "999", "eason.lifts")).toBe(
      "https://www.tiktok.com/@eason.lifts/video/999",
    );
  });

  it("builds a YouTube short URL — not null", () => {
    expect(getPlatformPostUrl("YOUTUBE", "dQw4w9WgXcQ", "eason.lifts")).toBe(
      "https://youtu.be/dQw4w9WgXcQ",
    );
  });

  it("builds a Facebook Reel URL — not null", () => {
    expect(getPlatformPostUrl("FACEBOOK", "1234567890", "eason.lifts")).toBe(
      "https://www.facebook.com/reel/1234567890",
    );
  });

  it("is case-insensitive on the platform name", () => {
    expect(getPlatformPostUrl("youtube", "id1", "u")).toBe("https://youtu.be/id1");
    expect(getPlatformPostUrl("instagram", "id1", "u")).toBe(
      "https://www.instagram.com/reel/id1/",
    );
    expect(getPlatformPostUrl("facebook", "id1", "u")).toBe(
      "https://www.facebook.com/reel/id1",
    );
  });

  it("returns null for an unknown platform", () => {
    expect(getPlatformPostUrl("MYSPACE", "id1", "u")).toBeNull();
  });
});

describe("platformStyles", () => {
  it("uses blue styling for Instagram", () => {
    const s = platformStyles("INSTAGRAM");
    expect(s.iconClass).toContain("blue");
    expect(s.badgeClass).toContain("blue");
  });

  it("uses red styling for YouTube — not the neutral TikTok fallback", () => {
    const s = platformStyles("YOUTUBE");
    expect(s.iconClass).toContain("red");
    expect(s.badgeClass).toContain("red");
    // A YouTube post must not get TikTok's neutral muted styling.
    expect(s.iconClass).not.toBe(platformStyles("TIKTOK").iconClass);
  });

  it("uses Facebook-blue styling for FACEBOOK — not the neutral TikTok fallback", () => {
    const s = platformStyles("FACEBOOK");
    expect(s.iconClass).toContain("blue");
    expect(s.badgeClass).toContain("blue");
    // Must not fall through to TikTok's neutral muted styling…
    expect(s.iconClass).not.toBe(platformStyles("TIKTOK").iconClass);
    // …and must stay visually distinct from Instagram's blue badge.
    expect(s.iconClass).not.toBe(platformStyles("INSTAGRAM").iconClass);
  });

  it("uses neutral styling for TikTok", () => {
    const s = platformStyles("TIKTOK");
    expect(s.iconClass).toContain("themed-muted");
  });

  it("is case-insensitive on the platform name", () => {
    expect(platformStyles("youtube")).toEqual(platformStyles("YOUTUBE"));
  });
});
