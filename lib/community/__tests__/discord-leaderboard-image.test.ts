import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";

const download = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({ downloadFile: download }));

import { loadLeaderboardCommunityLogo, renderDiscordLeaderboardImage } from "../discord-leaderboard-image";

describe("Discord leaderboard image", () => {
  it("reads only the org-owned upload and never fetches an arbitrary URL", async () => {
    const key = "brand-logos/community/logo.jpg";
    download.mockResolvedValue(new Blob([new Uint8Array([2, 3, 4])]));
    await expect(loadLeaderboardCommunityLogo("community", "https://example.invalid/logo.jpg")).resolves.toBeNull();
    await expect(loadLeaderboardCommunityLogo("community", "brand-logos/other/logo.jpg")).resolves.toBeNull();
    expect(download).not.toHaveBeenCalled();
    await expect(loadLeaderboardCommunityLogo("community", key)).resolves.toEqual(Buffer.from([2, 3, 4]));
    expect(download).toHaveBeenCalledWith(key);
  });

  it("renders PNGs with distinct labels for unsupported scripts, even with invalid XML characters", async () => {
    const date = new Date("2026-11-09T16:00:00Z");
    const sample = { name: "王小明\uffff", views: 1000, posts: 2, instagramUrl: null };
    const a = await renderDiscordLeaderboardImage("Coaching", [{ ...sample, imageHandle: "creator_one" }], date, null);
    const b = await renderDiscordLeaderboardImage("Coaching", [{ ...sample, imageHandle: "creator_two" }], date, null);
    expect(a.equals(b)).toBe(false);
    expect(await sharp(a).metadata()).toMatchObject({ format: "png", width: 1200, height: 450 });
  });
});
