/**
 * Tests for lib/inspiration/media-proxy.ts — the inline-playback resolver
 * behind app/api/inspiration/video/[id]/play/route.ts.
 *
 * All I/O is injected (probeAlive, recoveryDeps, persistMediaUrl) so the
 * suite runs with zero network/DB traffic. The decision matrix mirrors the
 * module doc: TikTok without a mirror key is `preparing` (bytes are only
 * ever obtained via a lazily-enqueued yt-dlp mirror — see
 * media-proxy-mirror.test.ts for the WITH-mirror-key case) with no
 * probe/recovery attempted at all; YouTube (and any other non-Instagram,
 * non-TikTok platform) is `unsupported`; Instagram tries the stored url first
 * (free) and only re-scrapes on a miss; a persist failure must never break
 * playability of an otherwise-successfully-refreshed url.
 */
import { describe, it, expect, vi } from "vitest";
import {
  resolvePlayableVideoUrl,
  type PlaybackRow,
  type ResolvePlaybackDeps,
} from "@/lib/inspiration/media-proxy";
import { RECOVERY_REASON } from "@/lib/inspiration/transcript-recovery";

function row(overrides: Partial<PlaybackRow> = {}): PlaybackRow {
  return {
    id: "row-1",
    platform: "INSTAGRAM",
    postUrl: "https://www.instagram.com/reel/ABC123/",
    mediaUrl: "https://scontent.cdninstagram.com/v/fresh.mp4",
    platformVideoId: "ig-vid-1",
    ...overrides,
  };
}

describe("resolvePlayableVideoUrl — platform gate", () => {
  it("is preparing for TikTok with no mirror key yet, with no probe or recovery attempted", async () => {
    // TikTok has no stored-URL fast path and no re-scrape at all — the ONLY
    // way this row ever becomes playable is the play route enqueuing a
    // yt-dlp mirror job (see the WITH-mirror-key case in
    // media-proxy-mirror.test.ts). Confirms this is a distinct pending state,
    // not a silent fall-through into Instagram's probe/recovery machinery.
    const probeAlive = vi.fn();
    const scrapeInstagramPost = vi.fn();
    const res = await resolvePlayableVideoUrl(
      row({ platform: "TIKTOK", mediaUrl: row().postUrl }),
      { probeAlive, recoveryDeps: { scrapeInstagramPost } },
    );
    expect(res).toEqual({
      status: "preparing",
      reason: "tiktok-mirror-pending",
    });
    expect(probeAlive).not.toHaveBeenCalled();
    expect(scrapeInstagramPost).not.toHaveBeenCalled();
  });

  it("is unsupported for YouTube (a platform with no mirror/scrape path at all), unlike TikTok", async () => {
    const res = await resolvePlayableVideoUrl(row({ platform: "YOUTUBE" }));
    expect(res).toEqual({
      status: "unsupported",
      reason: "no-playable-media-for-YOUTUBE",
    });
  });

  it("is unsupported (not a crash) when platform is null", async () => {
    const res = await resolvePlayableVideoUrl(row({ platform: null }));
    expect(res).toEqual({
      status: "unsupported",
      reason: "no-playable-media-for-unknown",
    });
  });
});

describe("resolvePlayableVideoUrl — Instagram, stored-url fast path", () => {
  it("serves the stored mediaUrl with no re-scrape when it's alive", async () => {
    const probeAlive = vi.fn().mockResolvedValue(true);
    const scrapeInstagramPost = vi.fn();
    const persistMediaUrl = vi.fn();
    const res = await resolvePlayableVideoUrl(row(), {
      probeAlive,
      recoveryDeps: { scrapeInstagramPost },
      persistMediaUrl,
    });
    expect(res).toEqual({
      status: "playable",
      url: "https://scontent.cdninstagram.com/v/fresh.mp4",
      origin: "stored",
    });
    expect(probeAlive).toHaveBeenCalledWith(
      "https://scontent.cdninstagram.com/v/fresh.mp4",
    );
    expect(scrapeInstagramPost).not.toHaveBeenCalled();
    expect(persistMediaUrl).not.toHaveBeenCalled();
  });

  it("rejects a stored url on a non-allowlisted host even before probing (the TikTok postUrl-as-mediaUrl anomaly)", async () => {
    const probeAlive = vi.fn().mockResolvedValue(true);
    const scrapeInstagramPost = vi
      .fn()
      .mockResolvedValue({ mediaUrl: "https://fresh.cdninstagram.com/v.mp4" });
    const res = await resolvePlayableVideoUrl(
      row({ mediaUrl: "https://www.tiktok.com/@creator/video/123" }),
      { probeAlive, recoveryDeps: { scrapeInstagramPost } },
    );
    // Off-allowlist host -> never probed; falls straight to recovery.
    expect(probeAlive).not.toHaveBeenCalled();
    expect(res).toEqual({
      status: "playable",
      url: "https://fresh.cdninstagram.com/v.mp4",
      origin: "refreshed",
    });
  });
});

describe("resolvePlayableVideoUrl — Instagram, re-scrape fallback", () => {
  it("falls back to recoverFreshMediaUrl and persists when the stored url is dead", async () => {
    const probeAlive = vi.fn().mockResolvedValue(false);
    const scrapeInstagramPost = vi
      .fn()
      .mockResolvedValue({ mediaUrl: "https://fresh2.cdninstagram.com/v.mp4" });
    const persistMediaUrl = vi.fn().mockResolvedValue(undefined);

    const res = await resolvePlayableVideoUrl(row(), {
      probeAlive,
      recoveryDeps: { scrapeInstagramPost },
      persistMediaUrl,
    });

    expect(res).toEqual({
      status: "playable",
      url: "https://fresh2.cdninstagram.com/v.mp4",
      origin: "refreshed",
    });
    expect(scrapeInstagramPost).toHaveBeenCalledWith(
      "https://www.instagram.com/reel/ABC123/",
    );
    expect(persistMediaUrl).toHaveBeenCalledWith(
      "row-1",
      "https://fresh2.cdninstagram.com/v.mp4",
    );
  });

  it("skips the probe entirely and goes straight to recovery when no mediaUrl is stored", async () => {
    const probeAlive = vi.fn();
    const scrapeInstagramPost = vi
      .fn()
      .mockResolvedValue({ mediaUrl: "https://fresh3.cdninstagram.com/v.mp4" });
    const res = await resolvePlayableVideoUrl(row({ mediaUrl: null }), {
      probeAlive,
      recoveryDeps: { scrapeInstagramPost },
    });
    expect(probeAlive).not.toHaveBeenCalled();
    expect(res.status).toBe("playable");
  });

  it("a persist failure never breaks a successful refresh (best-effort cache write)", async () => {
    const scrapeInstagramPost = vi
      .fn()
      .mockResolvedValue({ mediaUrl: "https://fresh4.cdninstagram.com/v.mp4" });
    const persistMediaUrl = vi.fn().mockRejectedValue(new Error("db down"));
    const res = await resolvePlayableVideoUrl(row({ mediaUrl: null }), {
      recoveryDeps: { scrapeInstagramPost },
      persistMediaUrl,
    });
    expect(res).toEqual({
      status: "playable",
      url: "https://fresh4.cdninstagram.com/v.mp4",
      origin: "refreshed",
    });
  });

  it("is unavailable when the re-scrape finds the post dead (no media)", async () => {
    const scrapeInstagramPost = vi.fn().mockResolvedValue({ mediaUrl: null });
    const res = await resolvePlayableVideoUrl(row({ mediaUrl: null }), {
      recoveryDeps: { scrapeInstagramPost, hasRapidApiKey: () => true },
    });
    expect(res).toEqual({
      status: "unavailable",
      reason: RECOVERY_REASON.NO_MEDIA,
    });
  });

  it("is unavailable (not a crash) when the re-scrape is transiently blocked (e.g. RapidAPI budget exhausted)", async () => {
    const scrapeInstagramPost = vi.fn().mockResolvedValue(null);
    const res = await resolvePlayableVideoUrl(row({ mediaUrl: null }), {
      recoveryDeps: { scrapeInstagramPost, hasRapidApiKey: () => false },
    });
    expect(res.status).toBe("unavailable");
  });

  it("forwards an unsupported classification from recoverFreshMediaUrl verbatim (e.g. no postUrl)", async () => {
    const res = await resolvePlayableVideoUrl(
      row({ mediaUrl: null, postUrl: null }),
      { recoveryDeps: { scrapeInstagramPost: vi.fn() } },
    );
    expect(res.status).toBe("unsupported");
  });

  it("is unavailable (never playable) when the re-scrape hands back a mediaUrl on a non-allowlisted host — the recovery path is just as untrusted an origin as the stored url and gets the identical allowlist check", async () => {
    const scrapeInstagramPost = vi
      .fn()
      .mockResolvedValue({ mediaUrl: "https://evil.example.com/payload.mp4" });
    const persistMediaUrl = vi.fn();
    const res = await resolvePlayableVideoUrl(row({ mediaUrl: null }), {
      recoveryDeps: { scrapeInstagramPost },
      persistMediaUrl,
    });
    expect(res).toEqual({
      status: "unavailable",
      reason: "refreshed-url-off-allowlist",
    });
    // Never redirect a <video> at an unvetted host, and never cache it either.
    expect(persistMediaUrl).not.toHaveBeenCalled();
  });
});
