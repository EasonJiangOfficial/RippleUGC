/**
 * Unit tests for the pure helpers in lib/planner/reference-video.ts.
 *
 * These cover the logic shipped to the planner UI:
 *   * mergeInspirationPages — infinite-scroll page reducer + de-dup
 *   * filterInspirationByQuery — client-side search
 *   * nextFocusIndex — keyboard navigation math
 *   * decodeSnapshot — defensive JSON snapshot decoding
 *   * snapshotFromCard — optimistic-UI snapshot identical to server
 *   * deriveEmbed (+ extractYouTubeId, extractTikTokId) — viewer embed
 *   * truncateTitle / viewOnLabel — display helpers
 *
 * All synchronous, all in node env — no React, no DOM, no DB.
 */
import { describe, it, expect } from "vitest";
import {
  mergeInspirationPages,
  filterInspirationByQuery,
  nextFocusIndex,
  decodeSnapshot,
  snapshotFromCard,
  deriveEmbed,
  extractYouTubeId,
  extractTikTokId,
  truncateTitle,
  viewOnLabel,
  keyForCard,
  type ReferenceVideoCard,
} from "@/lib/planner/reference-video";

// ─── Fixtures ──────────────────────────────────────────────────────────────

function trend(
  id: string,
  overrides: Partial<ReferenceVideoCard> = {},
): ReferenceVideoCard {
  return {
    id,
    type: "TREND_VIDEO",
    title: `trend ${id}`,
    thumbnailUrl: `https://cdn.example.com/${id}.jpg`,
    videoUrl: `https://example.com/${id}.mp4`,
    postUrl: null,
    platform: "tiktok",
    createdAt: "2026-05-01T00:00:00.000Z",
    viewCount: 0,
    likeCount: 0,
    ...overrides,
  };
}

function pcv(
  id: string,
  overrides: Partial<ReferenceVideoCard> = {},
): ReferenceVideoCard {
  return {
    id,
    type: "PUBLIC_CREATOR_VIDEO",
    title: `creator ${id}`,
    thumbnailUrl: null,
    videoUrl: null,
    postUrl: null,
    platform: "instagram",
    createdAt: "2026-05-01T00:00:00.000Z",
    viewCount: 0,
    likeCount: 0,
    ...overrides,
  };
}

// ─── mergeInspirationPages ──────────────────────────────────────────────────

describe("mergeInspirationPages", () => {
  it("returns the existing list unchanged when the next page is empty", () => {
    const existing = [trend("a"), trend("b")];
    expect(mergeInspirationPages(existing, [])).toBe(existing);
  });

  it("appends a non-overlapping next page", () => {
    const existing = [trend("a"), trend("b")];
    const next = [trend("c"), pcv("d")];
    const merged = mergeInspirationPages(existing, next);
    expect(merged.map((c) => c.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("de-duplicates by composite (type, id) key — same id, different type is kept", () => {
    const existing = [trend("dup")];
    const next = [pcv("dup")];
    const merged = mergeInspirationPages(existing, next);
    // Both rows survive because (type, id) is different even though id matches.
    expect(merged).toHaveLength(2);
    expect(merged.map((c) => c.type)).toEqual([
      "TREND_VIDEO",
      "PUBLIC_CREATOR_VIDEO",
    ]);
  });

  it("drops exact (type, id) duplicates from a re-fetched page", () => {
    const existing = [trend("a"), trend("b"), pcv("c")];
    const next = [trend("b"), trend("d"), pcv("c"), pcv("e")];
    const merged = mergeInspirationPages(existing, next);
    // b and c are duplicates and dropped; d and e are new.
    expect(merged).toHaveLength(5);
    expect(merged.map(keyForCard)).toEqual([
      "TREND_VIDEO:a",
      "TREND_VIDEO:b",
      "PUBLIC_CREATOR_VIDEO:c",
      "TREND_VIDEO:d",
      "PUBLIC_CREATOR_VIDEO:e",
    ]);
  });

  it("preserves the existing list's order and identity (no in-place mutation)", () => {
    const existing = [trend("a"), trend("b")];
    const frozen = Object.freeze([...existing]);
    const next = [trend("c")];
    const merged = mergeInspirationPages(frozen, next);
    expect(frozen).toEqual([trend("a"), trend("b")]);
    expect(merged[0]).toBe(existing[0]);
    expect(merged[1]).toBe(existing[1]);
  });
});

// ─── filterInspirationByQuery ───────────────────────────────────────────────

describe("filterInspirationByQuery", () => {
  const corpus = [
    trend("a", { title: "Morning routine", platform: "tiktok" }),
    trend("b", { title: "Coffee tutorial", platform: "youtube" }),
    pcv("c", { title: "Gym vlog", platform: "instagram" }),
    pcv("d", { title: null, platform: "tiktok" }),
  ];

  it("returns the full list for an empty query", () => {
    expect(filterInspirationByQuery(corpus, "")).toBe(corpus);
    expect(filterInspirationByQuery(corpus, "   ")).toBe(corpus);
  });

  it("matches a substring of the title (case-insensitive)", () => {
    expect(filterInspirationByQuery(corpus, "morning")).toHaveLength(1);
    expect(filterInspirationByQuery(corpus, "MORNING")).toHaveLength(1);
    expect(filterInspirationByQuery(corpus, "vlog")).toHaveLength(1);
  });

  it("matches a substring of the platform", () => {
    expect(filterInspirationByQuery(corpus, "youtube")).toHaveLength(1);
    expect(filterInspirationByQuery(corpus, "tiktok")).toHaveLength(2);
  });

  it("treats a null title as an empty string for matching purposes", () => {
    // Card d has a null title but a tiktok platform — should still match.
    const out = filterInspirationByQuery(corpus, "tiktok");
    expect(out.map((c) => c.id).sort()).toEqual(["a", "d"]);
  });

  it("returns an empty list when nothing matches", () => {
    expect(filterInspirationByQuery(corpus, "zzzz")).toEqual([]);
  });
});

// ─── nextFocusIndex ─────────────────────────────────────────────────────────

describe("nextFocusIndex", () => {
  it("returns -1 when there are no cards", () => {
    expect(nextFocusIndex(0, "ArrowDown", 0, 2)).toBe(-1);
  });

  it("moves left by 1, clamped at 0", () => {
    expect(nextFocusIndex(3, "ArrowLeft", 10, 2)).toBe(2);
    expect(nextFocusIndex(0, "ArrowLeft", 10, 2)).toBe(0);
  });

  it("moves right by 1, clamped at count-1", () => {
    expect(nextFocusIndex(3, "ArrowRight", 10, 2)).toBe(4);
    expect(nextFocusIndex(9, "ArrowRight", 10, 2)).toBe(9);
  });

  it("moves up by `columns`, clamped at 0", () => {
    // 2-col grid: up one row from index 4 → index 2.
    expect(nextFocusIndex(4, "ArrowUp", 10, 2)).toBe(2);
    // Top row stays put.
    expect(nextFocusIndex(0, "ArrowUp", 10, 2)).toBe(0);
    expect(nextFocusIndex(1, "ArrowUp", 10, 2)).toBe(0);
  });

  it("moves down by `columns`, clamped at count-1", () => {
    expect(nextFocusIndex(2, "ArrowDown", 10, 2)).toBe(4);
    // Last row: clamp at count-1.
    expect(nextFocusIndex(8, "ArrowDown", 10, 2)).toBe(9);
    expect(nextFocusIndex(9, "ArrowDown", 10, 2)).toBe(9);
  });

  it("clamps an out-of-range current index before moving", () => {
    // current=99 but count=10 → behave as if current=9.
    expect(nextFocusIndex(99, "ArrowLeft", 10, 2)).toBe(8);
    expect(nextFocusIndex(-5, "ArrowRight", 10, 2)).toBe(1);
  });

  it("returns current when columns is 0 (defensive)", () => {
    expect(nextFocusIndex(3, "ArrowDown", 10, 0)).toBe(3);
  });
});

// ─── decodeSnapshot ─────────────────────────────────────────────────────────

describe("decodeSnapshot", () => {
  it("returns null for null/undefined", () => {
    expect(decodeSnapshot(null)).toBeNull();
    expect(decodeSnapshot(undefined)).toBeNull();
  });

  it("returns null for non-objects", () => {
    expect(decodeSnapshot("hi")).toBeNull();
    expect(decodeSnapshot(42)).toBeNull();
    expect(decodeSnapshot(true)).toBeNull();
  });

  it("returns null when createdAt is missing or not a string", () => {
    expect(decodeSnapshot({})).toBeNull();
    expect(decodeSnapshot({ createdAt: 123 })).toBeNull();
  });

  it("decodes a full snapshot", () => {
    const raw = {
      title: "T",
      thumbnailUrl: "https://cdn.example.com/t.jpg",
      videoUrl: "https://example.com/t.mp4",
      postUrl: "https://www.tiktok.com/@a/video/1",
      platform: "tiktok",
      createdAt: "2026-05-01T00:00:00.000Z",
    };
    expect(decodeSnapshot(raw)).toEqual(raw);
  });

  it("decodes postUrl when present and videoUrl is null (MEDIUM-3)", () => {
    const raw = {
      title: "Pasted",
      thumbnailUrl: null,
      videoUrl: null,
      postUrl: "https://www.tiktok.com/@a/video/1",
      platform: "tiktok",
      createdAt: "2026-05-01T00:00:00.000Z",
    };
    expect(decodeSnapshot(raw)?.postUrl).toBe(
      "https://www.tiktok.com/@a/video/1",
    );
  });

  it("normalises missing string fields to null (incl. legacy snapshots without postUrl)", () => {
    const raw = { createdAt: "2026-05-01T00:00:00.000Z" };
    expect(decodeSnapshot(raw)).toEqual({
      title: null,
      thumbnailUrl: null,
      videoUrl: null,
      postUrl: null,
      platform: null,
      createdAt: "2026-05-01T00:00:00.000Z",
    });
  });

  it("coerces non-string optional fields to null without throwing", () => {
    const raw = {
      title: 42,
      thumbnailUrl: { not: "a string" },
      videoUrl: false,
      postUrl: 99,
      platform: ["array"],
      createdAt: "2026-05-01T00:00:00.000Z",
    };
    expect(decodeSnapshot(raw)).toEqual({
      title: null,
      thumbnailUrl: null,
      videoUrl: null,
      postUrl: null,
      platform: null,
      createdAt: "2026-05-01T00:00:00.000Z",
    });
  });
});

// ─── snapshotFromCard ──────────────────────────────────────────────────────

describe("snapshotFromCard", () => {
  it("produces a snapshot byte-identical to the server's", () => {
    const card = trend("a", { title: "hello", platform: "tiktok" });
    expect(snapshotFromCard(card)).toEqual({
      title: "hello",
      thumbnailUrl: card.thumbnailUrl,
      videoUrl: card.videoUrl,
      // Picker cards carry no permalink — postUrl is null in the optimistic
      // snapshot; the server fills it from the DB row (MEDIUM-3).
      postUrl: null,
      platform: "tiktok",
      createdAt: card.createdAt,
    });
  });
});

// ─── extractYouTubeId ──────────────────────────────────────────────────────

describe("extractYouTubeId", () => {
  it("extracts the id from /watch?v=", () => {
    expect(
      extractYouTubeId("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
    ).toBe("dQw4w9WgXcQ");
  });

  it("extracts the id from youtu.be short-links", () => {
    expect(extractYouTubeId("https://youtu.be/dQw4w9WgXcQ")).toBe(
      "dQw4w9WgXcQ",
    );
  });

  it("extracts the id from /shorts/<id>", () => {
    expect(extractYouTubeId("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toBe(
      "dQw4w9WgXcQ",
    );
  });

  it("extracts the id from /embed/<id>", () => {
    expect(extractYouTubeId("https://www.youtube.com/embed/dQw4w9WgXcQ")).toBe(
      "dQw4w9WgXcQ",
    );
  });

  it("returns null for malformed input", () => {
    expect(extractYouTubeId("not a url")).toBeNull();
    expect(extractYouTubeId("https://other.com/watch?v=abc")).toBeNull();
  });

  it("rejects spoofed hostnames containing 'youtube.com' substrings (codex-review-1)", () => {
    expect(
      extractYouTubeId("https://evil.example/youtube.com/watch?v=dQw4w9WgXcQ"),
    ).toBeNull();
    expect(
      extractYouTubeId("https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ"),
    ).toBeNull();
    expect(
      extractYouTubeId("https://fakeyoutube.com/watch?v=dQw4w9WgXcQ"),
    ).toBeNull();
    // youtu.be must be exact too — youtu.be.evil.example is not allowed.
    expect(
      extractYouTubeId("https://youtu.be.evil.example/dQw4w9WgXcQ"),
    ).toBeNull();
  });
});

// ─── extractTikTokId ───────────────────────────────────────────────────────

describe("extractTikTokId", () => {
  it("extracts the id from /@user/video/<id>", () => {
    expect(
      extractTikTokId("https://www.tiktok.com/@user/video/7123456789012345678"),
    ).toBe("7123456789012345678");
  });

  it("extracts the id from /v/<id>.html legacy URLs", () => {
    expect(
      extractTikTokId("https://www.tiktok.com/v/7123456789012345678.html"),
    ).toBe("7123456789012345678");
  });

  it("returns null for non-tiktok URLs", () => {
    expect(extractTikTokId("https://example.com/video/1")).toBeNull();
  });

  it("rejects spoofed hostnames containing 'tiktok.com' substrings (codex-review-1)", () => {
    expect(
      extractTikTokId("https://evil.example/tiktok.com/@u/video/123"),
    ).toBeNull();
    expect(
      extractTikTokId("https://tiktok.com.evil.example/@u/video/123"),
    ).toBeNull();
    expect(
      extractTikTokId("https://faketiktok.com/@u/video/123"),
    ).toBeNull();
  });
});

// ─── deriveEmbed ───────────────────────────────────────────────────────────

describe("deriveEmbed", () => {
  it("falls back to thumbnail when no video URL", () => {
    expect(deriveEmbed({ platform: "tiktok", videoUrl: null })).toEqual({
      kind: "thumbnail-fallback",
    });
  });

  it("returns a YouTube embed for a youtube URL", () => {
    const out = deriveEmbed({
      platform: "youtube",
      videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    });
    expect(out).toEqual({
      kind: "youtube",
      embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    });
  });

  it("returns a TikTok embed for a tiktok URL", () => {
    const out = deriveEmbed({
      platform: "tiktok",
      videoUrl: "https://www.tiktok.com/@user/video/7123456789012345678",
    });
    expect(out.kind).toBe("tiktok");
    if (out.kind === "tiktok") {
      expect(out.embedUrl).toBe(
        "https://www.tiktok.com/embed/v2/7123456789012345678",
      );
      expect(out.canonicalUrl).toContain("tiktok.com");
    }
  });

  it("returns an Instagram embed for a /reel/ permalink", () => {
    const out = deriveEmbed({
      platform: "instagram",
      videoUrl: "https://www.instagram.com/reel/abc123/",
    });
    expect(out.kind).toBe("instagram");
    if (out.kind === "instagram") {
      expect(out.embedUrl).toBe(
        "https://www.instagram.com/reel/abc123/embed/",
      );
    }
  });

  it("returns an Instagram embed for a /p/ permalink", () => {
    const out = deriveEmbed({
      platform: "instagram",
      videoUrl: "https://www.instagram.com/p/abc123",
    });
    expect(out.kind).toBe("instagram");
  });

  it("returns a raw mp4 embed for a direct .mp4 URL", () => {
    const out = deriveEmbed({
      platform: null,
      videoUrl: "https://cdn.example.com/clip.mp4",
    });
    expect(out).toEqual({ kind: "mp4", src: "https://cdn.example.com/clip.mp4" });
  });

  it("treats .mov/.webm/.m4v as mp4-style direct media", () => {
    expect(
      deriveEmbed({ platform: null, videoUrl: "https://x.com/a.mov" }).kind,
    ).toBe("mp4");
    expect(
      deriveEmbed({ platform: null, videoUrl: "https://x.com/a.webm" }).kind,
    ).toBe("mp4");
  });

  it("strips query strings before checking the extension", () => {
    expect(
      deriveEmbed({
        platform: null,
        videoUrl: "https://cdn.example.com/clip.mp4?token=abc",
      }).kind,
    ).toBe("mp4");
  });

  it("falls back to thumbnail when the URL has no recognisable extension and no platform hint", () => {
    expect(
      deriveEmbed({
        platform: null,
        videoUrl: "https://example.com/foo/bar",
      }),
    ).toEqual({ kind: "thumbnail-fallback" });
  });

  it("falls back to thumbnail when the platform is YouTube but the URL is unparseable", () => {
    expect(
      deriveEmbed({ platform: "youtube", videoUrl: "not a url" }),
    ).toEqual({ kind: "thumbnail-fallback" });
  });

  it("rejects non-http(s) protocols entirely (codex-review-1)", () => {
    expect(
      deriveEmbed({ platform: null, videoUrl: "javascript:alert(1)" }),
    ).toEqual({ kind: "thumbnail-fallback" });
    expect(
      deriveEmbed({ platform: null, videoUrl: "data:text/html,<script>1</script>" }),
    ).toEqual({ kind: "thumbnail-fallback" });
    expect(
      deriveEmbed({ platform: null, videoUrl: "file:///etc/passwd" }),
    ).toEqual({ kind: "thumbnail-fallback" });
  });

  it("rejects spoofed Instagram URLs whose hostname contains 'instagram.com' as a substring (codex-review-1)", () => {
    // Attacker-controlled origin with /instagram.com/reel/<id> in the path.
    expect(
      deriveEmbed({
        platform: "instagram",
        videoUrl: "https://evil.example/instagram.com/reel/abc123",
      }),
    ).toEqual({ kind: "thumbnail-fallback" });
    // Hostname with instagram.com as a label suffix on attacker domain.
    expect(
      deriveEmbed({
        platform: "instagram",
        videoUrl: "https://instagram.com.evil.example/reel/abc123",
      }),
    ).toEqual({ kind: "thumbnail-fallback" });
    // Pre-fixed fake brand.
    expect(
      deriveEmbed({
        platform: "instagram",
        videoUrl: "https://fakeinstagram.com/reel/abc123",
      }),
    ).toEqual({ kind: "thumbnail-fallback" });
  });

  it("strips query strings and extra path noise from the Instagram canonical (codex-review-1)", () => {
    const out = deriveEmbed({
      platform: "instagram",
      videoUrl: "https://www.instagram.com/reel/abc123/?igsh=xyz#frag",
    });
    // The path-only regex requires exact /(reel|p)/<id>/?$ — extra /?igsh=…
    // becomes a query string after URL parsing so the path is bare.
    expect(out.kind).toBe("instagram");
    if (out.kind === "instagram") {
      expect(out.embedUrl).toBe(
        "https://www.instagram.com/reel/abc123/embed/",
      );
    }
  });

  it("ignores Instagram URLs whose path has extra segments after the id", () => {
    // /reel/<id>/somethingelse should not match the strict regex.
    expect(
      deriveEmbed({
        platform: "instagram",
        videoUrl: "https://www.instagram.com/reel/abc123/extra",
      }),
    ).toEqual({ kind: "thumbnail-fallback" });
  });
});

// ─── truncateTitle / viewOnLabel ──────────────────────────────────────────

describe("truncateTitle", () => {
  it("returns 'Untitled' for null / whitespace", () => {
    expect(truncateTitle(null, 20)).toBe("Untitled");
    expect(truncateTitle("   ", 20)).toBe("Untitled");
  });

  it("returns the title unchanged when within the limit", () => {
    expect(truncateTitle("hello", 20)).toBe("hello");
  });

  it("truncates with an ellipsis when over the limit", () => {
    expect(truncateTitle("a".repeat(30), 10)).toBe("aaaaaaaaa…");
    expect(truncateTitle("a".repeat(30), 10)).toHaveLength(10);
  });

  it("trims surrounding whitespace before measuring", () => {
    expect(truncateTitle("  hello  ", 20)).toBe("hello");
  });
});

describe("viewOnLabel", () => {
  it("returns platform-specific labels", () => {
    expect(viewOnLabel("youtube")).toBe("View on YouTube");
    expect(viewOnLabel("tiktok")).toBe("View on TikTok");
    expect(viewOnLabel("instagram")).toBe("View on Instagram");
  });

  it("uppercases unknown platforms preserving the input", () => {
    expect(viewOnLabel("vimeo")).toBe("View on vimeo");
  });

  it("returns 'View original' for null platform", () => {
    expect(viewOnLabel(null)).toBe("View original");
  });
});
