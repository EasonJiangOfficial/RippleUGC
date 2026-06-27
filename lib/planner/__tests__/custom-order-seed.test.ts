import { describe, it, expect } from "vitest";
import { buildCustomOrderSeed } from "@/lib/planner/sort-order";

type Phase = "NOT_STARTED" | "FILMING" | "POSTED";

/** Minimal displayed-section shape buildCustomOrderSeed walks. */
function group(
  phase: Phase,
  brands: ReadonlyArray<
    ReadonlyArray<{ id: string; campaignId?: string | null }>
  >,
) {
  return { phase, brandGroups: brands.map((posts) => ({ posts })) };
}

const notPlaceholder = () => false;
const isPlaceholder = (id: string) => id.startsWith("ph-");

/** Reproduce the rendered (custom-mode) order: sortOrder DESC. */
function renderOrder(byId: Map<string, number>, ids: string[]): string[] {
  return [...ids].sort((a, b) => (byId.get(b) ?? 0) - (byId.get(a) ?? 0));
}

describe("buildCustomOrderSeed", () => {
  it("re-stamps a section so sortOrder DESC reproduces the displayed order (no jump)", () => {
    // Displayed (date-sorted) order: c, a, b.
    const displayed = [
      group("FILMING", [
        [
          { id: "c", campaignId: "k1" },
          { id: "a", campaignId: "k1" },
          { id: "b", campaignId: "k1" },
        ],
      ]),
    ];
    const { byId, sections } = buildCustomOrderSeed(displayed, notPlaceholder);

    // Every row got a value; DESC sort === the on-screen order.
    expect(renderOrder(byId, ["a", "b", "c"])).toEqual(["c", "a", "b"]);
    // Values strictly descending in display order, and all distinct.
    expect(byId.get("c")!).toBeGreaterThan(byId.get("a")!);
    expect(byId.get("a")!).toBeGreaterThan(byId.get("b")!);
    expect(new Set(byId.values()).size).toBe(3);
    // One section batch to persist, carrying the phase + campaign.
    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({ phase: "FILMING", campaignId: "k1" });
    expect(sections[0].rows.map((r) => r.id)).toEqual(["c", "a", "b"]);
  });

  it("buckets per (phase, campaignId) — never mixes campaigns or phases", () => {
    const displayed = [
      group("FILMING", [
        [
          { id: "a", campaignId: "k1" },
          { id: "b", campaignId: "k1" },
        ],
        [
          { id: "x", campaignId: "k2" },
          { id: "y", campaignId: "k2" },
        ],
      ]),
      group("POSTED", [
        [
          { id: "p", campaignId: "k1" },
          { id: "q", campaignId: "k1" },
        ],
      ]),
    ];
    const { sections } = buildCustomOrderSeed(displayed, notPlaceholder);
    expect(sections).toHaveLength(3);
    const keys = sections.map((s) => `${s.phase}|${s.campaignId}`).sort();
    expect(keys).toEqual(["FILMING|k1", "FILMING|k2", "POSTED|k1"]);
  });

  it("keeps the uncategorised (null campaign) bucket separate", () => {
    const displayed = [
      group("NOT_STARTED", [
        [
          { id: "a", campaignId: "k1" },
          { id: "b", campaignId: "k1" },
          { id: "u1", campaignId: null },
          { id: "u2" }, // undefined campaignId → null bucket
        ],
      ]),
    ];
    const { sections } = buildCustomOrderSeed(displayed, notPlaceholder);
    const byKey = new Map(sections.map((s) => [`${s.campaignId}`, s]));
    expect(byKey.get("k1")!.rows.map((r) => r.id)).toEqual(["a", "b"]);
    expect(byKey.get("null")!.rows.map((r) => r.id)).toEqual(["u1", "u2"]);
  });

  it("skips placeholder rows (they never get a sortOrder)", () => {
    const displayed = [
      group("FILMING", [
        [
          { id: "a", campaignId: "k1" },
          { id: "ph-1", campaignId: "k1" },
          { id: "b", campaignId: "k1" },
        ],
      ]),
    ];
    const { byId, sections } = buildCustomOrderSeed(displayed, isPlaceholder);
    expect(byId.has("ph-1")).toBe(false);
    expect(sections[0].rows.map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("skips sections with fewer than 2 real rows (nothing to order)", () => {
    const displayed = [
      group("FILMING", [[{ id: "solo", campaignId: "k1" }]]),
      group("POSTED", [
        [
          { id: "ph-x", campaignId: "k2" }, // placeholder → only 1 real row left
          { id: "real", campaignId: "k2" },
        ],
      ]),
    ];
    const { byId, sections } = buildCustomOrderSeed(displayed, isPlaceholder);
    expect(sections).toHaveLength(0);
    expect(byId.size).toBe(0);
  });

  it("returns an empty seed for an empty display (no-op switch)", () => {
    const { byId, sections } = buildCustomOrderSeed([], notPlaceholder);
    expect(byId.size).toBe(0);
    expect(sections).toHaveLength(0);
  });

  it("produces unique, server-valid sortOrders (>=1, no duplicates) for a large section", () => {
    const posts = Array.from({ length: 50 }, (_, i) => ({
      id: `n${i}`,
      campaignId: "k1",
    }));
    const displayed = [group("FILMING", [posts])];
    const { byId, sections } = buildCustomOrderSeed(displayed, notPlaceholder);
    const values = [...byId.values()];
    expect(values).toHaveLength(50);
    expect(new Set(values).size).toBe(50); // all unique (rebalance rejects dups)
    expect(Math.min(...values)).toBeGreaterThanOrEqual(1);
    // DESC sort reproduces the original display order exactly.
    expect(renderOrder(byId, posts.map((p) => p.id))).toEqual(
      posts.map((p) => p.id),
    );
    expect(sections[0].rows.map((r) => r.id)).toEqual(posts.map((p) => p.id));
  });
});
