/**
 * lib/discord/trending/chunk.ts — the Discord message chunker (U2 of
 * tmp/PLAN-discord-trending-drops.md).
 *
 * Discord caps a single message at 2,000 characters. `chunkTranscript` must
 * split a transcript under that cap WITHOUT ever:
 *   - splitting a UTF-16 surrogate pair (would produce invalid/corrupted
 *     text — a hard, non-negotiable constraint, unlike the softer
 *     boundary preferences below);
 *   - splitting a Markdown code fence (best-effort — see the file's
 *     doc comment for the one pathological case where this can't hold).
 *
 * It must also be a PURE, deterministic function: the resume path (plan
 * §4.6) recomputes chunk boundaries from the same transcript string and
 * relies on getting byte-identical results back.
 */
import { describe, it, expect } from "vitest";
import { chunkTranscript, MAX_DISCORD_MESSAGE_LENGTH } from "../chunk";

/** Every chunk must be non-empty, under the cap, and re-concatenate to the
 *  exact original string (no data loss, no duplication). */
function assertRoundTrips(original: string, chunks: string[]) {
  expect(chunks.join("")).toBe(original);
  for (const c of chunks) {
    expect(c.length).toBeGreaterThan(0);
    expect(c.length).toBeLessThanOrEqual(MAX_DISCORD_MESSAGE_LENGTH);
  }
}

/** True if `text` contains a lone (unpaired) surrogate anywhere. */
function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      // high surrogate — must be followed by a low surrogate
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++; // consumed the pair
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true; // an unpaired low surrogate reached without a preceding high
    }
  }
  return false;
}

describe("chunkTranscript — basic", () => {
  it("returns [] for an empty transcript", () => {
    expect(chunkTranscript("")).toEqual([]);
  });

  it("returns a single chunk for short text", () => {
    const text = "Hello, this is a short transcript.";
    const chunks = chunkTranscript(text);
    expect(chunks).toEqual([text]);
  });

  it("never exceeds MAX_DISCORD_MESSAGE_LENGTH per chunk", () => {
    const text = "word ".repeat(1000); // 5000 chars, plenty of whitespace
    const chunks = chunkTranscript(text);
    assertRoundTrips(text, chunks);
  });

  it("is deterministic — byte-identical across two calls (the resume invariant)", () => {
    const text = "Some transcript. ".repeat(300) + "```code\nblock\n```" + "more text ".repeat(200);
    const a = chunkTranscript(text);
    const b = chunkTranscript(text);
    expect(a).toEqual(b);
  });
});

describe("chunkTranscript — nasty inputs", () => {
  it("handles 5,000 chars with NO whitespace at all (hard-cut, still round-trips)", () => {
    const text = "x".repeat(5000);
    const chunks = chunkTranscript(text);
    assertRoundTrips(text, chunks);
    expect(chunks.length).toBe(3); // 2000 + 2000 + 1000
  });

  it("never splits a surrogate pair — emoji planted exactly at the 2000-char boundary", () => {
    // Build a string where a surrogate-pair emoji straddles position 2000:
    // 1999 filler chars + an emoji (2 UTF-16 units) + more filler.
    const emoji = "\u{1F600}"; // 😀 — a surrogate pair in UTF-16
    const before = "a".repeat(1999);
    const after = "b".repeat(3000);
    const text = before + emoji + after;
    const chunks = chunkTranscript(text);
    assertRoundTrips(text, chunks);
    for (const c of chunks) {
      expect(hasLoneSurrogate(c)).toBe(false);
    }
    // The emoji itself must appear intact in exactly one chunk.
    const joined = chunks.join("|");
    expect(joined).toContain(emoji);
  });

  it("never splits a surrogate pair across many random emoji near boundaries", () => {
    const emojis = ["\u{1F600}", "\u{1F680}", "\u{1F4A9}", "\u{1F914}"];
    let text = "";
    for (let i = 0; i < 400; i++) {
      text += "filler ".repeat(10) + emojis[i % emojis.length];
    }
    const chunks = chunkTranscript(text);
    assertRoundTrips(text, chunks);
    for (const c of chunks) {
      expect(hasLoneSurrogate(c)).toBe(false);
    }
  });

  it("does not corrupt combining characters (round-trip holds even if visual grouping isn't guaranteed)", () => {
    // "e" + combining acute accent (U+0301), repeated to straddle a boundary.
    const combo = "é";
    const text = combo.repeat(1500); // 3000 chars
    const chunks = chunkTranscript(text);
    assertRoundTrips(text, chunks);
  });

  it("prefers not to split inside an open ```code fence``` when a fence closes later", () => {
    // Sized so the fence STRADDLES the natural 2000-char cut point: the
    // intro alone (1650 chars) is under the cap, but intro + fence (2308
    // chars) is not — so the greedy 2000-char limit lands INSIDE the open
    // fence, and boundary selection must back off to before it opened.
    const intro = "intro text ".repeat(150); // 1650 chars, plain whitespace
    const codeBlock = "```\n" + "line of code\n".repeat(50) + "```\n"; // 658 chars
    const outro = "outro text ".repeat(200); // 2200 chars
    const text = intro + codeBlock + outro;
    const chunks = chunkTranscript(text);
    assertRoundTrips(text, chunks);

    // Count ``` markers per chunk; every chunk should carry an EVEN number
    // of fence markers (i.e. no chunk starts or ends mid-fence), because the
    // fence is fully closed within the source text and boundary selection
    // must route around it.
    for (const c of chunks) {
      const markerCount = (c.match(/```/g) ?? []).length;
      expect(markerCount % 2).toBe(0);
    }
    // And the fence must land intact inside exactly one chunk.
    expect(chunks.some((c) => c.includes(codeBlock))).toBe(true);
  });

  it("degrades gracefully on an UNTERMINATED code fence (never crashes, still round-trips)", () => {
    const text = "```\n" + "x".repeat(6000); // opens a fence that never closes
    const chunks = chunkTranscript(text);
    assertRoundTrips(text, chunks);
  });

  it("handles a transcript that is exactly MAX_DISCORD_MESSAGE_LENGTH chars (no split needed)", () => {
    const text = "a".repeat(MAX_DISCORD_MESSAGE_LENGTH);
    const chunks = chunkTranscript(text);
    expect(chunks).toEqual([text]);
  });

  it("handles a transcript one char OVER the cap (must split into two)", () => {
    const text = "a".repeat(MAX_DISCORD_MESSAGE_LENGTH + 1);
    const chunks = chunkTranscript(text);
    assertRoundTrips(text, chunks);
    expect(chunks.length).toBe(2);
  });

  it("prefers a paragraph break over a sentence break over plain whitespace", () => {
    const para1 = "First paragraph. ".repeat(80); // well under 2000
    const para2 = "Second paragraph continues after the break. ".repeat(80);
    const text = para1 + "\n\n" + para2;
    const chunks = chunkTranscript(text);
    assertRoundTrips(text, chunks);
    if (chunks.length > 1) {
      // The first chunk should end right at the paragraph break (not mid-sentence).
      expect(chunks[0].endsWith("\n\n") || chunks[0] === para1 + "\n\n").toBe(true);
    }
  });
});
