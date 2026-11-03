import { describe, it, expect } from "vitest";
import {
  TRACKABLE_HANDLE_PLATFORMS,
  normalizeHandle,
} from "@/lib/connected-account/handle-format";

const ok = (handle: string) => ({ ok: true, handle });

describe("normalizeHandle — platforms", () => {
  it("tracks Instagram, TikTok and YouTube only", () => {
    expect(TRACKABLE_HANDLE_PLATFORMS).toEqual(["INSTAGRAM", "TIKTOK", "YOUTUBE"]);
  });

  it.each(["FACEBOOK", "SNAPCHAT", "instagram", ""])("refuses %j", (platform) => {
    const out = normalizeHandle(platform, "maya");
    expect(out.ok).toBe(false);
    expect(!out.ok && out.error).toMatch(/Instagram, TikTok and YouTube/);
  });
});

describe("normalizeHandle — INSTAGRAM", () => {
  it.each([
    ["maya.posts", "maya.posts"],
    ["  @Maya_Posts  ", "Maya_Posts"],
    ["@@maya", "maya"],
    ["instagram.com/maya.posts", "maya.posts"],
    ["https://www.instagram.com/maya.posts/", "maya.posts"],
    ["http://instagram.com/maya.posts?igsh=abc", "maya.posts"],
    ["m.instagram.com/maya", "maya"],
    ["a", "a"],
    ["a".repeat(30), "a".repeat(30)],
  ])("%j -> %j", (raw, handle) => {
    expect(normalizeHandle("INSTAGRAM", raw)).toEqual(ok(handle));
  });

  it.each([
    "a".repeat(31),
    "maya posts",
    "maya-posts",
    "maya!",
    "pass:word",
    "",
    "@",
  ])("refuses %j", (raw) => {
    expect(normalizeHandle("INSTAGRAM", raw).ok).toBe(false);
  });

  it("refuses a post link and another platform's link", () => {
    for (const raw of [
      "instagram.com/p/Cabc123",
      "https://www.instagram.com/reel/Cabc123/",
      "instagram.com",
      "tiktok.com/@maya",
    ]) {
      const out = normalizeHandle("INSTAGRAM", raw);
      expect(out.ok).toBe(false);
      expect(!out.ok && out.error).toBe(
        "That is not a profile link for Instagram. Paste the profile link or just the username.",
      );
    }
  });

  it("says the length rule in words", () => {
    expect(normalizeHandle("INSTAGRAM", "a".repeat(31))).toEqual({
      ok: false,
      error: "Instagram usernames are 1 to 30 characters.",
    });
  });
});

describe("normalizeHandle — TIKTOK", () => {
  it.each([
    ["maya.posts", "maya.posts"],
    ["@maya_posts", "maya_posts"],
    ["tiktok.com/@maya", "maya"],
    ["https://www.tiktok.com/@maya/video/123", "maya"],
    ["ab", "ab"],
    ["a".repeat(24), "a".repeat(24)],
  ])("%j -> %j", (raw, handle) => {
    expect(normalizeHandle("TIKTOK", raw)).toEqual(ok(handle));
  });

  it.each(["a", "a".repeat(25), "maya-posts", "maya posts", "tiktok.com/maya", "youtube.com/@maya"])(
    "refuses %j",
    (raw) => {
      expect(normalizeHandle("TIKTOK", raw).ok).toBe(false);
    },
  );
});

describe("normalizeHandle — YOUTUBE", () => {
  it.each([
    ["maya-posts", "maya-posts"],
    ["@Maya.Posts_1", "Maya.Posts_1"],
    ["youtube.com/@maya", "maya"],
    ["https://m.youtube.com/@maya/videos", "maya"],
    ["abc", "abc"],
    ["a".repeat(30), "a".repeat(30)],
  ])("%j -> %j", (raw, handle) => {
    expect(normalizeHandle("YOUTUBE", raw)).toEqual(ok(handle));
  });

  it.each([
    "ab",
    "a".repeat(31),
    "maya posts",
    "maya$",
    "youtube.com/channel/UC123",
    "https://youtube.com/c/maya",
  ])("refuses %j", (raw) => {
    expect(normalizeHandle("YOUTUBE", raw).ok).toBe(false);
  });
});
