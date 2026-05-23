/**
 * Tests for lib/inspiration/example-video-status.ts — pure helpers that
 * power the admin Trending Formats live-status polling + toast pipeline.
 *
 * Covers:
 *  - videoLabel(): TikTok/IG/YouTube URL → "host shortcode" identifier
 *  - hasAnyPending(): true while any video is non-terminal
 *  - isTerminalStatus(): OK/FAILED are terminal; PENDING is not
 *  - detectTransitions(): PENDING → OK/FAILED fires exactly once,
 *    PENDING → PENDING is no-op, OK → OK with same updatedAt is no-op,
 *    seenTerminalIds de-dupes across re-polls, and a row that flips back
 *    to PENDING with a new updatedAt clears the seen flag.
 *  - shortError(): truncates long error strings with an ellipsis.
 */
import { describe, it, expect } from "vitest";
import {
  detectTransitions,
  hasAnyPending,
  isTerminalStatus,
  shortError,
  videoLabel,
  type ExampleVideoStatusSnapshot,
} from "@/lib/inspiration/example-video-status";

const snap = (
  partial: Partial<ExampleVideoStatusSnapshot> & {
    id: string;
    fetchStatus: string;
  },
): ExampleVideoStatusSnapshot => ({
  postUrl: "https://www.tiktok.com/@u/video/1",
  fetchError: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...partial,
});

describe("videoLabel", () => {
  it("parses TikTok long-form URLs", () => {
    expect(
      videoLabel("https://www.tiktok.com/@khaby.lame/video/7384062831291"),
    ).toBe("tiktok.com 7384062831291");
  });

  it("falls back to last path segment for TikTok short links", () => {
    expect(videoLabel("https://vm.tiktok.com/ZMabc123/")).toBe(
      "vm.tiktok.com ZMabc123",
    );
  });

  it("parses Instagram reels", () => {
    expect(videoLabel("https://www.instagram.com/reel/ABC-_123/")).toBe(
      "instagram.com ABC-_123",
    );
  });

  it("parses Instagram /p/ posts", () => {
    expect(videoLabel("https://instagram.com/p/X9Y/")).toBe("instagram.com X9Y");
  });

  it("parses YouTube Shorts", () => {
    expect(videoLabel("https://youtube.com/shorts/abc_def")).toBe(
      "youtube.com abc_def",
    );
  });

  it("parses YouTube watch URLs", () => {
    expect(videoLabel("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
      "youtube.com dQw4w9WgXcQ",
    );
  });

  it("parses youtu.be short links", () => {
    expect(videoLabel("https://youtu.be/dQw4w9WgXcQ")).toBe(
      "youtu.be dQw4w9WgXcQ",
    );
  });

  it("returns 'video' for invalid URLs without throwing", () => {
    expect(videoLabel("not a url")).toBe("video");
    expect(videoLabel("")).toBe("video");
  });

  it("returns host alone when the path is just /", () => {
    expect(videoLabel("https://example.com/")).toBe("example.com");
  });
});

describe("isTerminalStatus", () => {
  it("OK and FAILED are terminal", () => {
    expect(isTerminalStatus("OK")).toBe(true);
    expect(isTerminalStatus("FAILED")).toBe(true);
  });
  it("PENDING and unknown statuses are not terminal", () => {
    expect(isTerminalStatus("PENDING")).toBe(false);
    expect(isTerminalStatus("RUNNING")).toBe(false);
  });
});

describe("hasAnyPending", () => {
  it("true when at least one row is PENDING", () => {
    expect(
      hasAnyPending([
        snap({ id: "a", fetchStatus: "OK" }),
        snap({ id: "b", fetchStatus: "PENDING" }),
      ]),
    ).toBe(true);
  });
  it("false when all rows are terminal", () => {
    expect(
      hasAnyPending([
        snap({ id: "a", fetchStatus: "OK" }),
        snap({ id: "b", fetchStatus: "FAILED" }),
      ]),
    ).toBe(false);
  });
  it("false for empty input", () => {
    expect(hasAnyPending([])).toBe(false);
  });
});

describe("detectTransitions", () => {
  const tt = "https://www.tiktok.com/@u/video/1";

  it("PENDING → OK is a success transition", () => {
    const prev = [snap({ id: "a", fetchStatus: "PENDING", postUrl: tt })];
    const next = [
      snap({
        id: "a",
        fetchStatus: "OK",
        postUrl: tt,
        updatedAt: "2026-01-01T00:01:00.000Z",
      }),
    ];
    const result = detectTransitions(prev, next, new Set());
    expect(result.successes.map((t) => t.id)).toEqual(["a"]);
    expect(result.failures).toHaveLength(0);
    expect(result.successes[0].label).toBe("tiktok.com 1");
  });

  it("PENDING → FAILED is a failure transition with error tail", () => {
    const prev = [snap({ id: "b", fetchStatus: "PENDING" })];
    const next = [
      snap({
        id: "b",
        fetchStatus: "FAILED",
        fetchError: "Network timeout",
        updatedAt: "2026-01-01T00:01:00.000Z",
      }),
    ];
    const result = detectTransitions(prev, next, new Set());
    expect(result.failures.map((t) => t.id)).toEqual(["b"]);
    expect(result.failures[0].fetchError).toBe("Network timeout");
    expect(result.successes).toHaveLength(0);
  });

  it("PENDING → PENDING is a no-op", () => {
    const prev = [snap({ id: "a", fetchStatus: "PENDING" })];
    const next = [
      snap({
        id: "a",
        fetchStatus: "PENDING",
        updatedAt: "2026-01-01T00:00:01.000Z",
      }),
    ];
    const result = detectTransitions(prev, next, new Set());
    expect(result.successes).toHaveLength(0);
    expect(result.failures).toHaveLength(0);
  });

  it("OK → OK with same updatedAt is a no-op", () => {
    const prev = [snap({ id: "a", fetchStatus: "OK" })];
    const next = [snap({ id: "a", fetchStatus: "OK" })];
    const result = detectTransitions(prev, next, new Set());
    expect(result.successes).toHaveLength(0);
    expect(result.failures).toHaveLength(0);
  });

  it("seenTerminalIds suppresses already-toasted transitions", () => {
    const prev = [snap({ id: "a", fetchStatus: "PENDING" })];
    const next = [
      snap({
        id: "a",
        fetchStatus: "OK",
        updatedAt: "2026-01-01T00:01:00.000Z",
      }),
    ];
    const seen = new Set<string>(["a"]);
    const result = detectTransitions(prev, next, seen);
    expect(result.successes).toHaveLength(0);
    expect(result.failures).toHaveLength(0);
  });

  it("treats a first-seen terminal row as a transition", () => {
    // No prior snapshot at all — the freshly-loaded list contains a terminal
    // row that we haven't toasted before. This fires once.
    const next = [
      snap({ id: "fresh", fetchStatus: "OK", postUrl: tt }),
    ];
    const result = detectTransitions([], next, new Set());
    expect(result.successes.map((t) => t.id)).toEqual(["fresh"]);
  });

  it("OK → OK with NEW updatedAt fires again (re-fetch flip)", () => {
    // When the admin clicks "refetch", the row flips OK → PENDING → OK with
    // a fresh updatedAt. We expect the new OK to fire (provided the seen-set
    // was cleared for that id when it went PENDING — caller responsibility).
    const prev = [
      snap({
        id: "a",
        fetchStatus: "OK",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    ];
    const next = [
      snap({
        id: "a",
        fetchStatus: "OK",
        updatedAt: "2026-01-01T00:05:00.000Z",
      }),
    ];
    const result = detectTransitions(prev, next, new Set());
    expect(result.successes.map((t) => t.id)).toEqual(["a"]);
  });

  it("handles a mix of successes and failures in one snapshot", () => {
    const prev = [
      snap({ id: "a", fetchStatus: "PENDING" }),
      snap({ id: "b", fetchStatus: "PENDING" }),
      snap({ id: "c", fetchStatus: "PENDING" }),
    ];
    const next = [
      snap({
        id: "a",
        fetchStatus: "OK",
        updatedAt: "2026-01-01T00:01:00.000Z",
      }),
      snap({
        id: "b",
        fetchStatus: "FAILED",
        fetchError: "oh no",
        updatedAt: "2026-01-01T00:01:00.000Z",
      }),
      snap({ id: "c", fetchStatus: "PENDING" }),
    ];
    const result = detectTransitions(prev, next, new Set());
    expect(result.successes.map((t) => t.id)).toEqual(["a"]);
    expect(result.failures.map((t) => t.id)).toEqual(["b"]);
  });
});

describe("shortError", () => {
  it("returns 'Unknown error' for null", () => {
    expect(shortError(null)).toBe("Unknown error");
  });
  it("collapses whitespace", () => {
    expect(shortError("  too\n\tmuch   space  ")).toBe("too much space");
  });
  it("truncates long strings with ellipsis", () => {
    const long = "x".repeat(200);
    const out = shortError(long, 50);
    expect(out.length).toBe(50);
    expect(out.endsWith("…")).toBe(true);
  });
  it("leaves short strings unchanged", () => {
    expect(shortError("short")).toBe("short");
  });
});
