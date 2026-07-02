/**
 * Unit tests for the campaign name-similarity lib (Phase 1b) — pure, node
 * env, no React/Prisma.
 */
import { describe, it, expect } from "vitest";
import {
  normalizeName,
  nameSimilarity,
  clusterBySimilarName,
  NAME_CLUSTER_THRESHOLD,
} from "@/lib/campaign/name-match";

describe("normalizeName", () => {
  it("lowercases, strips punctuation, collapses whitespace", () => {
    expect(normalizeName("  Glow   Skincare!! ")).toBe("glow skincare");
    expect(normalizeName("GLOW-SKINCARE")).toBe("glow skincare");
  });
});

describe("nameSimilarity", () => {
  it("spacing/punctuation/case variants are exact matches", () => {
    expect(nameSimilarity("Glow Skincare", "glow  skincare!")).toBe(1);
  });
  it("an extra token still scores high", () => {
    expect(nameSimilarity("Glow Skincare UGC", "Glow Skincare")).toBeCloseTo(2 / 3);
  });
  it("unrelated names score low", () => {
    expect(nameSimilarity("Glow Skincare", "Protein Powder Co")).toBe(0);
  });
  it("empty/punctuation-only names never match", () => {
    expect(nameSimilarity("!!!", "Glow")).toBe(0);
  });
});

describe("clusterBySimilarName", () => {
  it("groups the owner's scenario: same campaign, slightly different spellings", () => {
    const items = [
      { id: "a", name: "Glow Skincare" },
      { id: "b", name: "glow skincare " },
      { id: "c", name: "Glow-Skincare" },
      { id: "d", name: "Protein Powder Co" },
      { id: "e", name: "Protein Powder" },
    ];
    const clusters = clusterBySimilarName(items, NAME_CLUSTER_THRESHOLD);
    expect(clusters).toHaveLength(2);
    const glow = clusters.find((c) => c.some((i) => i.id === "a"))!;
    expect(glow.map((i) => i.id).sort()).toEqual(["a", "b", "c"]);
    const protein = clusters.find((c) => c.some((i) => i.id === "d"))!;
    expect(protein.map((i) => i.id).sort()).toEqual(["d", "e"]);
  });

  it("drops singletons — they aren't group candidates", () => {
    const clusters = clusterBySimilarName([
      { id: "x", name: "Solo Campaign" },
      { id: "y", name: "Different Thing" },
    ]);
    expect(clusters).toHaveLength(0);
  });
});
