/**
 * DURABILITY — every curation decision must survive the reconcile.
 *
 * `isPopular` is a derived column that the whole-corpus reconcile pass
 * (lib/inspiration/auto-popularity-reconcile.ts) rewrites for EVERY row, every
 * day. So every decision an admin makes is one tick away from being silently
 * undone. The other suites test each piece in isolation with its own prisma
 * mock; this one wires the decision functions and the reconcile pass to ONE
 * shared in-memory store and runs them in sequence, which is the only way to
 * catch "the write looked right but the next tick reverted it".
 *
 * Covers, end to end:
 *   approve  -> popular, and STILL popular after a reconcile
 *   reject   -> not popular, and never re-suggested after a reconcile
 *   demote   -> not popular, NOT excluded, and promotable again afterwards
 *   promote from the All-creators hub -> same durable path as approve
 *   a grandfathered row -> survives
 *   an un-grandfathered popular row (a `ref:` placeholder) -> is demoted
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/brand-inspiration", () => ({
  syncInspirationForAssignedCampaign: vi.fn(async () => undefined),
}));

interface Row {
  id: string;
  username: string;
  platform: string;
  source: "ADMIN" | "PLATFORM";
  isPopular: boolean;
  promotedByAdmin: boolean;
  excludedByAdmin: boolean;
  autoActive: boolean;
  maxVideoViews: number;
  popularNicheId: string | null;
  popularCampaignId: string | null;
  popularRank: number;
}

const store = vi.hoisted(() => ({
  rows: new Map<string, Record<string, unknown>>(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreatorVideo: {
      // The reconcile's live MAX(viewCount) groupBy — echo each row's stored
      // value so the reconcile never "corrects" views and the only thing under
      // test is the popularity verdict.
      groupBy: vi.fn(async () =>
        [...store.rows.values()].map((r) => ({
          creatorId: r.id as string,
          _max: { viewCount: r.maxVideoViews as number },
        })),
      ),
    },
    publicCreator: {
      findUnique: vi.fn(async ({ where, select }: any) => {
        const row = store.rows.get(where.id);
        if (!row) return null;
        if (!select) return row;
        const out: Record<string, unknown> = {};
        for (const k of Object.keys(select)) out[k] = (row as any)[k];
        return out;
      }),
      findMany: vi.fn(async () =>
        [...store.rows.values()].map((r) => ({ ...r })),
      ),
      update: vi.fn(async ({ where, data }: any) => {
        const row = store.rows.get(where.id)!;
        Object.assign(row, data);
        return { ...row };
      }),
    },
    niche: { findUnique: vi.fn(async () => ({ id: "n1" })) },
  },
}));

import { setCreatorPopularOverride } from "@/lib/inspiration/popular-creators";
import { reconcileAutoPopularity } from "@/lib/inspiration/auto-popularity-reconcile";
import { POPULAR_REVIEW_QUEUE_WHERE } from "@/lib/inspiration/popular-review-queue";

function seed(id: string, overrides: Partial<Row> = {}): void {
  const row: Row = {
    id,
    username: id,
    platform: "INSTAGRAM",
    source: "ADMIN",
    isPopular: false,
    promotedByAdmin: false,
    excludedByAdmin: false,
    autoActive: true,
    maxVideoViews: 42_195,
    popularNicheId: null,
    popularCampaignId: null,
    popularRank: 0,
    ...overrides,
  };
  store.rows.set(id, row as unknown as Record<string, unknown>);
}

function read(id: string): Row {
  return store.rows.get(id) as unknown as Row;
}

/**
 * Would the review queue offer this creator? Evaluated against the module's
 * REAL where-shape so the queue and these durability claims cannot drift.
 */
function isQueued(id: string): boolean {
  const r = read(id);
  const w = POPULAR_REVIEW_QUEUE_WHERE as any;
  if (r.maxVideoViews < w.maxVideoViews.gte) return false;
  if (r.promotedByAdmin !== w.promotedByAdmin) return false;
  if (r.excludedByAdmin !== w.excludedByAdmin) return false;
  if (r.isPopular !== w.isPopular) return false;
  return (w.OR as Record<string, unknown>[]).some((arm) =>
    Object.entries(arm).every(([k, v]) => (r as any)[k] === v),
  );
}

beforeEach(() => {
  store.rows = new Map();
  vi.clearAllMocks();
});

describe("approve", () => {
  it("puts the creator on the page and a reconcile leaves it there", async () => {
    seed("approved");
    expect(isQueued("approved")).toBe(true);

    await setCreatorPopularOverride({
      creatorId: "approved",
      override: "PROMOTE",
    });
    expect(read("approved").isPopular).toBe(true);
    // Approving is what removes it from the queue — no separate bookkeeping.
    expect(isQueued("approved")).toBe(false);

    const result = await reconcileAutoPopularity();

    expect(read("approved").isPopular).toBe(true);
    expect(result.demoted).toBe(0);
  });

  it("survives a reconcile even with ZERO views (the bar is irrelevant now)", async () => {
    seed("tiny", { maxVideoViews: 0 });

    await setCreatorPopularOverride({ creatorId: "tiny", override: "PROMOTE" });
    await reconcileAutoPopularity();

    expect(read("tiny").isPopular).toBe(true);
  });
});

describe("reject", () => {
  it("removes the creator for good — a reconcile does not bring it back", async () => {
    seed("rejected", { maxVideoViews: 5_000_000 });

    await setCreatorPopularOverride({
      creatorId: "rejected",
      override: "EXCLUDE",
    });
    expect(read("rejected").isPopular).toBe(false);
    expect(read("rejected").excludedByAdmin).toBe(true);
    expect(isQueued("rejected")).toBe(false);

    const result = await reconcileAutoPopularity();

    expect(read("rejected").isPopular).toBe(false);
    expect(result.promoted).toBe(0);
    // And it is STILL not re-suggested after the tick.
    expect(isQueued("rejected")).toBe(false);
  });
});

describe("demote", () => {
  it("is not a removal: no exclusion, still reviewable, still promotable", async () => {
    seed("demoted", { isPopular: true, promotedByAdmin: true });

    await setCreatorPopularOverride({
      creatorId: "demoted",
      override: "DEMOTE",
    });

    expect(read("demoted").isPopular).toBe(false);
    expect(read("demoted").excludedByAdmin).toBe(false);
    // "Not right now" is not "never" — over the bar, it comes back to the queue.
    expect(isQueued("demoted")).toBe(true);
  });

  it("stays demoted through a reconcile, then re-promotes and stays promoted", async () => {
    seed("roundtrip", { isPopular: true, promotedByAdmin: true });

    await setCreatorPopularOverride({
      creatorId: "roundtrip",
      override: "DEMOTE",
    });
    await reconcileAutoPopularity();
    expect(read("roundtrip").isPopular).toBe(false);

    await setCreatorPopularOverride({
      creatorId: "roundtrip",
      override: "PROMOTE",
    });
    await reconcileAutoPopularity();

    expect(read("roundtrip").isPopular).toBe(true);
    expect(read("roundtrip").excludedByAdmin).toBe(false);
  });
});

describe("promote from the All-creators hub", () => {
  // The hub's button POSTs the very same override, which is the point: there
  // is one durable promotion path, not three that have to agree.
  it("uses the same durable path and survives a reconcile", async () => {
    seed("hub", { maxVideoViews: 3, platform: "YOUTUBE" });

    await setCreatorPopularOverride({ creatorId: "hub", override: "PROMOTE" });
    await reconcileAutoPopularity();

    expect(read("hub").isPopular).toBe(true);
    expect(read("hub").promotedByAdmin).toBe(true);
  });
});

describe("grandfathering", () => {
  // What the migration produces: isPopular true AND promotedByAdmin true.
  it("a grandfathered row survives the very next reconcile", async () => {
    seed("grandfathered", {
      isPopular: true,
      promotedByAdmin: true,
      maxVideoViews: 73_068,
    });

    const result = await reconcileAutoPopularity();

    expect(read("grandfathered").isPopular).toBe(true);
    expect(result.demoted).toBe(0);
  });

  // What the migration deliberately SKIPS: `ref:` placeholder handles. They
  // arrive at the reconcile popular-but-unstamped and must fall off, so the
  // branch repairing them is not fighting 33 permanently-popular broken cards.
  it("a ref: placeholder row is NOT grandfathered, so the reconcile demotes it", async () => {
    seed("ref-row", {
      username: "ref:instagram:17841400000000000",
      isPopular: true,
      promotedByAdmin: false,
      maxVideoViews: 73_068,
    });

    const result = await reconcileAutoPopularity();

    expect(read("ref-row").isPopular).toBe(false);
    expect(result.demoted).toBe(1);
    // It is not EXCLUDED though — once its handle is fixed the owner still
    // gets to decide, via the queue.
    expect(read("ref-row").excludedByAdmin).toBe(false);
    expect(isQueued("ref-row")).toBe(true);
  });
});
