/**
 * lib/ultra/__tests__/roster-campaign-slots.test.ts
 *
 * loadVaRosterCampaignSlots — the VA-grid roster query (Ultra debrand).
 *
 * OWNER PRODUCT MODEL: an ULTRA creator's posts are ALL VA-managed, so the roster
 * grid is built from every ACTIVE campaign of the roster's ULTRA creators — own,
 * community, or brand alike. The retired brand filter (`brandId != null` +
 * non-COMMUNITY brand) is replaced by an OWNER-plan join (`user.plan == ULTRA`),
 * which is exact because ULTRA is never trial-derived.
 *
 * TEST 11 (both directions), mutation-proof: the fake prisma applies the WHERE
 * the code emits. An Ultra creator's NON-brand campaign occupies a slot; a
 * non-Ultra creator's campaign does NOT. Dropping the `user.plan` filter (the
 * mutation) would let the non-Ultra row through → the negative case turns RED.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface CampaignRow {
  readonly id: string;
  readonly userId: string;
  readonly dailyVideos: number;
  readonly postIntervalMin: number | null;
  readonly archivedAt: Date | null;
  readonly brandId: string | null;
  readonly brand: { readonly orgType: string } | null;
  readonly user: { readonly plan: string };
}

interface RosterWhere {
  readonly userId?: { readonly in?: readonly string[] };
  readonly archivedAt?: null;
  readonly dailyVideos?: { readonly gt?: number };
  readonly user?: { readonly plan?: string };
  // Present only if the retired brand filter is reintroduced (mutation anchor).
  readonly brandId?: { readonly not?: null };
  readonly brand?: { readonly orgType?: { readonly not?: string } };
}

function matches(where: RosterWhere, r: CampaignRow): boolean {
  if (where.userId?.in && !where.userId.in.includes(r.userId)) return false;
  if (where.archivedAt === null && r.archivedAt !== null) return false;
  if (where.dailyVideos?.gt !== undefined && !(r.dailyVideos > where.dailyVideos.gt)) return false;
  if (where.user?.plan !== undefined && r.user.plan !== where.user.plan) return false;
  // Retired brand filter — only evaluated if the code re-emits it.
  if (where.brandId?.not === null && r.brandId == null) return false;
  if (where.brand?.orgType?.not !== undefined && r.brand?.orgType === where.brand.orgType.not) {
    return false;
  }
  return true;
}

const store = vi.hoisted(() => ({ campaigns: [] as unknown[] }));
const findMany = vi.hoisted(() =>
  vi.fn(async ({ where }: { where: RosterWhere }) =>
    (store.campaigns as CampaignRow[]).filter((c) => matches(where, c)),
  ),
);

vi.mock("@/lib/prisma", () => ({
  prisma: { campaign: { findMany: (...a: unknown[]) => (findMany as (...x: unknown[]) => unknown)(...a) } },
}));

import { loadVaRosterCampaignSlots } from "@/lib/ultra/schedule-context";

function campaign(overrides: Partial<CampaignRow>): CampaignRow {
  return {
    id: "camp",
    userId: "creator",
    dailyVideos: 3,
    postIntervalMin: 120,
    archivedAt: null,
    brandId: null,
    brand: null,
    user: { plan: "ULTRA" },
    ...overrides,
  };
}

beforeEach(() => {
  findMany.mockClear();
  store.campaigns = [];
});

describe("loadVaRosterCampaignSlots — plan-scoped roster (brand coupling retired)", () => {
  it("includes an ULTRA creator's NON-brand (own) campaign", async () => {
    store.campaigns = [campaign({ id: "own", brandId: null, brand: null, user: { plan: "ULTRA" } })];
    const slots = await loadVaRosterCampaignSlots(["creator"]);
    expect(slots.map((s) => s.campaignId)).toEqual(["own"]);
  });

  it("includes an ULTRA creator's COMMUNITY campaign (the old brand filter excluded it)", async () => {
    store.campaigns = [
      campaign({ id: "comm", brandId: "b1", brand: { orgType: "COMMUNITY" }, user: { plan: "ULTRA" } }),
    ];
    const slots = await loadVaRosterCampaignSlots(["creator"]);
    expect(slots.map((s) => s.campaignId)).toEqual(["comm"]);
  });

  it("EXCLUDES a non-ULTRA creator's campaign — mutation anchor (drop the plan filter → this fails)", async () => {
    store.campaigns = [
      campaign({ id: "ultra-own", userId: "cU", user: { plan: "ULTRA" } }),
      campaign({ id: "max-own", userId: "cM", user: { plan: "MAX" } }),
      campaign({ id: "free-own", userId: "cF", user: { plan: "FREE" } }),
    ];
    const slots = await loadVaRosterCampaignSlots(["cU", "cM", "cF"]);
    expect(slots.map((s) => s.campaignId)).toEqual(["ultra-own"]);
  });

  it("excludes archived and paused (dailyVideos 0) campaigns", async () => {
    store.campaigns = [
      campaign({ id: "archived", archivedAt: new Date(), user: { plan: "ULTRA" } }),
      campaign({ id: "paused", dailyVideos: 0, user: { plan: "ULTRA" } }),
      campaign({ id: "active", dailyVideos: 2, user: { plan: "ULTRA" } }),
    ];
    const slots = await loadVaRosterCampaignSlots(["creator"]);
    expect(slots.map((s) => s.campaignId)).toEqual(["active"]);
  });

  it("empty roster → [] with NO DB read", async () => {
    const slots = await loadVaRosterCampaignSlots([]);
    expect(slots).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
