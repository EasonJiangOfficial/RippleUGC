/**
 * Tests for diversifyByCreator (lib/inspiration/search.ts) — the trending-feed
 * spread that stops one prolific creator from flooding consecutive slots.
 */
import { describe, it, expect } from "vitest";
import { diversifyByCreator } from "../search";

type Item = { creatorHandle: string | null; id: string };

/** Build a pre-sorted (by score, desc) list: A appears first/strongest. */
function items(handles: string[]): Item[] {
  return handles.map((h, i) => ({ creatorHandle: h, id: `${h}-${i}` }));
}

/** Longest run of the same creator anywhere in the list. */
function longestRun(list: Item[]): number {
  let max = 0;
  let cur = 0;
  let prev: string | null | undefined;
  for (const it of list) {
    cur = it.creatorHandle === prev ? cur + 1 : 1;
    if (cur > max) max = cur;
    prev = it.creatorHandle;
  }
  return max;
}

describe("diversifyByCreator", () => {
  it("breaks up a run of consecutive videos from the same creator", () => {
    // Input: 4× A then 1× B, 1× C (A would dominate the top).
    const input = items(["A", "A", "A", "A", "B", "C"]);
    const out = diversifyByCreator(input, 10);
    // Round-robin: A, B, C, A, A, A → no two A's adjacent at the front.
    expect(out[0].creatorHandle).toBe("A"); // strongest still first
    expect(out[1].creatorHandle).toBe("B");
    expect(out[2].creatorHandle).toBe("C");
    // A's remaining copies only stack once the other creators are exhausted.
    expect(longestRun(out.slice(0, 3))).toBe(1);
  });

  it("caps the number of videos per creator", () => {
    const input = items(["A", "A", "A", "A", "A", "B", "C"]);
    const out = diversifyByCreator(input, 2);
    const aCount = out.filter((i) => i.creatorHandle === "A").length;
    expect(aCount).toBe(2); // 5 A's capped to 2
    expect(out.length).toBe(4); // 2A + 1B + 1C
  });

  it("keeps the strongest video first (input is score-sorted)", () => {
    const input = items(["A", "B", "A", "C"]);
    const out = diversifyByCreator(input, 10);
    expect(out[0].id).toBe("A-0"); // the top-scored item stays at the top
  });

  it("preserves every item when no creator exceeds the cap", () => {
    const input = items(["A", "B", "C"]);
    const out = diversifyByCreator(input, 4);
    expect(out).toHaveLength(3);
    expect(new Set(out.map((i) => i.id))).toEqual(
      new Set(["A-0", "B-1", "C-2"]),
    );
  });

  it("treats creator handles case-insensitively (same creator → one bucket)", () => {
    const input = items(["Alice", "alice", "ALICE"]);
    const out = diversifyByCreator(input, 2);
    expect(out).toHaveLength(2); // all collapse to one creator, capped at 2
  });

  it("handles null creator handles without throwing", () => {
    const input: Item[] = [
      { creatorHandle: null, id: "x" },
      { creatorHandle: null, id: "y" },
      { creatorHandle: "A", id: "z" },
    ];
    const out = diversifyByCreator(input, 10);
    expect(out).toHaveLength(3);
  });

  it("returns an empty list for empty input", () => {
    expect(diversifyByCreator([], 4)).toEqual([]);
  });
});
