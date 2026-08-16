/**
 * lib/ultra/__tests__/roster-campaign-slots.test.ts
 *
 * loadVaRosterCampaignSlots — the VA-grid roster query (Ultra debrand).
 *
 * OWNER PRODUCT MODEL: a ROSTERED creator's posts are ALL VA-managed, so the
 * roster grid is built from every ACTIVE campaign of the roster's creators —
 * own, community, or brand alike. The retired brand filter (`brandId != null` +
 * non-COMMUNITY brand) is replaced by an OWNER-side MEMBERSHIP join
 * (`user: { managedByVa: { isNot: null } }`).
 *
 * ⚠️ Spec Q17 deleted the ULTRA tier this join used to spell as
 * `user.plan == ULTRA`. It is deliberately NOT re-expressed as a plan check: the
 * stored plan column is not the effective plan (135 of production's 140 MAX rows
 * are trial-created), and every one of those 140 creators would otherwise have
 * their campaigns pulled onto a VA grid that has no VA. `VaAssignment
 * .creatorUserId` is @unique, so the relation filter is a plain EXISTS — exactly
 * as cheap as the equality it replaced.
 *
 * TEST 11 (both directions), mutation-proof: the fake prisma applies the WHERE
 * the code emits. A rostered creator's NON-brand campaign occupies a slot; an
 * unrostered creator's campaign does NOT. Dropping the membership filter (the
 * mutation) would let the unrostered row through → the negative case turns RED.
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
  /** The roster relation — non-null iff this creator holds a VaAssignment. */
  readonly user: { readonly managedByVa: { readonly id: string } | null };
}

interface RosterWhere {
  readonly userId?: { readonly in?: readonly string[] };
  readonly archivedAt?: null;
  readonly dailyVideos?: { readonly gt?: number };
  readonly user?: {
    readonly plan?: string;
    readonly managedByVa?: { readonly isNot?: null } | { readonly is?: null };
  };
  // Present only if the retired brand filter is reintroduced (mutation anchor).
  readonly brandId?: { readonly not?: null };
  readonly brand?: { readonly orgType?: { readonly not?: string } };
}

function matches(where: RosterWhere, r: CampaignRow): boolean {
  if (where.userId?.in && !where.userId.in.includes(r.userId)) return false;
  if (where.archivedAt === null && r.archivedAt !== null) return false;
  if (where.dailyVideos?.gt !== undefined && !(r.dailyVideos > where.dailyVideos.gt)) return false;
  // The membership relation filter, modelled the way Prisma evaluates it:
  // `{ isNot: null }` == EXISTS, `{ is: null }` == NOT EXISTS.
  const rel = where.user?.managedByVa;
  if (rel && "isNot" in rel && rel.isNot === null && r.user.managedByVa == null) {
    return false;
  }
  if (rel && "is" in rel && rel.is === null && r.user.managedByVa != null) return false;
  // Mutation anchor: a reintroduced PLAN filter is applied too, so a mutant that
  // swaps membership back for `user.plan` still runs against these fixtures.
  if (where.user?.plan !== undefined) return false;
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

import {
  ENTITLED_PLAN_FIELDS,
  FREE_PLAN_FIELDS,
  lapsedManagedCreator,
} from "@/lib/va/__tests__/fixtures/managed-fulfilment";
function campaign(overrides: Partial<CampaignRow>): CampaignRow {
  return {
    id: "camp",
    userId: "creator",
    dailyVideos: 3,
    postIntervalMin: 120,
    archivedAt: null,
    brandId: null,
    brand: null,
    user: { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS },
    ...overrides,
  };
}

beforeEach(() => {
  findMany.mockClear();
  store.campaigns = [];
});

describe("loadVaRosterCampaignSlots — membership-scoped roster (brand coupling retired)", () => {
  it("includes a ROSTERED creator's NON-brand (own) campaign", async () => {
    store.campaigns = [campaign({ id: "own", brandId: null, brand: null, user: { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS } })];
    const slots = await loadVaRosterCampaignSlots(["creator"]);
    expect(slots.map((s) => s.campaignId)).toEqual(["own"]);
  });

  it("includes a ROSTERED creator's COMMUNITY campaign (the old brand filter excluded it)", async () => {
    store.campaigns = [
      campaign({ id: "comm", brandId: "b1", brand: { orgType: "COMMUNITY" }, user: { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS } }),
    ];
    const slots = await loadVaRosterCampaignSlots(["creator"]);
    expect(slots.map((s) => s.campaignId)).toEqual(["comm"]);
  });

  it("EXCLUDES an UNROSTERED creator's campaign — mutation anchor (drop the membership filter → this fails)", async () => {
    store.campaigns = [
      campaign({
        id: "rostered-own",
        userId: "cR",
        user: { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS },
      }),
      // Paying, unrostered — the 140-row production population.
      campaign({ id: "max-own", userId: "cM", user: { managedByVa: null } }),
      campaign({ id: "free-own", userId: "cF", user: { managedByVa: null } }),
    ];
    const slots = await loadVaRosterCampaignSlots(["cR", "cM", "cF"]);
    expect(slots.map((s) => s.campaignId)).toEqual(["rostered-own"]);
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "EXCLUDES a LAPSED-TRIAL
  // rostered creator's campaign (entitlement half of the gate)", which
  // asserted a past `trialEndsAt` (row still MAX) dropped the creator's
  // capacity from the grid. Owner ruling: the trial ends on 5 posted videos,
  // not a date — and the entitlement half (`hasManagedFulfilmentEntitlement`)
  // never sees the post count (see lib/va/__tests__/managed-fulfilment-
  // entitlement.test.ts's REGRESSION test), so once the trial clock reads
  // inactive it falls straight through to the raw `plan` column, still "MAX"
  // here. A merely PAST trial date therefore still contributes a slot. See
  // the sibling test below for the shape that actually excludes one.
  it("INCLUDES a rostered creator's campaign with a PAST trial date (a date ends nothing)", async () => {
    store.campaigns = [
      campaign({ id: "entitled", userId: "cE" }),
      campaign({
        id: "lapsed",
        userId: "cL",
        user: lapsedManagedCreator(),
      }),
    ];
    const slots = await loadVaRosterCampaignSlots(["cE", "cL"]);
    expect(slots.map((s) => s.campaignId).sort()).toEqual(["entitled", "lapsed"]);
    expect((store.campaigns as CampaignRow[]).map((c) => c.id)).toEqual([
      "entitled",
      "lapsed",
    ]);
  });

  it("EXCLUDES a GENUINELY FINISHED trial (decided, stored FREE) rostered creator's campaign", async () => {
    // The shape that actually excludes a slot now: not a past date, but a
    // real decision — `plan: "FREE", trialDecisionMade: true`. The campaign
    // row and the VaAssignment are both left untouched, same as before.
    store.campaigns = [
      campaign({ id: "entitled", userId: "cE" }),
      campaign({
        id: "finished",
        userId: "cF",
        user: { managedByVa: { id: "va-assignment-1" }, ...FREE_PLAN_FIELDS },
      }),
    ];
    const slots = await loadVaRosterCampaignSlots(["cE", "cF"]);
    expect(slots.map((s) => s.campaignId)).toEqual(["entitled"]);
    expect((store.campaigns as CampaignRow[]).map((c) => c.id)).toEqual([
      "entitled",
      "finished",
    ]);
  });

  it("excludes archived and paused (dailyVideos 0) campaigns", async () => {
    store.campaigns = [
      campaign({ id: "archived", archivedAt: new Date(), user: { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS } }),
      campaign({ id: "paused", dailyVideos: 0, user: { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS } }),
      campaign({ id: "active", dailyVideos: 2, user: { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS } }),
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
