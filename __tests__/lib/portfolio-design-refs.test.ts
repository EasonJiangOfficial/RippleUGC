/**
 * Tests for `pickDesignRefsForVibe` — the pure selector that picks per-brief
 * design references from the vendored corpus. Companion to
 * `lib/portfolio/design-refs.ts`.
 *
 * Test surface:
 *   - every vibe in the corpus matches at least one reference,
 *   - vibe match dominates niche match (score weights are 100 vs 10/3),
 *   - niche overlap correctly breaks ties between same-vibe refs,
 *   - limit clamps the return set,
 *   - empty corpus → empty result,
 *   - no-vibe-match → defensive fallback in alphabetic order,
 *   - selection is DETERMINISTIC across calls (no hidden randomness).
 */
import { describe, expect, it } from "vitest";
import {
  pickDesignRefsForVibe,
  toDesignRef,
  type AestheticVibe,
  type DesignRef,
} from "@/lib/portfolio/design-refs";

// ─── Fixture corpus ──────────────────────────────────────────────────────────

function ref(
  slug: string,
  vibes: AestheticVibe[],
  niches: string[] = [],
): DesignRef {
  return toDesignRef(
    { slug, title: slug, vibes, niches },
    `# ${slug}\n\nBody for ${slug}.`,
  );
}

const CORPUS: DesignRef[] = [
  ref("linear", ["MINIMAL", "DARK_MODE"], ["tech", "productivity"]),
  ref("notion", ["MINIMAL", "PLAYFUL"], ["productivity", "lifestyle"]),
  ref("wired", ["BOLD_EDITORIAL"], ["tech", "journalism", "culture"]),
  ref("ferrari", ["LUXURY", "DARK_MODE"], ["fashion", "luxury", "automotive"]),
  ref("cursor", ["DARK_MODE", "MINIMAL"], ["tech", "ai"]),
  ref("stripe", ["VIBRANT", "BOLD_EDITORIAL"], ["fintech", "saas"]),
  ref("figma", ["PLAYFUL", "VIBRANT"], ["design", "creative"]),
  ref("apple", ["LUXURY", "MINIMAL"], ["tech", "lifestyle", "design"]),
];

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("pickDesignRefsForVibe", () => {
  it("returns at least one ref for every vibe in the fixture corpus", () => {
    const vibes: AestheticVibe[] = [
      "MINIMAL",
      "BOLD_EDITORIAL",
      "PLAYFUL",
      "LUXURY",
      "DARK_MODE",
      "VIBRANT",
    ];
    for (const vibe of vibes) {
      const picked = pickDesignRefsForVibe({ vibe, corpus: CORPUS });
      expect(picked.length).toBeGreaterThan(0);
      // Every picked ref must declare this vibe.
      for (const p of picked) {
        expect(p.vibes).toContain(vibe);
      }
    }
  });

  it("does NOT pull off-vibe refs even when their niche matches strongly", () => {
    // Single same-vibe match against a strong off-vibe niche match. The
    // selector should still prefer the same-vibe ref and never return the
    // off-vibe one — otherwise a creator picks DARK_MODE for their UGC and
    // somehow gets a PLAYFUL reference because they happen to be in
    // "design".
    const corpus: DesignRef[] = [
      ref("only-dark", ["DARK_MODE"], ["fashion"]),
      ref("loud-playful", ["PLAYFUL"], ["fashion"]),
    ];
    const picked = pickDesignRefsForVibe({
      vibe: "DARK_MODE",
      niche: "fashion",
      corpus,
      limit: 2,
    });
    // Only one ref matches the vibe — the selector must NOT pad the result
    // with the off-vibe ref just because its niche matches.
    expect(picked.map((p) => p.slug)).toEqual(["only-dark"]);
  });

  it("clamps to `limit` (default 2)", () => {
    const picked = pickDesignRefsForVibe({
      vibe: "DARK_MODE",
      corpus: CORPUS,
    });
    expect(picked.length).toBeLessThanOrEqual(2);
  });

  it("respects an explicit `limit`", () => {
    const picked = pickDesignRefsForVibe({
      vibe: "DARK_MODE",
      corpus: CORPUS,
      limit: 1,
    });
    expect(picked).toHaveLength(1);
  });

  it("returns an empty array for an empty corpus", () => {
    const picked = pickDesignRefsForVibe({
      vibe: "MINIMAL",
      corpus: [],
    });
    expect(picked).toEqual([]);
  });

  it("breaks ties between same-vibe refs by primary-niche overlap", () => {
    // Both `notion` and `figma` declare `PLAYFUL`. notion's niches include
    // `lifestyle`, figma's include `design`. With niche="lifestyle" we expect
    // notion to win the tie.
    const picked = pickDesignRefsForVibe({
      vibe: "PLAYFUL",
      niche: "lifestyle",
      corpus: CORPUS,
      limit: 1,
    });
    expect(picked).toHaveLength(1);
    expect(picked[0].slug).toBe("notion");
  });

  it("breaks ties by token overlap when no exact niche match", () => {
    // `cursor` declares niches=["tech","ai"]; `linear` declares
    // ["tech","productivity"]. A niche of "ai-tools" tokenizes to ["ai",
    // "tools"] — cursor should win the +3 token bonus.
    const picked = pickDesignRefsForVibe({
      vibe: "DARK_MODE",
      niche: "ai-tools",
      corpus: CORPUS,
      limit: 1,
    });
    expect(picked).toHaveLength(1);
    expect(picked[0].slug).toBe("cursor");
  });

  it("ignores niche when no overlap with any vibe match", () => {
    // niche "underwater-basket-weaving" matches nothing; the vibe match
    // alone still wins.
    const picked = pickDesignRefsForVibe({
      vibe: "BOLD_EDITORIAL",
      niche: "underwater-basket-weaving",
      corpus: CORPUS,
    });
    expect(picked.length).toBeGreaterThan(0);
    for (const p of picked) {
      expect(p.vibes).toContain("BOLD_EDITORIAL");
    }
  });

  it("falls back to alphabetic order when nothing matches the vibe", () => {
    // No ref in the corpus claims an invented vibe; the selector returns
    // the deterministic alphabetic head of the corpus so the skill always
    // gets *something* to read.
    const picked = pickDesignRefsForVibe({
      // Force-cast: simulating a stale brief whose vibe enum no longer
      // overlaps with the corpus. Real production input is already
      // schema-validated; this exercises the defensive fallback.
      vibe: "NEVER_HEARD_OF" as AestheticVibe,
      corpus: CORPUS,
      limit: 3,
    });
    expect(picked.map((p) => p.slug)).toEqual(["apple", "cursor", "ferrari"]);
  });

  it("is deterministic across calls with the same input", () => {
    const first = pickDesignRefsForVibe({
      vibe: "VIBRANT",
      niche: "saas",
      corpus: CORPUS,
    });
    const second = pickDesignRefsForVibe({
      vibe: "VIBRANT",
      niche: "saas",
      corpus: CORPUS,
    });
    expect(first.map((r) => r.slug)).toEqual(second.map((r) => r.slug));
  });

  it("clamps `limit: 0` to exactly 1 returned ref", () => {
    const picked = pickDesignRefsForVibe({
      vibe: "MINIMAL",
      corpus: CORPUS,
      limit: 0,
    });
    expect(picked).toHaveLength(1);
  });

  it("clamps a negative `limit` to exactly 1 returned ref", () => {
    const picked = pickDesignRefsForVibe({
      vibe: "MINIMAL",
      corpus: CORPUS,
      limit: -5,
    });
    expect(picked).toHaveLength(1);
  });
});
