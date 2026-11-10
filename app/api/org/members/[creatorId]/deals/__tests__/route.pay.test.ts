/**
 * POST /api/org/members/[creatorId]/deals — "Create your own" in a coach's Add
 * a UGC deal popup: name, posts per day, hashtags, the pay and the accounts in
 * ONE request (owner, 2026-11-04: "you need to fit the other stuff in one
 * component popup").
 *
 * Real: the gate, createCreatorDeal + applyCreatorDealPatch (the student's own
 * write path) and the coach's account bind, against lib/org/__tests__/coach-world.ts.
 * Stubbed: the admin act-as guard, Redis and the cross-platform match enqueue.
 * route.test.ts covers the gate, the cap and the name rules of the same POST.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

const mockGuard = vi.hoisted(() => vi.fn(async (): Promise<Response | null> => null));
vi.mock("@/lib/admin/impersonation", async (orig) => ({
  ...(await orig<typeof import("@/lib/admin/impersonation")>()),
  guardAdminImpersonation: () => mockGuard(),
}));

vi.mock("@/lib/prisma", async () => ({ prisma: (await import("@/lib/org/__tests__/coach-world")).mockPrisma }));
vi.mock("@/lib/rate-limit", async () => ({
  checkRateLimit: (await import("@/lib/org/__tests__/coach-world")).fakeCheckRateLimit,
}));
vi.mock("@/lib/plan", async (orig) => {
  const real = await orig<typeof import("@/lib/plan")>();
  const { fakeDealCapStatus } = await import("@/lib/org/__tests__/coach-world");
  return {
    ...real,
    canCreateCampaign: async (userId: string) => {
      const cap = (await fakeDealCapStatus(userId)) as Parameters<typeof real.dealCapRefusalReason>[0];
      return cap.allowed ? { allowed: true } : { allowed: false, reason: real.dealCapRefusalReason(cap), cap };
    },
    dealCapStatus: fakeDealCapStatus,
  };
});
vi.mock("@/lib/matching/trigger", () => ({ triggerMatchIfCampaignCrossPlatform: vi.fn(async () => undefined) }));
// The inspiration step the student's own attach runs (tested with that route).
const mockInspiration = vi.hoisted(() => vi.fn(async (..._a: unknown[]): Promise<string[]> => []));
vi.mock("@/lib/accounts/account-move-inspiration", () => ({
  syncInspirationAfterAccountMove: (...a: unknown[]) => mockInspiration(...a),
}));

import { POST } from "@/app/api/org/members/[creatorId]/deals/route";
import { DEAL_EDITABLE_FIELDS } from "@/lib/campaigns/deal-fields";
import { FLAT_DECREASING_RATE_MESSAGE } from "@/lib/pay-validation";
import { ACCOUNT_ON_LOCKED_DEAL } from "@/lib/org/coach-deal-copy";
import { coachEditableDeals, DEAL_CHANGED_MESSAGE } from "@/lib/org/member-deal-edit";
import { fakeAccount, fakeDeal, mockPrisma, resetWorld, world } from "@/lib/org/__tests__/coach-world";

function signIn(id: string | null, role = "CREATOR") {
  mockGetServerSession.mockResolvedValue(id ? { user: { id, role } } : null);
}

function create(body: unknown, creatorId = "creator-1") {
  return POST(
    new NextRequest(`http://localhost/api/org/members/${creatorId}/deals?orgKind=community`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ creatorId }) },
  );
}

const BASE = { name: "Glow Serum", dailyVideos: 2, defaultHashtags: "#glow" };
const PAY = {
  paymentPerVideo: 20,
  basePayMinViews: 500,
  viewBonuses: [{ views: 10_000, bonus: 15 }],
  cpmRate: 2,
  cpmViewUnit: 1000,
  retainerEnabled: true,
  retainerAmount: 100,
};

const nothingCreated = () => expect(mockPrisma.campaign.create).not.toHaveBeenCalled();
const acc = (id: string) => world.accounts.find((a) => a.id === id)!;

beforeEach(() => {
  vi.clearAllMocks();
  resetWorld();
  signIn("org-c", "BRAND");
  world.deals = [
    fakeDeal({ id: "d-own", name: "Glow" }),
    fakeDeal({ id: "d-sponsored", name: "Acme", brandId: "org-b" }),
    // The community's own program row: a coach may move an account off it
    // (owner, 2026-11-10), never onto it. Another community's is locked.
    fakeDeal({ id: "d-program", name: "UGM Program", brandId: "org-c" }),
    fakeDeal({ id: "d-program-2", name: "Catalyst Program", brandId: "org-c2" }),
  ];
  world.accounts = [
    fakeAccount({ id: "acc-login", username: "maya" }),
    fakeAccount({
      id: "acc-track",
      platform: "TIKTOK",
      username: "maya.tt",
      provider: "PUBLIC_HANDLE",
      accessToken: "",
      platformUserId: "handle:maya.tt",
    }),
    fakeAccount({ id: "acc-on-own", platform: "YOUTUBE", username: "mayayt", campaignId: "d-own" }),
    fakeAccount({ id: "acc-on-brand", platform: "YOUTUBE", username: "mayabrand", campaignId: "d-sponsored" }),
    fakeAccount({ id: "acc-on-program", platform: "TIKTOK", username: "mayaugm", campaignId: "d-program" }),
    fakeAccount({ id: "acc-on-program-2", platform: "INSTAGRAM", username: "mayacat", campaignId: "d-program-2" }),
    fakeAccount({ id: "acc-sam", userId: "creator-2", username: "sam" }),
    fakeAccount({ id: "acc-fb-1", platform: "FACEBOOK", username: "Maya Page" }),
    fakeAccount({ id: "acc-fb-2", platform: "FACEBOOK", username: "Maya Page 2" }),
  ];
});

describe("POST create · pay and accounts in one request", () => {
  it("201: the student's deal with its pay, and the picked accounts on it (one on another deal moves)", async () => {
    const res = await create({ ...BASE, ...PAY, accountIds: ["acc-login", "acc-track", "acc-on-own"] });
    expect(res.status).toBe(201);
    const { deal, bindErrors } = await res.json();
    expect(bindErrors).toEqual([]);
    expect(Object.keys(deal).sort()).toEqual(["id", "updatedAt", ...DEAL_EDITABLE_FIELDS].sort());
    expect(deal).toMatchObject({ ...BASE, ...PAY });

    const row = world.deals.find((d) => d.id === deal.id)!;
    expect(row).toMatchObject({ userId: "creator-1", brandId: null, isMaster: false, ...PAY });
    for (const id of ["acc-login", "acc-track", "acc-on-own"]) expect(acc(id).campaignId).toBe(deal.id);
    // The version the editor opens with is the stored one, after the pay write.
    const terms = await coachEditableDeals({ orgId: "org-c", orgKind: "COMMUNITY" }, "creator-1");
    expect(terms.find((t) => t.id === deal.id)?.updatedAt).toBe(deal.updatedAt);
  });

  it("no pay and no accounts is today's create: one write, bindErrors empty", async () => {
    const res = await create(BASE);
    expect(res.status).toBe(201);
    expect((await res.json()).bindErrors).toEqual([]);
    expect(mockPrisma.campaign.updateMany).not.toHaveBeenCalled();
  });

  it("a COMBINED_FLAT rate that steps down -> 400 before any deal is made", async () => {
    const res = await create({
      ...BASE,
      tierEvaluationMode: "COMBINED_FLAT",
      cpmRate: 5,
      cpmTiers: [{ views: 10_000, ratePerUnit: 3 }],
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(FLAT_DECREASING_RATE_MESSAGE);
    nothingCreated();
  });

  it.each([
    ["a negative pay", { paymentPerVideo: -1 }],
    ["duplicate bonus thresholds", { viewBonuses: [{ views: 10, bonus: 1 }, { views: 10, bonus: 2 }] }],
    ["an unknown pay mode", { cpmMode: "SOMETIMES" }],
    ["a non-array accountIds", { accountIds: "acc-login" }],
  ])("400s %s, nothing created", async (_l, extra) => {
    expect((await create({ ...BASE, ...extra })).status).toBe(400);
    nothingCreated();
  });

  it.each([
    ["an account on another community's program row", ["acc-on-program-2"], 403, ACCOUNT_ON_LOCKED_DEAL],
    ["another student's account", ["acc-sam"], 404, "Account not found"],
    ["an unknown account", ["acc-nope"], 404, "Account not found"],
    ["two Facebook Pages", ["acc-fb-1", "acc-fb-2"], 409, null],
  ])("%s -> %s before any deal is made, nothing moved", async (_l, accountIds, status, message) => {
    const res = await create({ ...BASE, ...PAY, accountIds: [...accountIds, "acc-login"] });
    expect(res.status).toBe(status);
    if (message) expect((await res.json()).error).toBe(message);
    nothingCreated();
    expect(acc("acc-login").campaignId).toBeNull();
    expect(acc("acc-on-program-2").campaignId).toBe("d-program-2");
  });

  it("an account on THIS community's program row moves onto the new deal (owner, 2026-11-10)", async () => {
    const res = await create({ ...BASE, accountIds: ["acc-on-program"] });
    expect(res.status).toBe(201);
    const { deal, bindErrors } = await res.json();
    expect(bindErrors).toEqual([]);
    expect(acc("acc-on-program").campaignId).toBe(deal.id);
  });

  // 2026-11-04: a brand deal is no longer one the coach can't change.
  it("an account on a brand deal moves onto the new deal", async () => {
    const res = await create({ ...BASE, accountIds: ["acc-on-brand"] });
    expect(res.status).toBe(201);
    const { deal, bindErrors } = await res.json();
    expect(bindErrors).toEqual([]);
    expect(acc("acc-on-brand").campaignId).toBe(deal.id);
  });

  it("one Facebook Page binds", async () => {
    const res = await create({ ...BASE, accountIds: ["acc-fb-1"] });
    expect(res.status).toBe(201);
    expect(acc("acc-fb-1").campaignId).toBe((await res.json()).deal.id);
  });

  it("at the student's cap: the third-person DEAL_CAP sentence, and no account moves", async () => {
    world.caps["creator-1"] = { plan: "LITE", limit: 1 };
    const res = await create({ ...BASE, ...PAY, accountIds: ["acc-login", "acc-on-own"] });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "Maya is on Ripple Lite, which includes 1 UGC deal, and they have 1. They can upgrade, or you can archive one.",
      code: "DEAL_CAP",
    });
    nothingCreated();
    expect(acc("acc-login").campaignId).toBeNull();
    expect(acc("acc-on-own").campaignId).toBe("d-own");
  });

  it("a bind that loses a race after the create is reported, and the deal stays", async () => {
    // The pre-check sees the account free; by the bind it is on another
    // community's program row (the student joined it meanwhile).
    const findFirst = mockPrisma.connectedAccount.findFirst.getMockImplementation()!;
    let reads = 0;
    mockPrisma.connectedAccount.findFirst.mockImplementation(async (args) => {
      if (++reads === 2) acc("acc-login").campaignId = "d-program-2";
      return findFirst(args);
    });
    const res = await create({ ...BASE, accountIds: ["acc-login"] });
    expect(res.status).toBe(201);
    const { deal, bindErrors } = await res.json();
    expect(bindErrors).toEqual([{ accountId: "acc-login", error: ACCOUNT_ON_LOCKED_DEAL }]);
    expect(world.deals.some((d) => d.id === deal.id)).toBe(true);
    mockPrisma.connectedAccount.findFirst.mockImplementation(findFirst);
  });

  it("the pay write loses its compare-and-set: 201 with payError, the deal stays with default pay, accounts still bind", async () => {
    // The create is a campaign.create; the pay is the one updateMany after it.
    mockPrisma.campaign.updateMany.mockImplementationOnce(async () => ({ count: 0 }));
    const res = await create({ ...BASE, ...PAY, accountIds: ["acc-login"] });
    expect(res.status).toBe(201);
    const { deal, bindErrors, payError } = await res.json();
    expect(payError).toBe(DEAL_CHANGED_MESSAGE);
    expect(bindErrors).toEqual([]);
    expect(deal).toMatchObject({ name: BASE.name, paymentPerVideo: null, retainerEnabled: false });
    expect(world.deals.find((d) => d.id === deal.id)).toMatchObject({ paymentPerVideo: null, retainerEnabled: false });
    expect(acc("acc-login").campaignId).toBe(deal.id);
  });

  it("the student leaves the roster between the create and the pay: 201 with payError, the deal keeps default pay", async () => {
    const createImpl = mockPrisma.campaign.create.getMockImplementation()!;
    mockPrisma.campaign.create.mockImplementationOnce(async (args) => {
      const row = await createImpl(args);
      world.members.delete("org-c|creator-1");
      return row;
    });
    const res = await create({ ...BASE, ...PAY });
    expect(res.status).toBe(201);
    const { deal, payError } = await res.json();
    expect(payError).toBe(DEAL_CHANGED_MESSAGE);
    expect(world.deals.find((d) => d.id === deal.id)).toMatchObject({ paymentPerVideo: null, retainerEnabled: false });
  });

  it("a pay that saves has no payError key", async () => {
    const body = await (await create({ ...BASE, ...PAY })).json();
    expect(body).not.toHaveProperty("payError");
  });

  it("the pay is the coach's create, logged by field name, never by value", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    expect((await create({ ...BASE, paymentPerVideo: 37 })).status).toBe(201);
    const logged = info.mock.calls.flat().join(" ");
    expect(logged).toMatch(/create org=org-c actor=org-c creator=creator-1 deal=\S+ pay=paymentPerVideo/);
    expect(logged).not.toContain("37");
    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    info.mockRestore();
  });
});
