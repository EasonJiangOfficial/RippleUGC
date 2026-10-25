/**
 * The UGC deal cap's COUNT and its GATE answer the same question.
 *
 * `ownActiveCampaignWhere` (the count) is a Prisma WHERE; `countsTowardDealCap`
 * (asked by every create path before it runs the cap) is its JS twin. They
 * drifted twice: joining a community still ran the gate although its row was
 * never counted (#1851), and every brand or standalone program join kept
 * running it although a replica (`masterCampaignId` set) never counts
 * (handoff: "Brand (non-community) program joins still run the UGC deal cap
 * although replicas never count").
 *
 * This suite evaluates the WHERE object itself, with SQL three-valued logic,
 * against every row shape the two branch on, and requires the predicate to
 * agree on each one. A change to either half that the other does not mirror
 * goes red here.
 */
import { describe, expect, it } from "vitest";

import {
  countsTowardDealCap,
  ownActiveCampaignWhere,
} from "@/lib/campaign/deal-cap-scope";
import { ownActiveCampaignWhere as reExported } from "@/lib/campaign-archive";

const USER = "creator-1";

interface Row {
  userId: string;
  archivedAt: Date | null;
  masterCampaignId: string | null;
  isMaster: boolean;
  isJoinable: boolean;
  brandId: string | null;
  brand: { orgType: string } | null;
}

type Tri = boolean | null; // null = SQL UNKNOWN

const and = (xs: Tri[]): Tri =>
  xs.includes(false) ? false : xs.includes(null) ? null : true;
const or = (xs: Tri[]): Tri =>
  xs.includes(true) ? true : xs.includes(null) ? null : false;
const not = (x: Tri): Tri => (x === null ? null : !x);

/** A scalar filter: `value`, `null`, or `{ not: value }`, SQL semantics. */
function scalar(actual: unknown, filter: unknown): Tri {
  if (filter === null) return actual === null;
  if (typeof filter === "object" && filter !== null && "not" in filter) {
    const v = (filter as { not: unknown }).not;
    if (v === null) return actual !== null;
    return actual === null ? null : actual !== v;
  }
  return actual === null ? null : actual === filter;
}

/** Evaluates the subset of Prisma's WHERE grammar ownActiveCampaignWhere uses. */
function evaluate(where: Record<string, unknown>, row: Row): Tri {
  const parts: Tri[] = [];
  for (const [key, filter] of Object.entries(where)) {
    if (key === "AND") {
      parts.push(and((filter as Record<string, unknown>[]).map((w) => evaluate(w, row))));
    } else if (key === "OR") {
      parts.push(or((filter as Record<string, unknown>[]).map((w) => evaluate(w, row))));
    } else if (key === "NOT") {
      parts.push(not(evaluate(filter as Record<string, unknown>, row)));
    } else if (key === "brand") {
      // A to-one relation filter: the related row exists AND matches.
      parts.push(
        row.brand === null
          ? false
          : evaluate(filter as Record<string, unknown>, row.brand as unknown as Row),
      );
    } else {
      parts.push(scalar((row as unknown as Record<string, unknown>)[key], filter));
    }
  }
  return and(parts);
}

function shapes(): Row[] {
  const rows: Row[] = [];
  for (const masterCampaignId of [null, "master-1"]) {
    for (const isMaster of [false, true]) {
      for (const isJoinable of [false, true]) {
        for (const brandId of [null, USER, "brand-9"]) {
          const orgTypes = brandId === null ? [null] : ["BRAND", "COMMUNITY"];
          for (const orgType of orgTypes) {
            rows.push({
              userId: USER,
              archivedAt: null,
              masterCampaignId,
              isMaster,
              isJoinable,
              brandId,
              brand: orgType === null ? null : { orgType },
            });
          }
        }
      }
    }
  }
  return rows;
}

const label = (r: Row) =>
  `master=${r.masterCampaignId ?? "-"} isMaster=${r.isMaster} isJoinable=${r.isJoinable} ` +
  `brandId=${r.brandId ?? "-"} orgType=${r.brand?.orgType ?? "-"}`;

describe("countsTowardDealCap agrees with ownActiveCampaignWhere", () => {
  it.each(shapes().map((r) => [label(r), r] as const))("%s", (_name, row) => {
    const counted = evaluate(
      ownActiveCampaignWhere(USER) as Record<string, unknown>,
      row,
    ) === true;
    expect(
      countsTowardDealCap(USER, {
        masterCampaignId: row.masterCampaignId,
        brandId: row.brandId,
        brandOrgType: row.brand?.orgType,
        isMaster: row.isMaster,
        isJoinable: row.isJoinable,
      }),
    ).toBe(counted);
  });

  it("lib/campaign-archive re-exports the same WHERE its readers import", () => {
    expect(reExported).toBe(ownActiveCampaignWhere);
  });
});

describe("the rows each create path writes", () => {
  it("a joined BRAND program replica is never counted", () => {
    expect(
      countsTowardDealCap(USER, {
        masterCampaignId: "brand-campaign-1",
        brandId: "brand-9",
        brandOrgType: "BRAND",
      }),
    ).toBe(false);
  });

  it("a joined STANDALONE program replica is never counted", () => {
    expect(
      countsTowardDealCap(USER, { masterCampaignId: "master-1", brandId: null }),
    ).toBe(false);
  });

  it("a joined COMMUNITY replica is never counted (#1851)", () => {
    expect(
      countsTowardDealCap(USER, {
        masterCampaignId: "community-campaign-1",
        brandId: "community-1",
        brandOrgType: "COMMUNITY",
      }),
    ).toBe(false);
  });

  it("the creator's OWN deal is counted", () => {
    expect(
      countsTowardDealCap(USER, { masterCampaignId: null, brandId: null }),
    ).toBe(true);
  });

  it("a BRAND invite-accept row (no master link) is counted; a COMMUNITY one is not", () => {
    expect(
      countsTowardDealCap(USER, {
        masterCampaignId: null,
        brandId: "brand-9",
        brandOrgType: "BRAND",
      }),
    ).toBe(true);
    expect(
      countsTowardDealCap(USER, {
        masterCampaignId: null,
        brandId: "community-1",
        brandOrgType: "COMMUNITY",
      }),
    ).toBe(false);
  });

  it("a brand row whose orgType was not loaded keeps the cap", () => {
    expect(
      countsTowardDealCap(USER, { masterCampaignId: null, brandId: "brand-9" }),
    ).toBe(true);
  });
});
