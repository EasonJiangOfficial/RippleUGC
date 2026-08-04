/**
 * Flat-view drag order: DURABILITY + GLOBAL CONSISTENCY.
 *
 * `buildFlatCustomOrderSeed` already lays down one global descending run at
 * drag-START, so the flat display is reproduced exactly. Two defects survived
 * that fix, and both are about what happens AFTERWARDS:
 *
 *   D1 — a row alone in its (phase, campaign) was dropped from the persistence
 *        batches (`rows.length >= 2`), because the rebalance endpoint rejected
 *        batches of fewer than 2 ids. Its new rank therefore lived only in
 *        client state, and the next /api/posts poll (15s) snapped it back to
 *        its stale server `sortOrder` — a visible jump to an arbitrary slot.
 *
 *   D2 — a drop whose midpoint math returned `needsRebalance` re-stamped ONE
 *        section with `(n-i)*REBALANCE_STEP`. That is per-section arithmetic,
 *        so it handed that section the exact rank set every other section
 *        already had; the global `sortOrder DESC` sort then tied and
 *        interleaved, re-scrambling the list a beat after the drop landed.
 *
 * These tests model the real pipeline: build a plan, persist it the way the
 * endpoint would, then re-sort with `sortPostsForMode(..., "custom")` — which
 * IS what renders the flat list — and check the user still sees what they saw.
 */
import { describe, it, expect } from "vitest";
import {
  buildCustomOrderSeed,
  buildFlatCustomOrderSeed,
  buildFlatDropRebalancePlan,
  rebalanceSortOrders,
  type CustomOrderSeed,
} from "@/lib/planner/sort-order";
import { sortPostsForMode } from "@/lib/planner/post-sort";

type Phase = "NOT_STARTED" | "FILMING";

interface Row {
  id: string;
  phase: Phase;
  campaignId: string | null;
  scheduledAt: string;
  sortOrder: number;
}

function row(
  id: string,
  campaignId: string | null,
  sortOrder: number,
  phase: Phase = "FILMING",
): Row {
  // Distinct scheduledAt per row so nothing depends on an incidental tiebreak.
  const day = String(10 + id.length + id.charCodeAt(0) - 65).slice(-2);
  return {
    id,
    phase,
    campaignId,
    scheduledAt: `2026-08-${day}T09:00:00.000Z`,
    sortOrder,
  };
}

/** The flat display feeds the seed as ONE phase group in on-screen order. */
function displayedFlat(order: readonly Row[]) {
  return [
    {
      phase: order[0].phase,
      brandGroups: [
        { posts: order.map((r) => ({ id: r.id, campaignId: r.campaignId })) },
      ],
    },
  ];
}

/**
 * Apply a plan's `sections` the way POST /api/posts/rebalance-sort-order
 * would, and assert the batches are ones the endpoint would actually accept:
 * non-empty, and every id genuinely inside the claimed (phase, campaign).
 *
 * Rows whose section was never submitted keep their server value — which is
 * precisely how D1 manifested.
 */
function persistViaEndpoint(server: Row[], plan: CustomOrderSeed<Phase>): void {
  for (const section of plan.sections) {
    expect(section.rows.length).toBeGreaterThanOrEqual(1);
    for (const r of section.rows) {
      const target = server.find((x) => x.id === r.id);
      expect(target, `submitted id ${r.id} must exist`).toBeDefined();
      // Same-section invariant — the endpoint 403s anything else.
      expect(target!.phase).toBe(section.phase);
      expect(target!.campaignId).toBe(section.campaignId);
      target!.sortOrder = r.sortOrder;
    }
  }
}

/** What the flat planner renders after a poll returns `server`. */
function flatOrder(server: readonly Row[]): string[] {
  return sortPostsForMode(server, "custom").map((r) => r.id);
}

describe("D1 — a row alone in its campaign must survive the poll", () => {
  it("persists the lone row, so a poll returning the server's rows keeps its slot", () => {
    // The lone row's stale server rank is huge: if it is not re-stamped, the
    // poll flings it to the top of the flat list.
    const server: Row[] = [
      row("A2", "A", 5),
      row("SOLO", "C", 999_999),
      row("A1", "A", 7),
    ];
    const onScreen = ["A2", "SOLO", "A1"];
    const displayed = displayedFlat(
      onScreen.map((id) => server.find((r) => r.id === id)!),
    );

    const plan = buildFlatCustomOrderSeed<Phase>(displayed, () => false);

    // The lone row is in a batch, not just in client `byId`.
    expect(plan.byId.has("SOLO")).toBe(true);
    expect(
      plan.sections.some((s) => s.rows.some((r) => r.id === "SOLO")),
      "the lone row's section must be submitted for persistence",
    ).toBe(true);

    persistViaEndpoint(server, plan);

    // 15s /api/posts poll — client state is replaced by the server's rows.
    expect(flatOrder(server)).toEqual(onScreen);
  });

  it("a single-row batch is still a well-formed section batch", () => {
    const server: Row[] = [row("SOLO", "C", 999_999), row("A1", "A", 7)];
    const onScreen = ["SOLO", "A1"];
    const plan = buildFlatCustomOrderSeed<Phase>(
      displayedFlat(onScreen.map((id) => server.find((r) => r.id === id)!)),
      () => false,
    );

    // Two campaigns → two sections, each with exactly one row. Both are real
    // batches: non-empty, single-section, and globally distinct ranks.
    expect(plan.sections).toHaveLength(2);
    for (const s of plan.sections) expect(s.rows).toHaveLength(1);
    const ranks = plan.sections.flatMap((s) => s.rows.map((r) => r.sortOrder));
    expect(new Set(ranks).size).toBe(ranks.length);

    persistViaEndpoint(server, plan);
    expect(flatOrder(server)).toEqual(onScreen);
  });
});

describe("D2 — a rebalancing drop in the flat view stays globally consistent", () => {
  // Post-seed state: one global descending run across three campaigns.
  const base: Row[] = [
    row("A3", "A", 60_000),
    row("B2", "B", 50_000),
    row("A2", "A", 40_000),
    row("B1", "B", 30_000),
    row("A1", "A", 20_000),
    row("C1", "C", 10_000),
  ];

  function withDrop(draggedId: string, optimistic: number): Row[] {
    return base.map((r) =>
      r.id === draggedId ? { ...r, sortOrder: optimistic } : { ...r },
    );
  }

  it("keeps the global order the user sees, with no ties across campaigns", () => {
    // The user drags A1 to the very top (drops it ON A3 = insert above in a
    // DESC list). The midpoint collapsed, so the optimistic write duplicated
    // A3's rank — exactly the `gap<=1` case that makes sortOrder order
    // ambiguous and forces the plan to reconstruct INTENT order instead.
    const server = withDrop("A1", 60_000);

    const plan = buildFlatDropRebalancePlan(server, "A1", "A3");
    persistViaEndpoint(server, plan);

    expect(flatOrder(server)).toEqual(["A1", "A3", "B2", "A2", "B1", "C1"]);

    // Global uniqueness — the whole point. A single duplicate rank anywhere is
    // an interleave waiting to happen on the next render.
    const ranks = server.map((r) => r.sortOrder);
    expect(new Set(ranks).size).toBe(ranks.length);

    // And specifically: no two DIFFERENT campaigns share a rank.
    const byRank = new Map<number, string | null>();
    for (const r of server) {
      expect(byRank.has(r.sortOrder)).toBe(false);
      byRank.set(r.sortOrder, r.campaignId);
    }
  });

  it("a mid-list drop lands exactly where it was dropped", () => {
    // Drag C1 (bottom, alone in its campaign) onto B1.
    const server = withDrop("C1", 30_000);
    const plan = buildFlatDropRebalancePlan(server, "C1", "B1");
    persistViaEndpoint(server, plan);

    expect(flatOrder(server)).toEqual(["A3", "B2", "A2", "C1", "B1", "A1"]);
    const ranks = server.map((r) => r.sortOrder);
    expect(new Set(ranks).size).toBe(ranks.length);
  });

  it("hands every affected section a batch that is descending within itself", () => {
    const server = withDrop("A1", 60_000);
    const plan = buildFlatDropRebalancePlan(server, "A1", "A3");

    // A globally descending run is descending in every subset — which is what
    // lets the per-section endpoint persist a GLOBAL rebalance unchanged.
    expect(plan.sections.length).toBeGreaterThan(1);
    for (const s of plan.sections) {
      const ranks = s.rows.map((r) => r.sortOrder);
      for (let i = 1; i < ranks.length; i++) {
        expect(ranks[i]).toBeLessThan(ranks[i - 1]);
      }
      // Same-section invariant holds for every batch.
      for (const r of s.rows) {
        const src = server.find((x) => x.id === r.id)!;
        expect(src.phase).toBe(s.phase);
        expect(src.campaignId).toBe(s.campaignId);
      }
    }
  });

  it("covers EVERY live row, so no batch is a partial section (the endpoint 409s those)", () => {
    const server = withDrop("A1", 60_000);
    const plan = buildFlatDropRebalancePlan(server, "A1", "A3");
    const submitted = plan.sections.flatMap((s) => s.rows.map((r) => r.id));
    expect(new Set(submitted)).toEqual(new Set(server.map((r) => r.id)));
  });

  it("DOCUMENTS the per-section stamp this path must not use", () => {
    // Not a style assertion — this is the collision that caused D2, kept so a
    // later 'simplify' can't quietly route the flat path back through
    // rebalanceSortOrders(sectionRows).
    const sectionA = rebalanceSortOrders(
      ["A3", "A2", "A1"].map((id) => ({ id, sortOrder: 0 })),
    );
    const sectionB = rebalanceSortOrders(
      ["B2", "B1"].map((id) => ({ id, sortOrder: 0 })),
    );
    // Every section's ranks are drawn from the SAME ladder (…, 20000, 10000),
    // so any two sections overlap — here on both of B's values.
    const ranksA = new Set(sectionA.map((r) => r.sortOrder));
    const collisions = sectionB.filter((r) => ranksA.has(r.sortOrder));
    expect(collisions.map((r) => r.id)).toEqual(["B2", "B1"]);
  });

  it("returns an empty plan when the dragged row is not in the live list", () => {
    const plan = buildFlatDropRebalancePlan(base, "ghost", "A3");
    expect(plan.byId.size).toBe(0);
    expect(plan.sections).toHaveLength(0);
  });
});

describe("regression guard — the GROUPED view is untouched", () => {
  const displayed = [
    {
      phase: "FILMING" as Phase,
      brandGroups: [
        {
          posts: [
            { id: "A3", campaignId: "A" },
            { id: "A2", campaignId: "A" },
            { id: "A1", campaignId: "A" },
          ],
        },
        {
          posts: [
            { id: "B2", campaignId: "B" },
            { id: "B1", campaignId: "B" },
          ],
        },
        { posts: [{ id: "SOLO", campaignId: "C" }] },
      ],
    },
  ];

  it("still stamps each section independently, starting from (n)*STEP", () => {
    const { byId } = buildCustomOrderSeed(displayed, () => false);
    expect(byId.get("A3")).toBe(30_000);
    expect(byId.get("A2")).toBe(20_000);
    expect(byId.get("A1")).toBe(10_000);
    expect(byId.get("B2")).toBe(20_000);
    expect(byId.get("B1")).toBe(10_000);
    // Sections are compared only WITHIN themselves when grouped, so the
    // cross-section collision is fine here and must stay.
    expect(byId.get("A2")).toBe(byId.get("B2"));
  });

  it("still skips a lone row — grouped, its rank is unobservable", () => {
    const { byId, sections } = buildCustomOrderSeed(displayed, () => false);
    expect(byId.has("SOLO")).toBe(false);
    expect(sections.every((s) => s.rows.length >= 2)).toBe(true);
    expect(sections.map((s) => s.campaignId).sort()).toEqual(["A", "B"]);
  });

  it("still refuses to re-stamp placeholder rows", () => {
    const { byId } = buildCustomOrderSeed(displayed, (id) => id === "A2");
    expect(byId.has("A2")).toBe(false);
    expect(byId.get("A3")).toBe(20_000);
    expect(byId.get("A1")).toBe(10_000);
  });

  it("rebalanceSortOrders itself is unchanged — the grouped drop path relies on it", () => {
    const out = rebalanceSortOrders([
      { id: "x", sortOrder: 3 },
      { id: "y", sortOrder: 2 },
      { id: "z", sortOrder: 1 },
    ]);
    expect(out).toEqual([
      { id: "x", sortOrder: 30_000 },
      { id: "y", sortOrder: 20_000 },
      { id: "z", sortOrder: 10_000 },
    ]);
  });
});
