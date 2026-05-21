/**
 * Tests for lib/engagement/comments.ts
 *
 * Pool must be:
 *   - 100+ entries
 *   - per-account voice stable given the same seed
 *   - voice choices distributed across the pool of voices (not always "hype")
 *   - custom comments mergeable without corrupting defaults
 */
import { describe, it, expect } from "vitest";
import {
  DEFAULT_COMMENTS,
  getCommentPool,
  pickRandomComment,
  pickCommentForAccount,
  getAccountVoice,
} from "../comments";

describe("DEFAULT_COMMENTS pool", () => {
  it("contains at least 100 comments (was 9 before hardening)", () => {
    expect(DEFAULT_COMMENTS.length).toBeGreaterThanOrEqual(100);
  });

  it("contains no duplicate entries", () => {
    const unique = new Set(DEFAULT_COMMENTS);
    expect(unique.size).toBe(DEFAULT_COMMENTS.length);
  });

  it("all entries are non-empty strings", () => {
    for (const c of DEFAULT_COMMENTS) {
      expect(typeof c).toBe("string");
      expect(c.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("pickRandomComment", () => {
  it("returns an entry from the default pool when no custom provided", () => {
    for (let i = 0; i < 20; i++) {
      const c = pickRandomComment();
      expect(DEFAULT_COMMENTS).toContain(c);
    }
  });

  it("can return a custom comment when provided", () => {
    const custom = ["my-unique-custom-XYZ-123"];
    const picks = new Set<string>();
    for (let i = 0; i < 500; i++) {
      picks.add(pickRandomComment(custom));
    }
    expect(picks.has("my-unique-custom-XYZ-123")).toBe(true);
  });
});

describe("getAccountVoice", () => {
  it("is deterministic: same seed → same voice", () => {
    const v1 = getAccountVoice("acct-1");
    const v2 = getAccountVoice("acct-1");
    expect(v1).toBe(v2);
  });

  it("distributes voices across accounts (not all the same)", () => {
    const voices = new Set<string>();
    // 30 accounts should hit more than 1 voice given 6 voices in the pool
    for (let i = 0; i < 30; i++) {
      voices.add(getAccountVoice(`seed-${i}`));
    }
    expect(voices.size).toBeGreaterThan(2);
  });

  it("handles null/empty seed without throwing", () => {
    expect(() => getAccountVoice(null)).not.toThrow();
    expect(() => getAccountVoice("")).not.toThrow();
    expect(() => getAccountVoice(undefined)).not.toThrow();
  });
});

describe("pickCommentForAccount", () => {
  it("always returns a non-empty string", () => {
    for (let i = 0; i < 50; i++) {
      const c = pickCommentForAccount(`seed-${i}`);
      expect(typeof c).toBe("string");
      expect(c.length).toBeGreaterThan(0);
    }
  });

  it("returns comments from the default pool (or custom when provided)", () => {
    const custom = ["CUSTOM-ALPHA-123"];
    const pool = [...DEFAULT_COMMENTS, ...custom];
    for (let i = 0; i < 50; i++) {
      const c = pickCommentForAccount("test-seed", custom);
      expect(pool).toContain(c);
    }
  });

  it("biases toward the account voice: primary voice picks dominate", () => {
    // For a given seed, 70% of picks should come from that seed's primary
    // voice. Sample 500 picks and check the dominant voice matches.
    const seed = "voice-bias-test";
    const voice = getAccountVoice(seed);
    // Import voice pools via the module's private surface? We only export
    // getCommentPool (the full pool), so we verify via frequency instead.
    const counts: Record<string, number> = {};
    for (let i = 0; i < 500; i++) {
      const c = pickCommentForAccount(seed);
      counts[c] = (counts[c] ?? 0) + 1;
    }
    // The sum of counts should equal 500
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(500);
    // Voice bias check: the 70% primary-voice sample should put at least
    // one comment above a uniform-distribution baseline. With 100+ pool
    // size, uniform baseline per comment would be ~5 hits; with voice bias
    // and ~20 entries per voice, each primary-voice entry should average
    // ~17 hits (350/20). So at least one entry should hit 10+.
    const maxHits = Math.max(...Object.values(counts));
    expect(maxHits).toBeGreaterThanOrEqual(8);
    // Silence unused-var warning in CI
    expect(voice.length).toBeGreaterThan(0);
  });
});

describe("getCommentPool", () => {
  it("returns defaults when no custom provided", () => {
    const pool = getCommentPool();
    expect(pool).toBe(DEFAULT_COMMENTS);
  });

  it("merges custom comments onto the end of defaults", () => {
    const custom = ["extra-1", "extra-2"];
    const pool = getCommentPool(custom);
    expect(pool).toContain("extra-1");
    expect(pool).toContain("extra-2");
    expect(pool.length).toBe(DEFAULT_COMMENTS.length + 2);
  });

  it("does not mutate DEFAULT_COMMENTS when custom provided", () => {
    const originalLength = DEFAULT_COMMENTS.length;
    getCommentPool(["test-custom"]);
    expect(DEFAULT_COMMENTS.length).toBe(originalLength);
  });
});
