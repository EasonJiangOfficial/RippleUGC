/**
 * parseVideoUrl, moved into a pure module so the reference picker can run the
 * SAME rule the from-url attach route runs (owner, 2026-10-28: paste a link
 * everywhere a reference can be attached). Two things are pinned here:
 *
 *   1. the parse itself, every form the doc comment names plus the refusals;
 *   2. the module stays browser-safe: no Node built-in import, and the old
 *      server path re-exports the very same function, so there is one parser.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseVideoUrl } from "@/lib/scrape/parse-video-url";

// Importing the server module (for the re-export identity check) pulls in the
// scrape graph. Nothing here may reach a database or Redis.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => {
    throw new Error("Redis must not be reached from a parser test");
  },
}));

describe("parseVideoUrl", () => {
  it.each([
    [
      "https://www.tiktok.com/@user/video/1234567890",
      "TIKTOK",
      "1234567890",
      "https://www.tiktok.com/@user/video/1234567890",
    ],
    [
      "https://www.tiktok.com/@user/video/1234567890?is_from_webapp=1",
      "TIKTOK",
      "1234567890",
      "https://www.tiktok.com/@user/video/1234567890",
    ],
    [
      "https://vm.tiktok.com/ZMabc123/",
      "TIKTOK",
      null,
      "https://vm.tiktok.com/ZMabc123/",
    ],
    [
      "https://vt.tiktok.com/ZSxyz789",
      "TIKTOK",
      null,
      "https://vt.tiktok.com/ZSxyz789",
    ],
    [
      "https://www.instagram.com/reel/ABC123/",
      "INSTAGRAM",
      "ABC123",
      "https://www.instagram.com/reel/ABC123/",
    ],
    [
      "https://instagram.com/reels/ABC123?igsh=xyz",
      "INSTAGRAM",
      "ABC123",
      "https://www.instagram.com/reel/ABC123/",
    ],
    [
      "https://www.instagram.com/p/ABC_12-3/",
      "INSTAGRAM",
      "ABC_12-3",
      "https://www.instagram.com/p/ABC_12-3/",
    ],
    [
      "https://www.instagram.com/tv/XYZ/",
      "INSTAGRAM",
      "XYZ",
      "https://www.instagram.com/tv/XYZ/",
    ],
    [
      "https://youtube.com/shorts/ABC123",
      "YOUTUBE",
      "ABC123",
      "https://www.youtube.com/shorts/ABC123",
    ],
    [
      "https://www.youtube.com/watch?v=ABC123&t=10s",
      "YOUTUBE",
      "ABC123",
      "https://www.youtube.com/watch?v=ABC123",
    ],
    [
      "https://m.youtube.com/watch?v=ABC123",
      "YOUTUBE",
      "ABC123",
      "https://www.youtube.com/watch?v=ABC123",
    ],
    [
      "https://youtu.be/ABC123",
      "YOUTUBE",
      "ABC123",
      "https://www.youtube.com/watch?v=ABC123",
    ],
    [
      "  https://youtu.be/ABC123  ",
      "YOUTUBE",
      "ABC123",
      "https://www.youtube.com/watch?v=ABC123",
    ],
  ])("%s → %s %s", (input, platform, id, normalizedUrl) => {
    expect(parseVideoUrl(input)).toEqual({
      platform,
      platformVideoId: id,
      normalizedUrl,
    });
  });

  it.each([
    [""],
    ["   "],
    ["not-a-link"],
    ["tiktok.com/@user/video/1"], // no scheme: not a URL
    ["ftp://www.tiktok.com/@user/video/1"],
    ["https://example.com/not-a-video"],
    ["https://www.tiktok.com/discover"], // main domain, not a short-link host
    ["https://www.tiktok.com/@user"],
    ["https://www.instagram.com/someuser/"],
    ["https://www.youtube.com/@channel"],
    ["https://youtu.be/"],
    ["https://notyoutube.com/watch?v=ABC"],
  ])("refuses %j", (input) => {
    expect(parseVideoUrl(input)).toBeNull();
  });
});

describe("parse-video-url stays one browser-safe parser", () => {
  const src = readFileSync(
    join(process.cwd(), "lib/scrape/parse-video-url.ts"),
    "utf8",
  );

  it("imports nothing at all (no child_process, no node:*, no Prisma)", () => {
    expect(src).not.toMatch(/child_process/);
    expect(src).not.toMatch(/^\s*import\s/m);
    expect(src).not.toMatch(/\brequire\(/);
  });

  it("the server path re-exports the same function, not a copy", async () => {
    const pure = await import("@/lib/scrape/parse-video-url");
    const server = await import("@/lib/scrape/fetch-single-video");
    expect(server.parseVideoUrl).toBe(pure.parseVideoUrl);
  });
});
