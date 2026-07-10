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

  describe("branch + index determinism (replaces a 500-draw bias-sampling test)", () => {
    // The old test sampled 500 picks and asserted maxHits >= 8. That check
    // only ever asserts the machinery RAN — it does not prove the 70/30
    // branch split or either pool's index math is correct. Proof: inverting
    // `Math.random() < 0.7` to `> 0.7` in comments.ts (production swap,
    // reverted immediately after) was caught 0/20 runs by the old test —
    // every account's voice bias could flip and this suite would stay green
    // forever. Below asserts the exact branch taken and the exact entry
    // selected for a stubbed Math.random() sequence, so an inverted
    // comparison, a boundary off-by-one, or an index off-by-one all fail on
    // the FIRST run, deterministically.
    //
    // Voice pool sizes (HYPE=26, RELATABLE=24, UNDERRATED=16, QUESTION=17,
    // SHORT=19, EMOJI=18) are counted directly from comments.ts, in the same
    // order DEFAULT_COMMENTS concatenates them
    // (...HYPE,...RELATABLE,...UNDERRATED,...QUESTION,...SHORT,...EMOJI).
    // Self-checked below against the exported DEFAULT_COMMENTS.length so a
    // future pool resize fails this check loudly instead of silently
    // corrupting the index math further down.
    const VOICE_ORDER = [
      "hype",
      "relatable",
      "underrated",
      "question",
      "short",
      "emoji",
    ] as const;
    const VOICE_SIZES: Record<(typeof VOICE_ORDER)[number], number> = {
      hype: 26,
      relatable: 24,
      underrated: 16,
      question: 17,
      short: 19,
      emoji: 18,
    };

    function voicePool(
      voice: (typeof VOICE_ORDER)[number],
    ): readonly string[] {
      let offset = 0;
      for (const key of VOICE_ORDER) {
        if (key === voice) {
          return DEFAULT_COMMENTS.slice(offset, offset + VOICE_SIZES[key]);
        }
        offset += VOICE_SIZES[key];
      }
      throw new Error(`unknown voice: ${voice}`);
    }

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("VOICE_SIZES matches DEFAULT_COMMENTS's real composition (self-check)", () => {
      const total = VOICE_ORDER.reduce((sum, key) => sum + VOICE_SIZES[key], 0);
      expect(total).toBe(DEFAULT_COMMENTS.length);
    });

    it("primary branch (< 0.7): selects the primary voice's pool[0]", () => {
      const seed = "voice-bias-test";
      const voice = getAccountVoice(seed); // real seededRng, not stubbed
      const pool = voicePool(voice);
      vi.spyOn(Math, "random")
        .mockReturnValueOnce(0) // branch draw: 0 < 0.7 → primary
        .mockReturnValueOnce(randomAt(0, pool.length)); // index draw
      expect(pickCommentForAccount(seed)).toBe(pool[0]);
    });

    it("primary branch (< 0.7): selects the primary voice's pool[length-1]", () => {
      const seed = "voice-bias-test";
      const voice = getAccountVoice(seed);
      const pool = voicePool(voice);
      vi.spyOn(Math, "random")
        .mockReturnValueOnce(0.699999999) // branch draw: strictly < 0.7
        .mockReturnValueOnce(randomAt(pool.length - 1, pool.length));
      expect(pickCommentForAccount(seed)).toBe(pool[pool.length - 1]);
    });

    it("boundary: a branch draw of exactly 0.7 takes the FALLBACK branch (< 0.7 is false at 0.7)", () => {
      const seed = "voice-bias-test";
      vi.spyOn(Math, "random")
        .mockReturnValueOnce(0.7)
        .mockReturnValueOnce(randomAt(0, DEFAULT_COMMENTS.length));
      expect(pickCommentForAccount(seed)).toBe(DEFAULT_COMMENTS[0]);
    });

    it("boundary: a branch draw of 0.699999999 (just under 0.7) still takes the PRIMARY branch", () => {
      const seed = "voice-bias-test";
      const voice = getAccountVoice(seed);
      const pool = voicePool(voice);
      vi.spyOn(Math, "random")
        .mockReturnValueOnce(0.699999999)
        .mockReturnValueOnce(randomAt(0, pool.length));
      expect(pickCommentForAccount(seed)).toBe(pool[0]);
    });

    it("boundary: a branch draw of 0.700000001 (just over 0.7) takes the FALLBACK branch", () => {
      const seed = "voice-bias-test";
      vi.spyOn(Math, "random")
        .mockReturnValueOnce(0.700000001)
        .mockReturnValueOnce(randomAt(0, DEFAULT_COMMENTS.length));
      expect(pickCommentForAccount(seed)).toBe(DEFAULT_COMMENTS[0]);
    });

    it("fallback branch (>= 0.7): selects fallback[0] when no custom is provided", () => {
      const seed = "voice-bias-test";
      vi.spyOn(Math, "random")
        .mockReturnValueOnce(0.99)
        .mockReturnValueOnce(randomAt(0, DEFAULT_COMMENTS.length));
      expect(pickCommentForAccount(seed)).toBe(DEFAULT_COMMENTS[0]);
    });

    it("fallback branch (>= 0.7): selects fallback[length-1], reaching a merged custom entry", () => {
      const seed = "voice-bias-test";
      const custom = ["CUSTOM-BOUNDARY-ENTRY"];
      const fallbackLength = DEFAULT_COMMENTS.length + custom.length;
      vi.spyOn(Math, "random")
        .mockReturnValueOnce(0.99)
        .mockReturnValueOnce(randomAt(fallbackLength - 1, fallbackLength));
      expect(pickCommentForAccount(seed, custom)).toBe("CUSTOM-BOUNDARY-ENTRY");
    });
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
