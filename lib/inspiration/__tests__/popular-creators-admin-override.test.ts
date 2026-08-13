/**
 * Tests for the admin-override stamps on PublicCreator rows.
 *
 * Original scope (owner ruling 2026-07-23): the NEGATIVE arm on
 * PLATFORM-sourced (connected-account auto-joined) rows — "admin can still
 * un-popular an auto row... don't resurrect a row an admin removed."
 *
 * Widened 2026-07-26 on two owner rulings:
 *   - The exclusion stamp is source-agnostic. The "does NOT stamp for ADMIN
 *     rows" assertion this file used to carry is INVERTED below.
 *   - `promotedByAdmin` is the POSITIVE arm (the promote button). Every write
 *     path keeps the two mutually exclusive, which is what the round-trip
 *     tests at the bottom pin.
 *
 * Rewritten again LATER on 2026-07-26, when the owner reversed the
 * auto-promotion ruling entirely ("dont auto put creators with over 10k views
 * per vid as a popular creator"). The `AUTO` override — "hand this row back to
 * the view threshold" — became meaningless and was replaced by `DEMOTE`. See
 * the block comment above the DEMOTE cases for exactly which assertions
 * changed and why that is an inversion, not a weakening.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/brand-inspiration", () => ({
  syncInspirationForAssignedCampaign: vi.fn(async () => undefined),
}));

interface Row {
  id: string;
  source: "ADMIN" | "PLATFORM";
  excludedByAdmin: boolean;
  promotedByAdmin: boolean;
  isPopular: boolean;
  autoActive: boolean;
  maxVideoViews: number;
}

const store = vi.hoisted(() => ({
  creators: new Map<string, Record<string, unknown>>(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: vi.fn(async ({ where, select }: any) => {
        const row = store.creators.get(where.id);
        if (!row) return null;
        if (select) {
          const out: Record<string, unknown> = {};
          for (const k of Object.keys(select)) out[k] = (row as any)[k];
          return out;
        }
        return row;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const row = store.creators.get(where.id)!;
        Object.assign(row, data);
        return { username: "u", platform: "INSTAGRAM", ...row };
      }),
    },
    niche: { findUnique: vi.fn(async () => ({ id: "n1" })) },
  },
}));

import {
  removeCreatorFromInspiration,
  setCreatorPopular,
  setCreatorPopularOverride,
} from "@/lib/inspiration/popular-creators";

function seed(id: string, overrides: Partial<Row> = {}): Row {
  const row: Row = {
    id,
    source: "PLATFORM",
    excludedByAdmin: false,
    promotedByAdmin: false,
    isPopular: false,
    autoActive: true,
    maxVideoViews: 0,
    ...overrides,
  };
  store.creators.set(id, row as unknown as Record<string, unknown>);
  return row;
}

function read(id: string): Row {
  return store.creators.get(id) as unknown as Row;
}

beforeEach(() => {
  store.creators = new Map();
});

describe("removeCreatorFromInspiration — admin override", () => {
  it("stamps excludedByAdmin: true when removing a PLATFORM (auto-sourced) row", async () => {
    seed("pc-1", { source: "PLATFORM", isPopular: true });

    await removeCreatorFromInspiration({ creatorId: "pc-1" });

    expect(read("pc-1").excludedByAdmin).toBe(true);
  });

  // INVERTED 2026-07-26 — see this file's header. ADMIN rows now auto-promote
  // at the same bar, so their removals need the same durable stamp.
  it("ALSO stamps excludedByAdmin when removing an ADMIN-curated row", async () => {
    seed("pc-2", { source: "ADMIN", isPopular: true, maxVideoViews: 42_195 });

    await removeCreatorFromInspiration({ creatorId: "pc-2" });

    expect(read("pc-2").excludedByAdmin).toBe(true);
  });

  it("clears a prior manual promotion (the two override arms stay exclusive)", async () => {
    seed("pc-3", { source: "ADMIN", isPopular: true, promotedByAdmin: true });

    await removeCreatorFromInspiration({ creatorId: "pc-3" });

    expect(read("pc-3").promotedByAdmin).toBe(false);
    expect(read("pc-3").excludedByAdmin).toBe(true);
  });
});

describe("setCreatorPopular — admin override", () => {
  it("isPopular:false stamps excludedByAdmin on a PLATFORM row (mirrors removeCreatorFromInspiration)", async () => {
    seed("pc-4", { source: "PLATFORM" });

    await setCreatorPopular({ creatorId: "pc-4", isPopular: false });

    expect(read("pc-4").excludedByAdmin).toBe(true);
  });

  it("isPopular:false stamps excludedByAdmin on an ADMIN row too", async () => {
    seed("pc-5", { source: "ADMIN" });

    await setCreatorPopular({ creatorId: "pc-5", isPopular: false });

    expect(read("pc-5").excludedByAdmin).toBe(true);
  });

  it("isPopular:true clears a prior exclusion — an explicit admin re-include wins", async () => {
    seed("pc-6", { source: "PLATFORM", excludedByAdmin: true });

    await setCreatorPopular({
      creatorId: "pc-6",
      isPopular: true,
      popularNicheId: "n1",
    });

    expect(read("pc-6").excludedByAdmin).toBe(false);
  });

  // The checkbox HAS to record a manual promotion now. Before the bar was
  // widened to ADMIN rows, ticking a 500-view external creator popular simply
  // stuck; now an unstamped tick would be demoted by the next reconcile.
  it("isPopular:true stamps promotedByAdmin so a sub-threshold tick is durable", async () => {
    seed("pc-7", { source: "ADMIN", maxVideoViews: 500 });

    await setCreatorPopular({
      creatorId: "pc-7",
      isPopular: true,
      popularNicheId: "n1",
    });

    expect(read("pc-7").promotedByAdmin).toBe(true);
    expect(read("pc-7").excludedByAdmin).toBe(false);
  });
});

describe("setCreatorPopularOverride — promote / demote / remove", () => {
  it("PROMOTE sets isPopular and promotedByAdmin regardless of view count", async () => {
    seed("pc-8", { source: "ADMIN", maxVideoViews: 12 });

    const result = await setCreatorPopularOverride({
      creatorId: "pc-8",
      override: "PROMOTE",
    });

    expect(read("pc-8").isPopular).toBe(true);
    expect(read("pc-8").promotedByAdmin).toBe(true);
    expect(read("pc-8").excludedByAdmin).toBe(false);
    expect(result.isPopular).toBe(true);
  });

  it("PROMOTE clears a prior exclusion", async () => {
    seed("pc-9", { source: "PLATFORM", excludedByAdmin: true });

    await setCreatorPopularOverride({ creatorId: "pc-9", override: "PROMOTE" });

    expect(read("pc-9").excludedByAdmin).toBe(false);
    expect(read("pc-9").promotedByAdmin).toBe(true);
  });

  it("PROMOTE on a churned PLATFORM row keeps the stamp but does NOT go live", async () => {
    seed("pc-9b", { source: "PLATFORM", autoActive: false, maxVideoViews: 0 });

    const result = await setCreatorPopularOverride({
      creatorId: "pc-9b",
      override: "PROMOTE",
    });

    // The stamp persists so the creator returns by itself on reconnect...
    expect(read("pc-9b").promotedByAdmin).toBe(true);
    // ...but the response must not claim it is on the page, because it isn't.
    expect(read("pc-9b").isPopular).toBe(false);
    expect(result.isPopular).toBe(false);
  });

  it("EXCLUDE clears isPopular, the promotion, and the niche/campaign/rank state", async () => {
    seed("pc-10", {
      source: "ADMIN",
      isPopular: true,
      promotedByAdmin: true,
      maxVideoViews: 999_999,
    });

    await setCreatorPopularOverride({ creatorId: "pc-10", override: "EXCLUDE" });

    const row = store.creators.get("pc-10")!;
    expect(row.isPopular).toBe(false);
    expect(row.excludedByAdmin).toBe(true);
    expect(row.promotedByAdmin).toBe(false);
    expect(row.popularNicheId).toBeNull();
    expect(row.popularCampaignId).toBeNull();
    expect(row.popularRank).toBe(0);
  });

  // ─── DEMOTE — the soft option the owner asked for ───────────────────────
  //
  // REWRITTEN 2026-07-26. These three cases replace the former `AUTO` cases
  // ("AUTO clears both overrides and promotes when the row is over the bar",
  // "AUTO demotes a manually-promoted row that is under the bar", "AUTO
  // leaves a churned PLATFORM row unpopular even over the bar"). Those
  // asserted that clearing the overrides handed the row back to the >=10k
  // view rule — the exact behaviour the owner deleted. The assertions are not
  // weakened, they are inverted and extended: the first one's whole point was
  // that a 42,195-view row auto-promotes, and its replacement pins that it
  // now does NOT.

  it("DEMOTE takes the creator off the page WITHOUT excluding it", async () => {
    seed("pc-11", {
      source: "ADMIN",
      isPopular: true,
      promotedByAdmin: true,
      maxVideoViews: 42_195,
    });

    const result = await setCreatorPopularOverride({
      creatorId: "pc-11",
      override: "DEMOTE",
    });

    expect(read("pc-11").isPopular).toBe(false);
    expect(read("pc-11").promotedByAdmin).toBe(false);
    // THE distinction from Remove. A demoted creator is still reviewable and
    // still promotable; an excluded one is neither.
    expect(read("pc-11").excludedByAdmin).toBe(false);
    expect(result.isPopular).toBe(false);
  });

  it("a DEMOTED creator can be promoted again", async () => {
    seed("pc-11b", {
      source: "ADMIN",
      isPopular: true,
      promotedByAdmin: true,
      maxVideoViews: 42_195,
    });

    await setCreatorPopularOverride({ creatorId: "pc-11b", override: "DEMOTE" });
    expect(read("pc-11b").isPopular).toBe(false);

    await setCreatorPopularOverride({ creatorId: "pc-11b", override: "PROMOTE" });

    expect(read("pc-11b").isPopular).toBe(true);
    expect(read("pc-11b").promotedByAdmin).toBe(true);
    expect(read("pc-11b").excludedByAdmin).toBe(false);
  });

  it("DEMOTE does NOT re-promote an over-the-bar row (view count no longer promotes)", async () => {
    seed("pc-12", {
      source: "ADMIN",
      isPopular: true,
      promotedByAdmin: true,
      maxVideoViews: 999_999,
    });

    await setCreatorPopularOverride({ creatorId: "pc-12", override: "DEMOTE" });

    expect(read("pc-12").promotedByAdmin).toBe(false);
    expect(read("pc-12").isPopular).toBe(false);
  });

  it("throws 'Creator not found' for an unknown id (route maps it to a 404)", async () => {
    await expect(
      setCreatorPopularOverride({ creatorId: "nope", override: "PROMOTE" }),
    ).rejects.toThrow("Creator not found");
  });
});
