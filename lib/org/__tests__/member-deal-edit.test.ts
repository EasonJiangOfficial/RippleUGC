/**
 * lib/org/member-deal-edit.ts — the editable deal set and the strict body.
 * The route test (app/api/org/members/[creatorId]/deals/[campaignId]) drives
 * the whole PATCH; this pins the pieces another caller could reach directly.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  campaign: { findMany: vi.fn(), findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  coachEditableDealWhere,
  coachEditableDeals,
  parseMemberDealEdit,
} from "@/lib/org/member-deal-edit";
import { orgDealSetWhere } from "@/lib/org/daily-target-calendar";

const COMMUNITY = { orgId: "org-c", orgKind: "COMMUNITY" as const };
const BRAND = { orgId: "org-b", orgKind: "BRAND" as const };
const ISO = "2026-10-27T10:00:00.000Z";

beforeEach(() => vi.clearAllMocks());

describe("coachEditableDealWhere", () => {
  it("is the calendar's deal set, narrowed to live rows with no brand", () => {
    expect(coachEditableDealWhere(COMMUNITY, "creator-1")).toEqual({
      ...orgDealSetWhere(COMMUNITY, "creator-1"),
      archivedAt: null,
      brandId: null,
    });
    expect(orgDealSetWhere(COMMUNITY, "creator-1")).toEqual({
      userId: "creator-1",
      isMaster: false,
      connectedAccounts: { some: { userId: "creator-1", disconnectedAt: null } },
    });
  });

  it("matches nothing for a brand gate, whoever calls it", async () => {
    expect(coachEditableDealWhere(BRAND, "creator-1")).toEqual({ id: { in: [] } });
    expect(await coachEditableDeals(BRAND, "creator-1")).toEqual([]);
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
  });

  it("coachEditableDeals selects named, money-free columns and sends ISO versions", async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      { id: "d1", name: "A", description: null, dailyVideos: 2, updatedAt: new Date(ISO) },
    ]);
    expect(await coachEditableDeals(COMMUNITY, "creator-1")).toEqual([
      { id: "d1", name: "A", description: null, dailyVideos: 2, updatedAt: ISO },
    ]);
    const args = mockPrisma.campaign.findMany.mock.calls[0][0];
    expect(Object.keys(args.select).sort()).toEqual(["dailyVideos", "description", "id", "name", "updatedAt"]);
    expect(args.where).toEqual(coachEditableDealWhere(COMMUNITY, "creator-1"));
  });
});

describe("parseMemberDealEdit", () => {
  it("trims the name, turns an empty description into null, keeps the version", () => {
    expect(parseMemberDealEdit({ name: "  New  ", description: "  ", expectedUpdatedAt: ISO })).toEqual({
      input: { name: "New", description: null, expectedUpdatedAt: ISO },
      error: null,
    });
  });

  it("accepts 1 and 30 posts per day, and an explicit null description", () => {
    expect(parseMemberDealEdit({ dailyVideos: 1, expectedUpdatedAt: ISO }).error).toBeNull();
    expect(parseMemberDealEdit({ dailyVideos: 30, expectedUpdatedAt: ISO }).error).toBeNull();
    expect(parseMemberDealEdit({ description: null, expectedUpdatedAt: ISO }).error).toBeNull();
  });

  it("refuses every key it does not name, pay keys included", () => {
    for (const key of ["paymentPerVideo", "cpmRate", "budgetCap", "brandId", "userId", "archivedAt", "color"]) {
      expect(parseMemberDealEdit({ dailyVideos: 2, expectedUpdatedAt: ISO, [key]: 1 }).error).toBe(
        `Unknown field: ${key}`,
      );
    }
  });

  it("refuses a body that is not an object", () => {
    for (const body of [null, "x", 3, []]) expect(parseMemberDealEdit(body).error).not.toBeNull();
  });
});
