/**
 * Cluster-hash dedup tests — post-mortem #5 codex revision.
 *
 * `computeClusterHash` MUST be:
 *   1. Order-independent — same member IDs in any order → same hash.
 *   2. Membership-sensitive — adding/removing/swapping ONE member → new hash.
 *   3. Deterministic — same input always produces the same output bytes.
 *
 * The hash is a sorted-member-id sha256 truncated to 32 hex chars (16 bytes).
 * Codex review rejected the rounded-centroid-hash alternative because
 * OpenAI's text-embedding-3-small does NOT guarantee bit-exact determinism,
 * and floating-point fragmentation breaks dedup. The member-id hash sidesteps
 * the determinism issue entirely.
 */
import { describe, it, expect } from "vitest";
import { computeClusterHash } from "@/lib/inspiration/format-discovery";

describe("computeClusterHash", () => {
  it("returns the same hash regardless of input order", () => {
    const a = computeClusterHash(["c1", "c2", "c3", "c4", "c5"]);
    const b = computeClusterHash(["c5", "c4", "c3", "c2", "c1"]);
    const c = computeClusterHash(["c3", "c1", "c5", "c2", "c4"]);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  it("returns a different hash when one member differs", () => {
    const original = computeClusterHash(["a", "b", "c", "d", "e"]);
    const swapped = computeClusterHash(["a", "b", "c", "d", "X"]);
    expect(original).not.toBe(swapped);
  });

  it("returns a different hash when one extra member is added", () => {
    const small = computeClusterHash(["a", "b", "c"]);
    const big = computeClusterHash(["a", "b", "c", "d"]);
    expect(small).not.toBe(big);
  });

  it("returns a different hash when one member is removed", () => {
    const full = computeClusterHash(["a", "b", "c", "d"]);
    const partial = computeClusterHash(["a", "b", "c"]);
    expect(full).not.toBe(partial);
  });

  it("emits a 32-char lowercase hex string", () => {
    const hash = computeClusterHash(["x", "y", "z"]);
    expect(hash).toMatch(/^[0-9a-f]{32}$/);
  });

  it("treats duplicated input IDs as part of the input (no implicit dedup)", () => {
    // We intentionally hash the FULL sorted list, not a deduped set —
    // the worker always passes deduped IDs (one per cluster member).
    // If the worker ever passes dupes, we want the hash to reflect that,
    // not silently merge. This guards against accidental membership
    // collisions where two videos with the same id are treated as one.
    const dedupedHash = computeClusterHash(["a", "b", "c"]);
    const dupHash = computeClusterHash(["a", "a", "b", "c"]);
    expect(dedupedHash).not.toBe(dupHash);
  });

  it("is deterministic — same input across many calls produces same output", () => {
    const ids = ["abcdef-1", "ghijkl-2", "mnopqr-3"];
    const first = computeClusterHash(ids);
    for (let i = 0; i < 10; i++) {
      expect(computeClusterHash(ids)).toBe(first);
    }
  });

  it("handles realistic cuid-shaped member ids", () => {
    // Smoke check with cuid-like ids to make sure the lexicographic sort
    // doesn't introduce locale issues.
    const ids = [
      "ckjyxz12300000abcdef",
      "ckjyxz12300001abcdef",
      "ckjyxz12300002abcdef",
      "ckjyxz12300003abcdef",
      "ckjyxz12300004abcdef",
    ];
    const reversed = [...ids].reverse();
    expect(computeClusterHash(ids)).toBe(computeClusterHash(reversed));
  });

  it("never collides between the four PR-described false-positive scenarios", () => {
    // Scenario A — same cluster surfaced again (identical members, different
    // discovery order): SAME hash, the worker correctly short-circuits.
    const A1 = computeClusterHash(["m1", "m2", "m3", "m4", "m5"]);
    const A2 = computeClusterHash(["m5", "m4", "m3", "m2", "m1"]);
    expect(A1).toBe(A2);

    // Scenario B — cluster gained one new member (m6) since last discovery.
    // DIFFERENT hash → goes through the full naming pipeline.
    const B = computeClusterHash(["m1", "m2", "m3", "m4", "m5", "m6"]);
    expect(B).not.toBe(A1);

    // Scenario C — cluster shifted by one member (drop m5, add m6). The
    // semantic "format" might be similar enough for the centroid-cosine
    // dedup to catch — but the hash MUST differ because membership did.
    const C = computeClusterHash(["m1", "m2", "m3", "m4", "m6"]);
    expect(C).not.toBe(A1);
    expect(C).not.toBe(B);

    // Scenario D — completely disjoint cluster. Different hash, as expected.
    const D = computeClusterHash(["x1", "x2", "x3", "x4", "x5"]);
    expect(D).not.toBe(A1);
    expect(D).not.toBe(B);
    expect(D).not.toBe(C);
  });
});
