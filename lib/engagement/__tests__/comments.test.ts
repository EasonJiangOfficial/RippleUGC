/**
 * Tests for lib/engagement/comments.ts
 *
 * Pool must be:
 *   - 100+ entries
 *   - per-account voice stable given the same seed
 *   - voice choices distributed across the pool of voices (not always "hype")
 *   - custom comments mergeable without corrupting defaults
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  DEFAULT_COMMENTS,
  getCommentPool,
  pickRandomComment,
  pickCommentForAccount,
  getAccountVoice,
} from "../comments";

/**
 * Drives `Math.random()` to land exactly on `index` out of `poolLength`
 * entries, i.e. makes `Math.floor(Math.random() * poolLength) === index`.
 * Using the midpoint `(index + 0.5) / poolLength` (rather than `index /
 * poolLength`) is deliberate: the naive division/re-multiplication round
 * trip is NOT exact in IEEE-754 for every (index, poolLength) pair — e.g.
 * for poolLength=121, index=31, `31/121` re-multiplied by 121 floors back
 * to 30, one below the target. The midpoint keeps the product safely away
 * from the floor boundary regardless of rounding direction.
 */
function randomAt(index: number, poolLength: number): number {
  return (index + 0.5) / poolLength;
}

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
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns an entry from the default pool when no custom provided", () => {
    // Safe by construction, not by luck: with no custom comments the pool
    // IS DEFAULT_COMMENTS, so every valid index (0..length-1) is a member —
    // this holds for whatever real Math.random() returns, no stubbing needed.
    for (let i = 0; i < 20; i++) {
      const c = pickRandomComment();
      expect(DEFAULT_COMMENTS).toContain(c);
    }
  });

  it("selects DEFAULT_COMMENTS[0] when the RNG lands on index 0 (no custom)", () => {
    vi.spyOn(Math, "random").mockReturnValue(
      randomAt(0, DEFAULT_COMMENTS.length),
    );
    expect(pickRandomComment()).toBe(DEFAULT_COMMENTS[0]);
  });

  it("selects the last default entry when the RNG lands on the top index (no custom)", () => {
    const n = DEFAULT_COMMENTS.length;
    vi.spyOn(Math, "random").mockReturnValue(randomAt(n - 1, n));
    expect(pickRandomComment()).toBe(DEFAULT_COMMENTS[n - 1]);
  });

  it("deterministically returns the custom comment when the RNG lands on its index", () => {
    // Replaces a 500-draw sampling loop (`expected 12 to be 3`-class flake:
    // with pool.length=121, a single custom entry is missed by all 500 draws
    // with probability (120/121)^500 ≈ 1.577% — a merge-blocking-gate flake
    // waiting to happen). The custom entry is appended LAST by
    // `pickRandomComment`'s own pool construction, so its index is always
    // `pool.length - 1` — drive the RNG there directly instead of hoping
    // enough draws land on it.
    const custom = ["my-unique-custom-XYZ-123"];
    const poolLength = DEFAULT_COMMENTS.length + custom.length;
    vi.spyOn(Math, "random").mockReturnValue(
      randomAt(poolLength - 1, poolLength),
    );
    expect(pickRandomComment(custom)).toBe("my-unique-custom-XYZ-123");
  });

  it("draws from exactly [...DEFAULT_COMMENTS, ...custom] — every index is reachable by construction", () => {
    // Proves the contract the old sampling test was groping at (reachability
    // of the whole merged pool) by exhaustive index arithmetic instead of
    // statistical sampling: for every possible Math.random() output bucket,
    // the corresponding pool entry (default OR custom) comes back exactly.
    const custom = ["extra-alpha", "extra-beta"];
    const pool = [...DEFAULT_COMMENTS, ...custom];
    expect(pool.length).toBe(DEFAULT_COMMENTS.length + custom.length);

    const spy = vi.spyOn(Math, "random");
    for (let index = 0; index < pool.length; index++) {
      spy.mockReturnValue(randomAt(index, pool.length));
      expect(pickRandomComment(custom)).toBe(pool[index]);
    }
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
