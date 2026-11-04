/**
 * GET /api/org/members/[creatorId]/joinable — the open UGC deals a STUDENT can
 * join, for a community coach's "Join a UGC deal" tab.
 *
 * Real: the gate and the creator's own list rules (lib/campaign/joinable-list.ts)
 * against lib/org/__tests__/coach-world.ts. Stubbed: logo signing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("@/lib/org/__tests__/coach-world")).mockPrisma }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async (p: string) => `signed://${p}`) }));

import { GET } from "@/app/api/org/members/[creatorId]/joinable/route";
import { IMPERSONATION_ROUTE_CLASSES } from "@/lib/community/impersonation-route-classes";
import type { JoinableDeal } from "@/lib/org/coach-joinable-types";
import { fakeDeal, resetWorld, world } from "@/lib/org/__tests__/coach-world";

function signIn(id: string | null, role = "CREATOR") {
  mockGetServerSession.mockResolvedValue(id ? { user: { id, role } } : null);
}

function list(opts: { creatorId?: string; query?: string } = {}) {
  const creatorId = opts.creatorId ?? "creator-1";
  return GET(new NextRequest(`http://localhost/api/org/members/${creatorId}/joinable${opts.query ?? "?orgKind=community"}`), {
    params: Promise.resolve({ creatorId }),
  });
}

const ids = async (res: Response) => ((await res.json()).deals as JoinableDeal[]).map((d) => d.id);

beforeEach(() => {
  vi.clearAllMocks();
  resetWorld();
  world.students["creator-1"].role = "CREATOR";
  world.students["creator-2"].role = "CREATOR";
  world.deals = [
    fakeDeal({
      id: "m-brand",
      userId: "org-b",
      brandId: "org-b",
      isMaster: true,
      isJoinable: true,
      name: "Acme Glow",
      logo: "logos/acme.png",
      defaultHashtags: "#acme",
      dailyVideos: 2,
      paymentPerVideo: 25,
      viewBonuses: [{ views: 50_000, bonus: 20 }, { views: 10_000, bonus: 5 }],
    }),
    fakeDeal({ id: "m-open", userId: "admin-1", isMaster: true, isJoinable: true, name: "Lift Off", paymentPerVideo: 10 }),
    fakeDeal({ id: "m-held", userId: "admin-1", isMaster: true, isJoinable: true, name: "Held" }),
    fakeDeal({ id: "m-comm", userId: "org-c2", brandId: "org-c2", isMaster: true, isJoinable: true, name: "Catalyst" }),
    fakeDeal({ id: "m-closed", userId: "admin-1", isMaster: true, isJoinable: false, name: "Closed" }),
    fakeDeal({ id: "m-archived", userId: "admin-1", isMaster: true, isJoinable: true, name: "Old", archivedAt: new Date() }),
    // The student already holds m-held; creator-2 holds m-open.
    fakeDeal({ id: "r-held", name: "Held", masterCampaignId: "m-held" }),
    fakeDeal({ id: "r-sam", userId: "creator-2", name: "Lift Off", masterCampaignId: "m-open" }),
  ];
});

describe("GET joinable · gate", () => {
  it.each([
    ["no session", () => signIn(null), 401],
    ["a coach of a community the student is not in", () => signIn("org-c2", "BRAND"), 403],
    ["a brand org", () => signIn("org-b", "BRAND"), 403],
  ])("%s -> %s", async (_l, setup, status) => {
    setup();
    expect((await list()).status).toBe(status);
  });

  it("a brand org that has the student, asking orgKind=brand -> 403", async () => {
    signIn("org-b", "BRAND");
    const res = await list({ query: "?orgKind=brand" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Forbidden" });
  });

  it("a missing or repeated orgKind -> 400", async () => {
    signIn("org-c", "BRAND");
    expect((await list({ query: "" })).status).toBe(400);
    expect((await list({ query: "?orgKind=community&orgKind=brand" })).status).toBe(400);
  });

  it("the student themself -> 403", async () => {
    signIn("creator-1");
    world.seats = [{ userId: "creator-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    expect((await list()).status).toBe(403);
  });
});

describe("GET joinable · the student's open deals", () => {
  it("open masters minus the student's own and minus communities; computed for the student, not the coach", async () => {
    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    const res = await list();
    expect(res.status).toBe(200);
    // m-held: the student holds it. m-comm: a community. m-closed / m-archived: not open.
    // m-open stays: another student holding it does not hide it from this one.
    expect((await ids(res)).sort()).toEqual(["m-brand", "m-open"]);
    expect((await ids(await list({ creatorId: "creator-2" }))).sort()).toEqual(["m-brand", "m-held"]);
  });

  it("each row is the contract's JoinableDeal: the card, whether the brand sets the terms, hashtags and posts per day", async () => {
    signIn("org-c", "BRAND");
    const { deals } = (await (await list()).json()) as { deals: JoinableDeal[] };
    const brand = deals.find((d) => d.id === "m-brand")!;
    expect(Object.keys(brand).sort()).toEqual(
      [
        "id",
        "name",
        "description",
        "color",
        "logoUrl",
        "brandLabel",
        "niche",
        "brandSponsored",
        "paymentPerVideo",
        "basePayMinViews",
        "cpmRate",
        "cpmViewUnit",
        "cpmCapViews",
        "viewBonuses",
        "defaultHashtags",
        "dailyVideos",
        // The rest of the master's pay (DEAL_EDITABLE_FIELDS).
        "viewBonusMode",
        "cpmTiers",
        "cpmMode",
        "cpmMinViews",
        "tierEvaluationMode",
        "viewAggregationMode",
        "viewFreezeDays",
        "retainerEnabled",
        "retainerAmount",
        "flatRateEnabled",
        "flatRateAmount",
      ].sort(),
    );
    expect(brand).toMatchObject({
      name: "Acme Glow",
      brandLabel: "Acme",
      brandSponsored: true,
      logoUrl: "signed://logos/acme.png",
      paymentPerVideo: 25,
      viewBonuses: [{ views: 10_000, bonus: 5 }, { views: 50_000, bonus: 20 }],
      defaultHashtags: "#acme",
      dailyVideos: 2,
      niche: null,
    });
    expect(deals.find((d) => d.id === "m-open")).toMatchObject({
      brandLabel: "Ripple UGC deal",
      brandSponsored: false,
      logoUrl: null,
    });
  });

  it("carries EVERY pay value of the master, so the coach's form shows what the replica will get", async () => {
    signIn("org-c", "BRAND");
    Object.assign(world.deals.find((d) => d.id === "m-open")!, {
      viewBonusMode: "ADD",
      cpmRate: 2,
      cpmMode: "REPLACE",
      cpmMinViews: 5000,
      cpmTiers: [{ views: 10_000, ratePerUnit: 3 }],
      tierEvaluationMode: "COMBINED_FLAT",
      viewAggregationMode: "COMBINED",
      viewFreezeDays: 30,
      retainerEnabled: true,
      retainerAmount: 500,
      flatRateEnabled: true,
      flatRateAmount: 75,
    });
    const { deals } = (await (await list()).json()) as { deals: JoinableDeal[] };
    expect(deals.find((d) => d.id === "m-open")).toMatchObject({
      viewBonusMode: "ADD",
      cpmMode: "REPLACE",
      cpmMinViews: 5000,
      cpmTiers: [{ views: 10_000, ratePerUnit: 3 }],
      tierEvaluationMode: "COMBINED_FLAT",
      viewAggregationMode: "COMBINED",
      viewFreezeDays: 30,
      retainerEnabled: true,
      retainerAmount: 500,
      flatRateEnabled: true,
      flatRateAmount: 75,
    });
    // An untouched master: the schema defaults, tiers as an empty list.
    expect(deals.find((d) => d.id === "m-brand")).toMatchObject({
      viewBonusMode: "REPLACE",
      cpmTiers: [],
      viewFreezeDays: null,
      retainerEnabled: false,
      retainerAmount: null,
    });
  });

  it("a student who is not a creator account has no open deals", async () => {
    signIn("org-c", "BRAND");
    world.students["creator-1"].role = "BRAND";
    expect(await ids(await list())).toEqual([]);
  });
});

describe("View-as", () => {
  it("is a session-org read, exports only GET", async () => {
    expect(IMPERSONATION_ROUTE_CLASSES["app/api/org/members/[creatorId]/joinable/route.ts"]).toMatch(/^exempt: /);
    const mod = await import("@/app/api/org/members/[creatorId]/joinable/route");
    expect(Object.keys(mod)).toEqual(["GET"]);
  });
});
