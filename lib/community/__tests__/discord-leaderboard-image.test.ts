import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";

const { download, sign } = vi.hoisted(() => ({ download: vi.fn(), sign: vi.fn() }));
vi.mock("@/lib/storage", () => ({ downloadFile: download, createSignedDownloadUrl: sign }));
afterEach(() => vi.unstubAllGlobals());

import {
  avatarLabel,
  initialsOf,
  leaderboardLayout,
  loadLeaderboardCommunityLogo,
  renderDiscordLeaderboardImage,
} from "../discord-leaderboard-image";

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
    const layout = leaderboardLayout(1);
    expect(await sharp(a).metadata()).toMatchObject({ format: "png", width: layout.width * 2, height: layout.height * 2 });
    expect(layout.width * 2).toBe(1600);
  });

  it("paints the creator's own photo inside the round icon without following redirects", async () => {
    const photo = await sharp({
      create: { width: 80, height: 120, channels: 3, background: "#f04420" },
    }).png().toBuffer();
    sign.mockResolvedValue("https://storage.example.invalid/signed");
    const fetchMock = vi.fn(async () => new Response(Uint8Array.from(photo), { headers: { "Content-Type": "image/png" } }));
    vi.stubGlobal("fetch", fetchMock);
    const row = { name: "Avery Chen", views: 10, posts: 1, instagramUrl: null };
    const date = new Date("2026-11-09T16:00:00Z");
    const png = await renderDiscordLeaderboardImage("Coaching", [
      { ...row, avatar: { creatorId: "avery", source: "avatars/avery/profile.jpg" } },
    ], date, null);
    const [first] = leaderboardLayout(1).podium;
    const center = await sharp(png).extract({ left: first.cx * 2, top: first.cy * 2, width: 1, height: 1 }).raw().toBuffer();
    expect([...center.subarray(0, 3)]).toEqual([240, 68, 32]);
    expect(sign).toHaveBeenCalledWith("avatars/avery/profile.jpg", 60);
    expect(fetchMock).toHaveBeenCalledWith("https://storage.example.invalid/signed", expect.objectContaining({
      redirect: "error", signal: expect.any(AbortSignal),
    }));
  });

  it("uses initials for unrelated keys, untrusted URLs, and failed avatars", async () => {
    sign.mockClear();
    const fetchMock = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    const row = { name: "Avery Chen", views: 10, posts: 1, instagramUrl: null };
    const date = new Date("2026-11-09T16:00:00Z");
    const render = (source?: string) => renderDiscordLeaderboardImage("Coaching", [
      { ...row, avatar: source ? { creatorId: "avery", source } : undefined },
    ], date, null);
    const fallback = await render();
    expect((await render("avatars/another-creator/profile.jpg")).equals(fallback)).toBe(true);
    expect((await render("https://lh3.googleusercontent.com.other.test/a/photo")).equals(fallback)).toBe(true);
    expect(sign).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await render("https://lh3.googleusercontent.com/a/photo")).equals(fallback)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops reading a photo that streams beyond the byte cap without a Content-Length", async () => {
    const cancel = vi.fn();
    const chunk = new Uint8Array(1024 * 1024);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({
      pull(controller) { controller.enqueue(chunk); },
      cancel,
    }))));
    const row = { name: "Avery Chen", views: 10, posts: 1, instagramUrl: null };
    const date = new Date("2026-11-09T16:00:00Z");
    const fallback = await renderDiscordLeaderboardImage("Coaching", [row], date, null);
    const streamed = await renderDiscordLeaderboardImage("Coaching", [
      { ...row, avatar: { creatorId: "avery", source: "https://lh3.googleusercontent.com/a/photo" } },
    ], date, null);
    expect(cancel).toHaveBeenCalledOnce();
    expect(streamed.equals(fallback)).toBe(true);
  });

  it("lays out 0-10 creators inside the card: podium first, then two columns, total tile only in an odd gap", () => {
    for (let n = 0; n <= 10; n++) {
      const layout = leaderboardLayout(n);
      expect(layout.podium.map((slot) => slot.rank).sort()).toEqual([1, 2, 3].filter((rank) => rank <= n));
      expect(layout.list.map((slot) => slot.rank)).toEqual(Array.from({ length: Math.max(0, n - 3) }, (_, i) => i + 4));
      for (const slot of [...layout.podium, ...layout.list]) {
        expect(slot.x).toBeGreaterThanOrEqual(32);
        expect(slot.x + slot.width).toBeLessThanOrEqual(layout.width - 32 + 0.001);
      }
      const podiumBottom = 392;
      for (const row of layout.list) expect(row.y).toBeGreaterThan(podiumBottom);
      expect(Boolean(layout.summary)).toBe(n > 3 && (n - 3) % 2 === 1);
      expect(layout.footerY).toBeLessThan(layout.height);
    }
    // #1 always sits in the middle and higher than #2 and #3.
    const [second, first, third] = leaderboardLayout(10).podium;
    expect([second.rank, first.rank, third.rank]).toEqual([2, 1, 3]);
    expect(first.top).toBeLessThan(second.top);
    expect(first.r).toBeGreaterThan(third.r);
  });

  it("takes avatar initials from the full name, never the shortened label", () => {
    const long = { name: "Maximilian Alexander Featherstonehaugh-Worthington", views: 1, posts: 1, instagramUrl: null };
    expect(avatarLabel(long, 2)).toBe(long.name);
    expect(initialsOf(avatarLabel(long, 2))).toBe("MW");
    expect(initialsOf(avatarLabel({ name: "王小明", imageHandle: "xiaoming.creates", views: 1, posts: 1, instagramUrl: null }, 1))).toBe("XC");
    expect(initialsOf("Zoë Ångström")).toBe("ZÅ");
  });
});
