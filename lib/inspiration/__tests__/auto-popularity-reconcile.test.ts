/**
 * Tests for the DB-only popularity reconcile pass
 * (lib/inspiration/auto-popularity-reconcile.ts).
 *
 * This pass is what ACTUALLY promotes the admin-curated "External creators"
 * corpus after the 2026-07-26 ruling, and what self-heals the `maxVideoViews`
 * drift that worker/popular-creator-metric-refresh.ts leaves behind. Both
 * jobs are covered here, plus the two things that must NOT happen: a manual
 * promotion being reverted, and a churned PLATFORM row being resurrected.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface Row {
  id: string;
  username: string;
  source: "ADMIN" | "PLATFORM";
  isPopular: boolean;
  promotedByAdmin: boolean;
  excludedByAdmin: boolean;
  autoActive: boolean;
  maxVideoViews: number;
}

const store = vi.hoisted(() => ({
  creators: [] as Row[],
  /** creatorId → live MAX(viewCount), as the groupBy would return it. */
  videoMax: new Map<string, number>(),
  updates: [] as Array<{ id: string; data: Record<string, unknown> }>,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreatorVideo: {
      groupBy: vi.fn(async () =>
        [...store.videoMax.entries()].map(([creatorId, viewCount]) => ({
          creatorId,
          _max: { viewCount },
        })),
      ),
    },
    publicCreator: {
      findMany: vi.fn(async () => store.creators.map((c) => ({ ...c }))),
      update: vi.fn(async ({ where, data }: any) => {
        store.updates.push({ id: where.id, data });
        const row = store.creators.find((c) => c.id === where.id)!;
        Object.assign(row, data);
        return row;
      }),
    },
  },
}));

import { reconcileAutoPopularity } from "@/lib/inspiration/auto-popularity-reconcile";

function row(overrides: Partial<Row> & { id: string }): Row {
  return {
    username: `user-${overrides.id}`,
    source: "ADMIN",
    isPopular: false,
    promotedByAdmin: false,
    excludedByAdmin: false,
    autoActive: true,
    maxVideoViews: 0,
    ...overrides,
  };
}

function updateFor(id: string): Record<string, unknown> | undefined {
  return store.updates.find((u) => u.id === id)?.data;
}

beforeEach(() => {
  store.creators = [];
  store.videoMax = new Map();
  store.updates = [];
  vi.clearAllMocks();
});

describe("reconcileAutoPopularity — external-creator promotion", () => {
  // The reported bug, verbatim from production: @aahir_hacks, source ADMIN,
  // best video 42,195 views, isPopular false.
  it("promotes an ADMIN creator whose best video is over the bar", async () => {
    store.creators = [row({ id: "aahir", source: "ADMIN", maxVideoViews: 42_195 })];
    store.videoMax.set("aahir", 42_195);

    const result = await reconcileAutoPopularity();

    expect(updateFor("aahir")).toMatchObject({ isPopular: true });
    expect(result.promoted).toBe(1);
    expect(result.demoted).toBe(0);
  });

  it("leaves an ADMIN creator under the bar alone", async () => {
    store.creators = [row({ id: "small", source: "ADMIN", maxVideoViews: 1_989 })];
    store.videoMax.set("small", 1_989);

    const result = await reconcileAutoPopularity();

    expect(updateFor("small")).toBeUndefined();
    expect(result.updated).toBe(0);
    expect(result.scanned).toBe(1);
  });

  it("promotes a PLATFORM creator over the bar too (unchanged behaviour)", async () => {
    store.creators = [row({ id: "plat", source: "PLATFORM", maxVideoViews: 10_000 })];
    store.videoMax.set("plat", 10_000);

    await reconcileAutoPopularity();

    expect(updateFor("plat")).toMatchObject({ isPopular: true });
  });
});

describe("reconcileAutoPopularity — maxVideoViews drift repair", () => {
  // The metric-refresh worker raises PublicCreatorVideo.viewCount without
  // ever recomputing the denormalized parent. Production probe 2026-07-26:
  // @solvewithossy stored 39,597 while its live MAX was 41,468.
  it("rewrites a stale maxVideoViews from the live MAX(viewCount)", async () => {
    store.creators = [
      row({ id: "ossy", source: "ADMIN", isPopular: true, maxVideoViews: 39_597 }),
    ];
    store.videoMax.set("ossy", 41_468);

    const result = await reconcileAutoPopularity();

    expect(updateFor("ossy")).toMatchObject({ maxVideoViews: 41_468 });
    expect(result.viewsCorrected).toBe(1);
    // Views moved but the popularity verdict didn't — not a promotion.
    expect(result.promoted).toBe(0);
  });

  // The compound case: drift that HID a qualifying creator. 34 production rows
  // were in exactly this state — stored under the bar, live max over it.
  it("promotes a creator whose STORED views were under the bar but live views are over", async () => {
    store.creators = [
      row({ id: "hidden", source: "ADMIN", isPopular: false, maxVideoViews: 8_000 }),
    ];
    store.videoMax.set("hidden", 25_000);

    const result = await reconcileAutoPopularity();

    expect(updateFor("hidden")).toMatchObject({
      maxVideoViews: 25_000,
      isPopular: true,
    });
    expect(result.viewsCorrected).toBe(1);
    expect(result.promoted).toBe(1);
    expect(result.updated).toBe(1); // one row, one write — not double-counted
  });

  it("treats a creator with no video rows as 0 views", async () => {
    store.creators = [
      row({ id: "empty", source: "ADMIN", isPopular: true, maxVideoViews: 50_000 }),
    ];
    // deliberately absent from videoMax

    await reconcileAutoPopularity();

    expect(updateFor("empty")).toMatchObject({ maxVideoViews: 0, isPopular: false });
  });
});

describe("reconcileAutoPopularity — overrides are respected", () => {
  // THE DURABILITY REQUIREMENT, at the reconcile layer. The pass rewrites
  // isPopular for every row in the corpus, so it is the single most likely
  // thing to silently undo a manual promotion.
  it("does NOT revert a manual promotion on a creator far below the bar", async () => {
    store.creators = [
      row({
        id: "manual",
        source: "ADMIN",
        isPopular: true,
        promotedByAdmin: true,
        maxVideoViews: 12,
      }),
    ];
    store.videoMax.set("manual", 12);

    const result = await reconcileAutoPopularity();

    expect(updateFor("manual")).toBeUndefined();
    expect(result.demoted).toBe(0);
    expect(result.updated).toBe(0);
  });

  it("re-promotes a manually-promoted row that something else had flipped false", async () => {
    store.creators = [
      row({
        id: "manual2",
        source: "PLATFORM",
        isPopular: false,
        promotedByAdmin: true,
        maxVideoViews: 0,
      }),
    ];

    await reconcileAutoPopularity();

    expect(updateFor("manual2")).toMatchObject({ isPopular: true });
  });

  it("does NOT resurrect an admin-excluded creator, even far over the bar", async () => {
    store.creators = [
      row({
        id: "excluded",
        source: "ADMIN",
        isPopular: false,
        excludedByAdmin: true,
        maxVideoViews: 999_999,
      }),
    ];
    store.videoMax.set("excluded", 999_999);

    const result = await reconcileAutoPopularity();

    expect(updateFor("excluded")).toBeUndefined();
    expect(result.promoted).toBe(0);
  });

  // A churned row is invisible to every scrape-selection predicate, so the
  // derivation never used to run on one. This pass sweeps EVERY row, so the
  // autoActive guard has to hold here specifically.
  it("does NOT resurrect a churned PLATFORM row whose backing account is gone", async () => {
    store.creators = [
      row({
        id: "churned",
        source: "PLATFORM",
        isPopular: false,
        autoActive: false,
        maxVideoViews: 500_000,
      }),
    ];
    store.videoMax.set("churned", 500_000);

    const result = await reconcileAutoPopularity();

    expect(updateFor("churned")).toBeUndefined();
    expect(result.promoted).toBe(0);
  });

  it("demotes a formerly-popular row that has fallen under the bar with no override", async () => {
    store.creators = [
      row({ id: "faded", source: "PLATFORM", isPopular: true, maxVideoViews: 50 }),
    ];
    store.videoMax.set("faded", 50);

    const result = await reconcileAutoPopularity();

    expect(updateFor("faded")).toMatchObject({ isPopular: false });
    expect(result.demoted).toBe(1);
  });

  // The self-heal mechanism for the 33 live production rows this fix targets:
  // this pass is what ACTUALLY flips isPopular back to false for a `ref:`
  // stub that auto-promoted itself before the rung-0 guard existed.
  it("demotes a ref: placeholder stub whose one video is over the bar, WITHOUT stamping excludedByAdmin (structural guard, not an admin action)", async () => {
    store.creators = [
      row({
        id: "stub",
        username: "ref:instagram:3917425314200894411",
        source: "ADMIN",
        isPopular: true,
        maxVideoViews: 500_000,
      }),
    ];
    store.videoMax.set("stub", 500_000);

    const result = await reconcileAutoPopularity();

    const written = updateFor("stub");
    expect(written).toMatchObject({ isPopular: false });
    // Only the two derived columns are ever written by this pass — asserting
    // the exact key set additionally pins that excludedByAdmin/promotedByAdmin
    // are never touched (a semantic lie / unrelated field respectively).
    expect(Object.keys(written!).sort()).toEqual(["isPopular", "maxVideoViews"]);
    expect(result.demoted).toBe(1);
  });
});

describe("reconcileAutoPopularity — cost and idempotency", () => {
  it("writes nothing on a second pass (converged state)", async () => {
    store.creators = [
      row({ id: "a", source: "ADMIN", maxVideoViews: 42_195 }),
      row({ id: "b", source: "ADMIN", isPopular: true, maxVideoViews: 11_000 }),
    ];
    store.videoMax.set("a", 42_195);
    store.videoMax.set("b", 11_000);

    const first = await reconcileAutoPopularity();
    expect(first.updated).toBe(1); // only "a" flips

    store.updates = [];
    const second = await reconcileAutoPopularity();
    expect(second.updated).toBe(0);
    expect(store.updates).toHaveLength(0);
  });

  it("uses exactly two reads regardless of corpus size — no per-creator aggregate", async () => {
    const { prisma } = await import("@/lib/prisma");
    store.creators = Array.from({ length: 50 }, (_, i) =>
      row({ id: `c${i}`, source: "ADMIN", maxVideoViews: 100 }),
    );
    for (let i = 0; i < 50; i++) store.videoMax.set(`c${i}`, 100);

    await reconcileAutoPopularity();

    expect(prisma.publicCreatorVideo.groupBy).toHaveBeenCalledTimes(1);
    expect(prisma.publicCreator.findMany).toHaveBeenCalledTimes(1);
    // Nothing changed, so no writes either.
    expect(prisma.publicCreator.update).not.toHaveBeenCalled();
  });
});
