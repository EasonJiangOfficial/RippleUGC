/**
 * Tests for perceptual-hash utilities (hammingDistance, MATCH_THRESHOLD).
 *
 * computeDHash is exercised indirectly — it depends on `sharp` (native),
 * so we keep these tests on the pure bit-math which is what the matcher
 * actually relies on for cross-platform comparison.
 */
import { describe, it, expect } from "vitest";
import { hammingDistance, MATCH_THRESHOLD } from "@/lib/matching/utils";

describe("hammingDistance", () => {
  it("returns 0 for two identical hashes", () => {
    expect(hammingDistance("ffffffffffffffff", "ffffffffffffffff")).toBe(0);
    expect(hammingDistance("0000000000000000", "0000000000000000")).toBe(0);
  });

  it("returns 64 for fully opposite 64-bit hashes", () => {
    expect(hammingDistance("ffffffffffffffff", "0000000000000000")).toBe(64);
  });

  it("counts a single differing bit as distance 1", () => {
    // 0x...0 vs 0x...1 differs in exactly one bit.
    expect(hammingDistance("0000000000000000", "0000000000000001")).toBe(1);
  });

  it("counts four differing bits (one nibble flipped to f)", () => {
    expect(hammingDistance("0000000000000000", "000000000000000f")).toBe(4);
  });

  it("is symmetric — order of arguments does not matter", () => {
    const a = "a1b2c3d4e5f60718";
    const b = "1234567890abcdef";
    expect(hammingDistance(a, b)).toBe(hammingDistance(b, a));
  });

  it("MATCH_THRESHOLD is a sane bound (1..32 of 64 bits)", () => {
    expect(MATCH_THRESHOLD).toBeGreaterThan(0);
    expect(MATCH_THRESHOLD).toBeLessThanOrEqual(32);
  });

  // Build a hex hash with the lowest `bits` bits set to 1.
  function lowBitsSet(bits: number): string {
    const value =
      (BigInt(1) << BigInt(bits)) - BigInt(1);
    return value.toString(16).padStart(16, "0");
  }

  it("a near-duplicate (distance <= threshold) is considered a match", () => {
    // Flip exactly MATCH_THRESHOLD bits — the lowest THRESHOLD bits.
    const dist = hammingDistance("0000000000000000", lowBitsSet(MATCH_THRESHOLD));
    expect(dist).toBe(MATCH_THRESHOLD);
    expect(dist <= MATCH_THRESHOLD).toBe(true);
  });

  it("a clearly different image (distance > threshold) is not a match", () => {
    // Flip THRESHOLD + 1 bits.
    const dist = hammingDistance(
      "0000000000000000",
      lowBitsSet(MATCH_THRESHOLD + 1),
    );
    expect(dist).toBe(MATCH_THRESHOLD + 1);
    expect(dist <= MATCH_THRESHOLD).toBe(false);
  });
});
