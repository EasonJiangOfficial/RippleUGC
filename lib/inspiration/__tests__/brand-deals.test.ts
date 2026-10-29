/**
 * The live brand UGC deals the Inspiration filter lists
 * (lib/inspiration/brand-deals.ts) and GET /api/inspiration/deals.
 *
 * Owner, 2026-10-29: *"it should show all ugc deals on ripple not just the
 * ones the user is in"*.
 *
 * Pinned: only live joinable masters (standalone, or the brand org's own row);
 * never a replica, another creator's private deal, an invite-only, archived or
 * community deal; a deal the user holds a replica of is dropped (it shows once,
 * under their own deals); "Brand · Deal" labels, on own deals too; one A to Z
 * list by that label; the query is capped.
 *
 * The campaign fixture honours the Prisma half of the predicate it is given,
 * so the JS half and the dedupe run for real.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

type Row = {
  id: string;
  name: string;
  userId: string;
  brandId: string | null;
  isMaster: boolean;
  isJoinable: boolean;
  archivedAt: Date | null;
  masterCampaignId: string | null;
  brand: { brandName: string | null; name: string | null; orgType: string | null } | null;
};

const { rows, prismaMock, gateMock } = vi.hoisted(() => {
  const rows: Row[] = [];
  type Where = {
    id?: string;
    userId?: string;
    isJoinable?: boolean;
    archivedAt?: null;
    masterCampaignId?: null;
    OR?: unknown;
  };
  const matches = (r: Row, w: Where) => {
    if (w.id !== undefined && r.id !== w.id) return false;
    if (w.userId !== undefined && r.userId !== w.userId) return false;
    if (w.archivedAt === null && r.archivedAt !== null) return false;
    if (w.isJoinable === true && !r.isJoinable) return false;
    if (w.masterCampaignId === null && r.masterCampaignId !== null) return false;
    if (w.OR && !(r.isMaster || r.brandId !== null)) return false;
    return true;
  };
  return {
    rows,
    gateMock: vi.fn(),
    prismaMock: {
      campaign: {
        findMany: vi.fn(async ({ where }: { where: Where }) =>
          rows.filter((r) => matches(r, where)),
        ),
        findFirst: vi.fn(
          async ({ where }: { where: Where }) =>
            rows.find((r) => matches(r, where)) ?? null,
        ),
      },
    },
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/plan", () => ({ requireInspirationUser: gateMock }));

import {
  findLiveBrandDeal,
  listLiveBrandDeals,
} from "@/lib/inspiration/brand-deals";
import { GET } from "@/app/api/inspiration/deals/route";
import {
  inspirationBrandDealOptions,
  inspirationCampaignOptions,
} from "@/lib/inspiration/campaign-selector";

const ME = "creator-1";

function row(p: Partial<Row> & Pick<Row, "id" | "name" | "userId">): Row {
  return {
    brandId: null,
    isMaster: false,
    isJoinable: false,
    archivedAt: null,
    masterCampaignId: null,
    brand: null,
    ...p,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  rows.length = 0;
  rows.push(
    // Live standalone masters.
    row({ id: "m-zen", name: "Zen", userId: "admin", isMaster: true, isJoinable: true }),
    row({ id: "m-lift", name: "Lift Off", userId: "admin", isMaster: true, isJoinable: true }),
    // A live brand-org master, and a second brand with a same-named deal.
    row({
      id: "m-acme-glow",
      name: "Glow",
      userId: "acme",
      brandId: "acme",
      isJoinable: true,
      brand: { brandName: "Acme", name: "Acme Inc", orgType: "BRAND" },
    }),
    row({
      id: "m-beta-glow",
      name: "Glow",
      userId: "beta",
      brandId: "beta",
      isJoinable: true,
      brand: { brandName: null, name: "Beta Co", orgType: "BRAND" },
    }),
    // A live master the user already holds a replica of.
    row({ id: "m-held", name: "Held", userId: "admin", isMaster: true, isJoinable: true }),
    row({ id: "my-replica", name: "Held", userId: ME, masterCampaignId: "m-held" }),
    // The user's own private deal (not a master).
    row({ id: "my-own", name: "My deal", userId: ME }),
    // Another creator's private deal, even one wrongly flagged joinable.
    row({ id: "their-own", name: "Secret", userId: "creator-2", isJoinable: true }),
    row({
      id: "their-branded",
      name: "Secret 2",
      userId: "creator-2",
      brandId: "acme",
      isJoinable: true,
    }),
    // Another creator's replica, wrongly flagged joinable.
    row({
      id: "their-replica",
      name: "Zen",
      userId: "creator-2",
      isJoinable: true,
      isMaster: true,
      masterCampaignId: "m-zen",
    }),
    // Invite-only, archived and community masters.
    row({ id: "m-invite", name: "Invite", userId: "admin", isMaster: true }),
    row({
      id: "m-archived",
      name: "Old",
      userId: "admin",
      isMaster: true,
      isJoinable: true,
      archivedAt: new Date("2026-01-01"),
    }),
    row({
      id: "m-community",
      name: "Catalyst UGC Program",
      userId: "comm",
      brandId: "comm",
      isJoinable: true,
      brand: { brandName: "Catalyst", name: null, orgType: "COMMUNITY" },
    }),
  );
  gateMock.mockResolvedValue({ userId: ME, error: null });
});

describe("listLiveBrandDeals", () => {
  it("lists only live joinable masters, minus held ones, A to Z by label", async () => {
    // Labels: "Acme · Glow", "Beta Co · Glow", "Lift Off", "Zen". Branded and
    // standalone deals interleave; no second A-Z run after the standalone ones.
    expect(await listLiveBrandDeals(ME)).toEqual([
      { id: "m-acme-glow", name: "Glow", brandName: "Acme" },
      { id: "m-beta-glow", name: "Glow", brandName: "Beta Co" },
      { id: "m-lift", name: "Lift Off", brandName: null },
      { id: "m-zen", name: "Zen", brandName: null },
    ]);
  });

  it("caps the query, masters first", async () => {
    await listLiveBrandDeals(ME);
    const live = prismaMock.campaign.findMany.mock.calls.find(
      ([a]) => (a as { where: { isJoinable?: boolean } }).where.isJoinable,
    )![0] as { take?: number; orderBy?: unknown };
    expect(live.take).toBe(500);
    expect(live.orderBy).toEqual([{ isMaster: "desc" }, { createdAt: "desc" }]);
  });

  it("another user, who holds no replica, sees the held deal too", async () => {
    const ids = (await listLiveBrandDeals("creator-3")).map((d) => d.id);
    expect(ids).toContain("m-held");
  });

  it("labels keep same-named deals apart", () => {
    expect(
      inspirationBrandDealOptions([
        { id: "a", name: "Glow", brandName: "Acme" },
        { id: "b", name: "Glow", brandName: "Beta Co" },
        { id: "c", name: "Zen", brandName: null },
      ]).map((o) => o.name),
    ).toEqual(["Acme · Glow", "Beta Co · Glow", "Zen"]);
  });

  it("the viewer's own deals carry the brand too, so two own 'Glow' deals differ", () => {
    expect(
      inspirationCampaignOptions([
        { id: "r1", name: "Glow", brand: { orgType: "BRAND", brandName: "Acme" } },
        { id: "r2", name: "Glow", brand: { orgType: "BRAND", brandName: "Beta Co" } },
        { id: "r3", name: "Glow", brand: null },
        { id: "r4", name: "Acme launch", brand: { orgType: "BRAND", brandName: "Acme" } },
      ]).map((o) => o.name),
    ).toEqual(["Acme · Glow", "Beta Co · Glow", "Glow", "Acme launch"]);
  });
});

describe("findLiveBrandDeal", () => {
  it.each(["m-zen", "m-acme-glow"])("%s is a live brand deal", async (id) => {
    expect(await findLiveBrandDeal(id)).toEqual({ id });
  });

  it.each([
    "my-own",
    "my-replica",
    "their-own",
    "their-branded",
    "their-replica",
    "m-invite",
    "m-archived",
    "m-community",
    "nope",
  ])("%s is not", async (id) => {
    expect(await findLiveBrandDeal(id)).toBeNull();
  });
});

describe("GET /api/inspiration/deals", () => {
  it("returns the session user's list", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.deals.map((d: { id: string }) => d.id)).toEqual([
      "m-acme-glow",
      "m-beta-glow",
      "m-lift",
      "m-zen",
    ]);
  });

  it("not Pro → the gate's answer, nothing read", async () => {
    gateMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await GET();
    expect(res.status).toBe(403);
    expect(prismaMock.campaign.findMany).not.toHaveBeenCalled();
  });
});
