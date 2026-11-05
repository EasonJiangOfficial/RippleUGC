/**
 * lib/org/member-deal-edit.ts — the editable deal set, the strict body and the
 * coach's cap sentence. The route tests (app/api/org/members/[creatorId]/deals)
 * drive every verb; this pins the pieces another caller could reach directly.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  campaign: { findMany: vi.fn(), findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  COACH_WRITE_RATE_LIMIT,
  coachArchivedDealWhere,
  coachArchivedDeals,
  coachEditableDealWhere,
  coachEditableDeals,
  parseMemberDealEdit,
} from "@/lib/org/member-deal-edit";
import { orgDealSetWhere } from "@/lib/org/daily-target-calendar";
import { DEAL_EDITABLE_FIELDS } from "@/lib/campaigns/deal-fields";
import { coachDealCapSentence } from "@/lib/org/coach-deal-copy";

const COMMUNITY = { orgId: "org-c", orgKind: "COMMUNITY" as const };
const BRAND = { orgId: "org-b", orgKind: "BRAND" as const };
const ISO = "2026-10-27T10:00:00.000Z";

/** A Campaign row as COACH_DEAL_SELECT reads it (Decimals arrive as numbers here). */
function row(over: Record<string, unknown> = {}) {
  return {
    id: "d1",
    updatedAt: new Date(ISO),
    name: "A",
    description: null,
    color: "#112233",
    defaultHashtags: null,
    dailyVideos: 2,
    paymentPerVideo: 25,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
    viewAggregationMode: "HIGHEST",
    viewFreezeDays: null,
    retainerEnabled: false,
    retainerAmount: null,
    flatRateEnabled: false,
    flatRateAmount: null,
    ...over,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("coachEditableDealWhere", () => {
  // Changed 2026-11-03 (D2): the bound-account requirement is gone, because a
  // deal the coach just created has no account yet. The calendar's own set
  // (orgDealSetWhere) no longer needs one either since 2026-11-04, but it
  // differs: it keeps brand deals that are not community-owned.
  it("is the student's live non-master deals with no brand, no account needed", () => {
    expect(coachEditableDealWhere(COMMUNITY, "creator-1")).toEqual({
      userId: "creator-1",
      isMaster: false,
      brandId: null,
      archivedAt: null,
    });
    expect(JSON.stringify(coachEditableDealWhere(COMMUNITY, "creator-1"))).not.toContain("connectedAccounts");
    expect(orgDealSetWhere(COMMUNITY, "creator-1")).toEqual({
      userId: "creator-1",
      isMaster: false,
      OR: [{ brandId: null }, { brand: { orgType: { not: "COMMUNITY" } } }],
    });
  });

  it("the archived twin is the same deals, archived", () => {
    expect(coachArchivedDealWhere(COMMUNITY, "creator-1")).toEqual({
      userId: "creator-1",
      isMaster: false,
      brandId: null,
      archivedAt: { not: null },
    });
  });

  it("matches nothing for a brand gate, whoever calls it, even after a caller adds an id", async () => {
    expect(coachEditableDealWhere(BRAND, "creator-1")).toEqual({ userId: { in: [] } });
    expect(coachArchivedDealWhere(BRAND, "creator-1")).toEqual({ userId: { in: [] } });
    // Every caller spreads the set and then names the deal: the empty set must survive that.
    expect({ ...coachEditableDealWhere(BRAND, "creator-1"), id: "d1" }).toEqual({ userId: { in: [] }, id: "d1" });
    expect(await coachEditableDeals(BRAND, "creator-1")).toEqual([]);
    expect(await coachArchivedDeals(BRAND, "creator-1")).toEqual([]);
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
  });

  // Changed 2026-11-03 (D1 + D4): the coach edits every field the student
  // does, pay included, so dealTerms carries every editable value.
  it("coachEditableDeals selects id, version and every editable column, named, and sends JSON-safe values", async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([row()]);
    const [deal] = await coachEditableDeals(COMMUNITY, "creator-1");
    expect(deal).toMatchObject({ id: "d1", name: "A", description: null, dailyVideos: 2, paymentPerVideo: 25, updatedAt: ISO });
    expect(Object.keys(deal).sort()).toEqual(["id", "updatedAt", ...DEAL_EDITABLE_FIELDS].sort());
    const args = mockPrisma.campaign.findMany.mock.calls[0][0];
    expect(Object.keys(args.select).sort()).toEqual(["id", "updatedAt", ...DEAL_EDITABLE_FIELDS].sort());
    expect(Object.values(args.select).every((v) => v === true)).toBe(true);
    for (const secret of ["notes", "budgetCap", "userId", "brandId"]) expect(args.select[secret]).toBeUndefined();
    expect(args.where).toEqual(coachEditableDealWhere(COMMUNITY, "creator-1"));
  });

  it("coachArchivedDeals lists id, name and when, newest first", async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      { id: "d9", name: "Old", archivedAt: new Date("2026-10-01T00:00:00.000Z") },
    ]);
    expect(await coachArchivedDeals(COMMUNITY, "creator-1")).toEqual([
      { id: "d9", name: "Old", archivedAt: "2026-10-01T00:00:00.000Z" },
    ]);
    const args = mockPrisma.campaign.findMany.mock.calls[0][0];
    expect(args.select).toEqual({ id: true, name: true, archivedAt: true });
    expect(args.orderBy).toEqual({ archivedAt: "desc" });
  });
});

describe("COACH_WRITE_RATE_LIMIT (D14)", () => {
  it("is 30 an hour and fails CLOSED when Redis is down", () => {
    expect(COACH_WRITE_RATE_LIMIT).toEqual({ maxRequests: 30, windowSec: 3600, failClosed: true });
  });
});

describe("parseMemberDealEdit", () => {
  it("trims the name, keeps the version", () => {
    expect(parseMemberDealEdit({ name: "  New  ", expectedUpdatedAt: ISO })).toEqual({
      input: { name: "New", expectedUpdatedAt: ISO },
      error: null,
    });
  });

  // Changed 2026-11-03 (D1): the description follows the student's own rule
  // (a string; a clear is stored as ""). The editor's null still parses.
  it("a cleared description (null or empty) parses as the student's empty string", () => {
    expect(parseMemberDealEdit({ description: null, expectedUpdatedAt: ISO }).input?.description).toBe("");
    expect(parseMemberDealEdit({ description: "", expectedUpdatedAt: ISO }).input?.description).toBe("");
  });

  it("accepts 1 and 30 posts per day", () => {
    expect(parseMemberDealEdit({ dailyVideos: 1, expectedUpdatedAt: ISO }).error).toBeNull();
    expect(parseMemberDealEdit({ dailyVideos: 30, expectedUpdatedAt: ISO }).error).toBeNull();
  });

  // Changed 2026-11-03 (D1 + D4): pay keys and color are now editable.
  it("accepts every editable field, pay included", () => {
    expect(
      parseMemberDealEdit({
        expectedUpdatedAt: ISO,
        color: "#aabbcc",
        defaultHashtags: "#a #b",
        paymentPerVideo: 30,
        cpmRate: 2,
        viewBonuses: [{ views: 1000, bonus: 5 }],
        retainerEnabled: true,
        retainerAmount: 100,
      }).error,
    ).toBeNull();
  });

  it("refuses every key outside the editable set", () => {
    for (const key of ["budgetCap", "notes", "brandId", "userId", "archivedAt", "isMaster", "requireApproval"]) {
      expect(parseMemberDealEdit({ dailyVideos: 2, expectedUpdatedAt: ISO, [key]: 1 }).error).toBe(
        `Unknown field: ${key}`,
      );
    }
  });

  it("refuses a blank name, an out-of-range value, a missing version and an empty edit", () => {
    expect(parseMemberDealEdit({ name: "   ", expectedUpdatedAt: ISO }).error).not.toBeNull();
    expect(parseMemberDealEdit({ dailyVideos: 31, expectedUpdatedAt: ISO }).error).not.toBeNull();
    expect(parseMemberDealEdit({ paymentPerVideo: -1, expectedUpdatedAt: ISO }).error).not.toBeNull();
    expect(parseMemberDealEdit({ color: "red", expectedUpdatedAt: ISO }).error).not.toBeNull();
    expect(parseMemberDealEdit({ dailyVideos: 2 }).error).not.toBeNull();
    expect(parseMemberDealEdit({ expectedUpdatedAt: ISO }).error).toBe("Nothing to change");
  });

  it("refuses a body that is not an object", () => {
    for (const body of [null, "x", 3, []]) expect(parseMemberDealEdit(body).error).not.toBeNull();
  });
});

describe("coachDealCapSentence", () => {
  it("speaks about the student in the third person, with the student's own numbers", () => {
    expect(coachDealCapSentence("Maya", { reason: "LIMIT", plan: "LITE", limit: 1, count: 1 })).toBe(
      "Maya is on Ripple Lite, which includes 1 UGC deal, and they have 1. They can upgrade, or you can archive one.",
    );
    expect(coachDealCapSentence("Maya", { reason: "LIMIT", plan: "PRO", limit: 3, count: 3 })).toContain(
      "includes 3 UGC deals",
    );
  });

  it("a lapsed trial names the trial, never a Free plan", () => {
    const s = coachDealCapSentence("Maya", { reason: "TRIAL_ENDED", plan: "FREE", limit: 1, count: 1 });
    expect(s).toBe("Maya's trial has ended, so you can't add UGC deals for them.");
    expect(s).not.toMatch(/free/i);
  });
});
