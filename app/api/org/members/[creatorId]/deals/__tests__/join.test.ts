/**
 * POST /api/org/members/[creatorId]/deals/join — a community coach joins an
 * open UGC deal FOR a student (owner, 2026-11-04: "why isn't there a selector
 * of pre-existing open deals?").
 *
 * Real: the gate, the student's open list (lib/campaign/joinable-list.ts), the
 * creator's own commit (lib/campaign/finish-join-campaign.ts) and the coach's
 * account bind (lib/org/member-account-edit.ts), against the fake in
 * lib/org/__tests__/coach-world.ts. Stubbed: the admin act-as guard, Redis
 * (an in-memory counter), the cross-platform match enqueue and the join's
 * best-effort inspiration / niche side effects.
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
vi.mock("@/lib/brand-inspiration", () => ({
  autoAddBrandCreatorsAsInspirationSources: vi.fn(async () => undefined),
  syncGroupInspirationForCreator: vi.fn(async () => undefined),
}));
vi.mock("@/lib/campaign/niche-stamp", () => ({ stampCreatorNicheFromCampaign: vi.fn(async () => undefined) }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async (p: string) => `signed://${p}`) }));

import { POST } from "@/app/api/org/members/[creatorId]/deals/join/route";
import { POST as CREATE } from "@/app/api/org/members/[creatorId]/deals/route";
import { IMPERSONATION_ROUTE_CLASSES } from "@/lib/community/impersonation-route-classes";
import { assertNotImpersonatingMutation } from "@/lib/community/mutation-guard";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { DEAL_EDITABLE_FIELDS } from "@/lib/campaigns/deal-fields";
import { TRACKING_ONLY_BRAND_DEAL_MESSAGE } from "@/lib/connected-account/public-handle";
import { ACCOUNT_ON_LOCKED_DEAL } from "@/lib/org/coach-deal-copy";
import { coachEditableDeals } from "@/lib/org/member-deal-edit";
import { stampCreatorNicheFromCampaign } from "@/lib/campaign/niche-stamp";
import { fakeAccount, fakeDeal, mockPrisma, resetWorld, world } from "@/lib/org/__tests__/coach-world";

function signIn(id: string | null, role = "CREATOR") {
  mockGetServerSession.mockResolvedValue(id ? { user: { id, role } } : null);
}

function req(body: unknown, opts: { creatorId?: string; query?: string; path?: string } = {}) {
  const creatorId = opts.creatorId ?? "creator-1";
  return [
    new NextRequest(
      `http://localhost/api/org/members/${creatorId}/deals${opts.path ?? "/join"}${opts.query ?? "?orgKind=community"}`,
      {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      },
    ),
    { params: Promise.resolve({ creatorId }) },
  ] as const;
}

const join = (body: unknown, opts?: { creatorId?: string; query?: string }) => POST(...req(body, opts));
const replicasOf = (masterId: string) => world.deals.filter((d) => d.masterCampaignId === masterId);
const nothingJoined = () => expect(mockPrisma.campaign.create).not.toHaveBeenCalled();
const acc = (id: string) => world.accounts.find((a) => a.id === id)!;

beforeEach(() => {
  vi.clearAllMocks();
  resetWorld();
  world.students["creator-1"].role = "CREATOR";
  world.students["creator-2"].role = "CREATOR";
  world.deals = [
    // A brand's open deal: the brand sets the terms.
    fakeDeal({
      id: "m-brand",
      userId: "org-b",
      brandId: "org-b",
      isMaster: true,
      isJoinable: true,
      name: "Acme Glow",
      defaultHashtags: "#acme",
      dailyVideos: 2,
      paymentPerVideo: 25,
    }),
    // A standalone open deal: no brand, the joiner sets the terms.
    fakeDeal({ id: "m-open", userId: "admin-1", isMaster: true, isJoinable: true, name: "Lift Off", paymentPerVideo: 10 }),
    // Another community's open program: never on a coach's list.
    fakeDeal({ id: "m-comm", userId: "org-c2", brandId: "org-c2", isMaster: true, isJoinable: true, name: "Catalyst" }),
    // A master that is not open.
    fakeDeal({ id: "m-closed", userId: "admin-1", isMaster: true, isJoinable: false, name: "Closed" }),
    // The student's own personal deal, and one on a brand.
    fakeDeal({ id: "d-own", name: "Glow" }),
    fakeDeal({ id: "d-sponsored", name: "Acme Old", brandId: "org-b" }),
    // The community's own program row: a coach may move an account off it
    // (owner, 2026-11-10), never onto it. Another community's is locked.
    fakeDeal({ id: "d-program", name: "UGM Program", brandId: "org-c", masterCampaignId: "m-ugm" }),
    fakeDeal({ id: "d-program-2", name: "Catalyst Program", brandId: "org-c2", masterCampaignId: "m-comm" }),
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
  ];
});

describe("POST join · gate (nothing is joined on any refusal)", () => {
  it("no session -> 401", async () => {
    signIn(null);
    expect((await join({ masterId: "m-open" })).status).toBe(401);
    nothingJoined();
  });

  it("a coach of a community the student is not in -> 403", async () => {
    signIn("org-c2", "BRAND");
    expect((await join({ masterId: "m-open" })).status).toBe(403);
    nothingJoined();
  });

  it("a brand org -> 403, on either orgKind", async () => {
    signIn("org-b", "BRAND");
    expect((await join({ masterId: "m-open" }, { query: "?orgKind=brand" })).status).toBe(403);
    expect((await join({ masterId: "m-open" })).status).toBe(403);
    nothingJoined();
  });

  it("an admin 'Log in as' session -> 403 from guardAdminImpersonation", async () => {
    signIn("org-c", "BRAND");
    mockGuard.mockResolvedValueOnce(new Response(JSON.stringify({ error: "x" }), { status: 403 }));
    expect((await join({ masterId: "m-open" })).status).toBe(403);
    nothingJoined();
  });

  it("a missing or repeated orgKind -> 400", async () => {
    signIn("org-c", "BRAND");
    expect((await join({ masterId: "m-open" }, { query: "" })).status).toBe(400);
    expect((await join({ masterId: "m-open" }, { query: "?orgKind=community&orgKind=brand" })).status).toBe(400);
    nothingJoined();
  });

  it("the student themself -> 403", async () => {
    signIn("creator-1");
    world.seats = [{ userId: "creator-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    expect((await join({ masterId: "m-open" })).status).toBe(403);
    nothingJoined();
  });
});

describe("POST join · the join runs for the STUDENT", () => {
  it("a brand deal: 201, the student's replica (not the coach's), the brand's terms, no editor fields", async () => {
    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    const res = await join({ masterId: "m-brand" });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(Object.keys(body.deal).sort()).toEqual(["brandSponsored", "id", "name", "updatedAt"]);
    expect(body.deal).toMatchObject({ name: "Acme Glow", brandSponsored: true });
    expect(body.bindErrors).toEqual([]);

    const [replica] = replicasOf("m-brand");
    expect(replicasOf("m-brand")).toHaveLength(1);
    expect(replica).toMatchObject({
      id: body.deal.id,
      userId: "creator-1",
      brandId: "org-b",
      isMaster: false,
      defaultHashtags: "#acme",
      dailyVideos: 2,
      paymentPerVideo: 25,
    });
    expect(world.deals.some((d) => d.masterCampaignId === "m-brand" && d.userId === "mgr-1")).toBe(false);
    // The student is now on the brand's roster (the join's membership upsert).
    expect(world.members.has("org-b|creator-1")).toBe(true);
    // A brand deal is not the coach's to edit.
    const editable = await coachEditableDeals({ orgId: "org-c", orgKind: "COMMUNITY" }, "creator-1");
    expect(editable.map((d) => d.id)).not.toContain(body.deal.id);
  });

  it("a standalone deal: the coach's edits land on the replica, the master is untouched, and it is editable", async () => {
    signIn("org-c", "BRAND");
    const res = await join({
      masterId: "m-open",
      edits: { name: "Lift Off (Maya)", dailyVideos: 3, paymentPerVideo: 15, defaultHashtags: "#lift" },
    });
    expect(res.status).toBe(201);
    const { deal } = await res.json();
    expect(deal.brandSponsored).toBe(false);
    expect(Object.keys(deal).sort()).toEqual(["brandSponsored", "id", "updatedAt", ...DEAL_EDITABLE_FIELDS].sort());
    expect(deal).toMatchObject({ name: "Lift Off (Maya)", dailyVideos: 3, paymentPerVideo: 15, defaultHashtags: "#lift" });

    const master = world.deals.find((d) => d.id === "m-open")!;
    expect(master).toMatchObject({ name: "Lift Off", paymentPerVideo: 10, dailyVideos: 1 });
    const replica = world.deals.find((d) => d.id === deal.id)!;
    expect(replica).toMatchObject({ userId: "creator-1", masterCampaignId: "m-open", brandId: null });
    // The detail payload's editor version matches the response's.
    const editable = await coachEditableDeals({ orgId: "org-c", orgKind: "COMMUNITY" }, "creator-1");
    expect(editable.find((d) => d.id === deal.id)?.updatedAt).toBe(deal.updatedAt);
  });

  it("a second join of the same deal -> 409, one replica", async () => {
    signIn("org-c", "BRAND");
    expect((await join({ masterId: "m-brand" })).status).toBe(201);
    const again = await join({ masterId: "m-brand" });
    expect(again.status).toBe(409);
    expect((await again.json()).error).toBe("Maya is already on this UGC deal.");
    expect(replicasOf("m-brand")).toHaveLength(1);
  });

  it("two joins at once: one 201, one 409, one replica (the per-creator lock)", async () => {
    signIn("org-c", "BRAND");
    const [a, b] = await Promise.all([join({ masterId: "m-open" }), join({ masterId: "m-open" })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(replicasOf("m-open")).toHaveLength(1);
  });

  it("a brand deal with edits -> 400 'The brand sets this UGC deal's terms.', nothing joined", async () => {
    signIn("org-c", "BRAND");
    const res = await join({ masterId: "m-brand", edits: { dailyVideos: 5 } });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("The brand sets this UGC deal's terms.");
    nothingJoined();
  });

  it("a brand deal with an empty edits object is no edits: 201", async () => {
    signIn("org-c", "BRAND");
    expect((await join({ masterId: "m-brand", edits: {} })).status).toBe(201);
  });

  it("a join never counts toward the student's cap: at the cap, it still joins", async () => {
    signIn("org-c", "BRAND");
    world.caps["creator-1"] = { plan: "LITE", limit: 1 };
    expect((await join({ masterId: "m-open" })).status).toBe(201);
    // The create door, at the same cap, still refuses in the third person.
    const created = await CREATE(...req({ name: "New one" }, { path: "" }));
    expect(created.status).toBe(403);
    expect((await created.json()).error).toBe(
      "Maya is on Ripple Lite, which includes 1 UGC deal, and they have 1. They can upgrade, or you can archive one.",
    );
  });

  it.each([
    ["an unknown deal", "m-nope"],
    ["another community's program", "m-comm"],
    ["a deal that is not open", "m-closed"],
    ["the student's own personal deal", "d-own"],
  ])("%s -> 404, nothing joined", async (_l, masterId) => {
    signIn("org-c", "BRAND");
    const res = await join({ masterId });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("This UGC deal is no longer open.");
    nothingJoined();
  });

  it("a student who is not a creator account sees no open deals: 404", async () => {
    signIn("org-c", "BRAND");
    world.students["creator-1"].role = "BRAND";
    expect((await join({ masterId: "m-open" })).status).toBe(404);
    nothingJoined();
  });

  it.each([
    ["no masterId", {}],
    ["an unknown key", { masterId: "m-open", userId: "org-c" }],
    ["an unknown edit (the student's private notes)", { masterId: "m-open", edits: { notes: "x" } }],
    ["31 posts a day", { masterId: "m-open", edits: { dailyVideos: 31 } }],
    ["a negative pay", { masterId: "m-open", edits: { paymentPerVideo: -1 } }],
    ["non-JSON", "nope"],
  ])("400s %s, nothing joined", async (_l, body) => {
    signIn("org-c", "BRAND");
    expect((await join(body)).status).toBe(400);
    nothingJoined();
  });

  it("Silent: no notification; the log names the coach and the student, not the values", async () => {
    signIn("org-c", "BRAND");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    expect((await join({ masterId: "m-open", edits: { paymentPerVideo: 15 } })).status).toBe(201);
    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    const logged = info.mock.calls.flat().join(" ");
    expect(logged).toMatch(/join org=org-c actor=org-c creator=creator-1 master=m-open deal=/);
    expect(logged).not.toContain("15");
    info.mockRestore();
  });
});

describe("POST join · never LINKS a deal the student already has", () => {
  // The creator's own join re-points a same-name deal onto the master and
  // overwrites its pay. For a coach that would put a tracking-only account on
  // a brand-sponsored deal and rewrite a deal the coach can't edit.
  const RENAME_REFUSED = "Maya already has a UGC deal with this name. Rename theirs first, then join.";

  it.each([
    ["a personal deal with a tracking-only account on it", "d-own", { paymentPerVideo: 99 }],
    ["the student's own brand deal (no master)", "d-sponsored", { paymentPerVideo: 99 }],
  ])("%s, same name as a brand deal -> 409, the row and its accounts untouched", async (_l, dealId, over) => {
    signIn("org-c", "BRAND");
    const before = Object.assign(world.deals.find((d) => d.id === dealId)!, { name: "Acme Glow", ...over });
    acc("acc-track").campaignId = dealId;
    const snapshot = { ...before };
    const res = await join({ masterId: "m-brand" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(RENAME_REFUSED);
    expect(world.deals.find((d) => d.id === dealId)).toEqual(snapshot);
    expect(acc("acc-track").campaignId).toBe(dealId);
    expect(replicasOf("m-brand")).toHaveLength(0);
    nothingJoined();
  });

  it("a standalone deal: the student's own same-name deal keeps its pay", async () => {
    signIn("org-c", "BRAND");
    Object.assign(world.deals.find((d) => d.id === "d-own")!, { name: "Lift Off", paymentPerVideo: 99 });
    const res = await join({ masterId: "m-open", edits: { dailyVideos: 4 } });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(RENAME_REFUSED);
    expect(world.deals.find((d) => d.id === "d-own")).toMatchObject({ paymentPerVideo: 99, masterCampaignId: null });
  });

  it("an EDITED name that matches one of theirs is refused the same way", async () => {
    signIn("org-c", "BRAND");
    const res = await join({ masterId: "m-open", edits: { name: "Glow" } });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(RENAME_REFUSED);
    expect(world.deals.find((d) => d.id === "d-own")).toMatchObject({ name: "Glow", masterCampaignId: null });
    nothingJoined();
  });

  it("renaming theirs first makes the join a plain create", async () => {
    signIn("org-c", "BRAND");
    Object.assign(world.deals.find((d) => d.id === "d-own")!, { name: "Lift Off" });
    expect((await join({ masterId: "m-open" })).status).toBe(409);
    world.deals.find((d) => d.id === "d-own")!.name = "Lift Off (mine)";
    expect((await join({ masterId: "m-open" })).status).toBe(201);
    expect(replicasOf("m-open")).toHaveLength(1);
  });
});

describe("POST join · a retry after a half-finished join", () => {
  it("the replica committed, a post-commit step threw: the retry binds the accounts instead of 409", async () => {
    signIn("org-c", "BRAND");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(stampCreatorNicheFromCampaign).mockRejectedValueOnce(new Error("stamp down"));
    await expect(join({ masterId: "m-open", accountIds: ["acc-login"] })).rejects.toThrow("stamp down");
    expect(replicasOf("m-open")).toHaveLength(1);
    expect(acc("acc-login").campaignId).toBeNull();

    const retry = await join({ masterId: "m-open", accountIds: ["acc-login", "acc-track"] });
    expect(retry.status).toBe(201);
    const { deal, bindErrors } = await retry.json();
    expect(bindErrors).toEqual([]);
    expect(deal.id).toBe(replicasOf("m-open")[0].id);
    expect(replicasOf("m-open")).toHaveLength(1);
    expect(acc("acc-login").campaignId).toBe(deal.id);
    expect(acc("acc-track").campaignId).toBe(deal.id);
    error.mockRestore();
  });

  it("a brand replica binds on the retry too, and a tracking-only account is still refused per account", async () => {
    signIn("org-c", "BRAND");
    expect((await join({ masterId: "m-brand" })).status).toBe(201);
    const retry = await join({ masterId: "m-brand", accountIds: ["acc-login", "acc-track"] });
    expect(retry.status).toBe(201);
    const { deal, bindErrors } = await retry.json();
    expect(Object.keys(deal).sort()).toEqual(["brandSponsored", "id", "name", "updatedAt"]);
    expect(bindErrors).toEqual([{ accountId: "acc-track", error: TRACKING_ONLY_BRAND_DEAL_MESSAGE }]);
    expect(acc("acc-login").campaignId).toBe(deal.id);
    expect(replicasOf("m-brand")).toHaveLength(1);
  });

  it("a retry with no accounts has nothing to do: still 409", async () => {
    signIn("org-c", "BRAND");
    expect((await join({ masterId: "m-open" })).status).toBe(201);
    expect((await join({ masterId: "m-open" })).status).toBe(409);
  });
});

describe("POST join · a retry binds only on a deal the coach could have joined", () => {
  it.each([
    ["another community's program", "m-comm"],
    ["a master that is not open", "m-closed"],
  ])("a replica of %s the student holds -> 404, no account moves", async (_l, masterId) => {
    signIn("org-c", "BRAND");
    world.deals.push(fakeDeal({ id: "r-held", name: "Held", masterCampaignId: masterId, paymentPerVideo: 99 }));
    const res = await join({ masterId, accountIds: ["acc-login", "acc-on-own"] });
    expect(res.status).toBe(404);
    expect(acc("acc-login").campaignId).toBeNull();
    expect(acc("acc-on-own").campaignId).toBe("d-own");
  });

  it("the student's own brand replica of a master closed since: 404, nothing moves onto the brand deal", async () => {
    signIn("org-c", "BRAND");
    world.deals.find((d) => d.id === "m-brand")!.isJoinable = false;
    world.deals.push(fakeDeal({ id: "r-brand-self", name: "Acme Glow", brandId: "org-b", masterCampaignId: "m-brand" }));
    const res = await join({ masterId: "m-brand", accountIds: ["acc-login", "acc-on-own"] });
    expect(res.status).toBe(404);
    expect(acc("acc-login").campaignId).toBeNull();
    expect(acc("acc-on-own").campaignId).toBe("d-own");
  });

  it("a held brand deal with edits -> 400 'The brand sets this UGC deal's terms.', nothing moves", async () => {
    signIn("org-c", "BRAND");
    expect((await join({ masterId: "m-brand" })).status).toBe(201);
    const res = await join({ masterId: "m-brand", edits: { name: "X" }, accountIds: ["acc-login"] });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("The brand sets this UGC deal's terms.");
    expect(acc("acc-login").campaignId).toBeNull();
  });

  it("a retry with OTHER edits is not a retry: 409, the replica keeps its terms, no account moves", async () => {
    signIn("org-c", "BRAND");
    expect((await join({ masterId: "m-open", edits: { paymentPerVideo: 15 } })).status).toBe(201);
    const res = await join({ masterId: "m-open", edits: { paymentPerVideo: 999 }, accountIds: ["acc-login"] });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("Maya is already on this UGC deal.");
    expect(replicasOf("m-open")[0].paymentPerVideo).toBe(15);
    expect(acc("acc-login").campaignId).toBeNull();
  });

  it("a retry with the SAME edits binds", async () => {
    signIn("org-c", "BRAND");
    const edits = { name: "Lift Off (Maya)", paymentPerVideo: 15, viewBonuses: [{ views: 1000, bonus: 5 }] };
    expect((await join({ masterId: "m-open", edits })).status).toBe(201);
    const res = await join({ masterId: "m-open", edits, accountIds: ["acc-login"] });
    expect(res.status).toBe(201);
    expect(acc("acc-login").campaignId).toBe(replicasOf("m-open")[0].id);
  });

  it("two joins at once with other edits: one 201, one 409, the first one's terms", async () => {
    signIn("org-c", "BRAND");
    const [a, b] = await Promise.all([
      join({ masterId: "m-open", edits: { name: "A1" }, accountIds: ["acc-login"] }),
      join({ masterId: "m-open", edits: { name: "B1" }, accountIds: ["acc-on-own"] }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(replicasOf("m-open")).toHaveLength(1);
    const won = a.status === 201 ? { name: "A1", acc: "acc-login" } : { name: "B1", acc: "acc-on-own" };
    expect(replicasOf("m-open")[0].name).toBe(won.name);
    expect(acc(won.acc).campaignId).toBe(replicasOf("m-open")[0].id);
  });

  it("two joins at once with the same accounts: both 201, no false 'changed' bind error", async () => {
    signIn("org-c", "BRAND");
    const [a, b] = await Promise.all([
      join({ masterId: "m-open", accountIds: ["acc-login", "acc-on-own"] }),
      join({ masterId: "m-open", accountIds: ["acc-login", "acc-on-own"] }),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect((await a.json()).bindErrors).toEqual([]);
    expect((await b.json()).bindErrors).toEqual([]);
    const [replica] = replicasOf("m-open");
    expect(replicasOf("m-open")).toHaveLength(1);
    expect(acc("acc-login").campaignId).toBe(replica.id);
    expect(acc("acc-on-own").campaignId).toBe(replica.id);
  });
});

describe("POST join · a same-name deal made after the check", () => {
  it("the in-transaction link refusal holds: 409, their deal is not re-pointed", async () => {
    signIn("org-c", "BRAND");
    Object.assign(world.deals.find((d) => d.id === "d-own")!, { name: "Lift Off", paymentPerVideo: 99 });
    // The held and same-name checks miss it, as if it was made just after them.
    mockPrisma.campaign.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    const res = await join({ masterId: "m-open" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("Maya already has a UGC deal with this name. Rename theirs first, then join.");
    expect(world.deals.find((d) => d.id === "d-own")).toMatchObject({ paymentPerVideo: 99, masterCampaignId: null });
    expect(replicasOf("m-open")).toHaveLength(0);
  });

  it("a unique-name violation at the insert is 409, not 500", async () => {
    signIn("org-c", "BRAND");
    mockPrisma.campaign.create.mockRejectedValueOnce(Object.assign(new Error("Unique constraint"), { code: "P2002" }));
    const res = await join({ masterId: "m-open" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("Maya already has a UGC deal with this name. Rename theirs first, then join.");
  });
});

describe("POST join · accounts", () => {
  it("a brand deal: a tracking-only account is refused BEFORE the join: 403, nothing joined", async () => {
    signIn("org-c", "BRAND");
    const res = await join({ masterId: "m-brand", accountIds: ["acc-login", "acc-track"] });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(TRACKING_ONLY_BRAND_DEAL_MESSAGE);
    expect(acc("acc-login").campaignId).toBeNull();
    expect(acc("acc-track").campaignId).toBeNull();
    nothingJoined();
  });

  it("a brand deal: the login account binds", async () => {
    signIn("org-c", "BRAND");
    const res = await join({ masterId: "m-brand", accountIds: ["acc-login"] });
    expect(res.status).toBe(201);
    const { deal, bindErrors } = await res.json();
    expect(bindErrors).toEqual([]);
    expect(acc("acc-login").campaignId).toBe(deal.id);
    expect(replicasOf("m-brand")).toHaveLength(1);
  });

  it("a standalone deal takes a tracking-only account", async () => {
    signIn("org-c", "BRAND");
    const res = await join({ masterId: "m-open", accountIds: ["acc-track"] });
    const { deal, bindErrors } = await res.json();
    expect(bindErrors).toEqual([]);
    expect(acc("acc-track").campaignId).toBe(deal.id);
  });

  it("an account on another of the student's deals moves to the joined one", async () => {
    signIn("org-c", "BRAND");
    const res = await join({ masterId: "m-brand", accountIds: ["acc-on-own"] });
    const { deal, bindErrors } = await res.json();
    expect(bindErrors).toEqual([]);
    expect(acc("acc-on-own").campaignId).toBe(deal.id);
  });

  it.each([
    ["an account on another community's program row", "acc-on-program-2", 403, ACCOUNT_ON_LOCKED_DEAL],
    ["another student's account", "acc-sam", 404, "Account not found"],
    ["an unknown id", "acc-nope", 404, "Account not found"],
  ])("%s is refused BEFORE the join, as the create does: nothing joined", async (_l, accountId, status, error) => {
    signIn("org-c", "BRAND");
    const res = await join({ masterId: "m-open", accountIds: ["acc-login", accountId] });
    expect(res.status).toBe(status);
    expect((await res.json()).error).toBe(error);
    expect(acc("acc-login").campaignId).toBeNull();
    expect(acc("acc-on-program-2").campaignId).toBe("d-program-2");
    nothingJoined();
  });

  it("an account on THIS community's program row moves to the joined deal (owner, 2026-11-10)", async () => {
    signIn("org-c", "BRAND");
    const res = await join({ masterId: "m-open", accountIds: ["acc-on-program"] });
    expect(res.status).toBe(201);
    const { deal, bindErrors } = await res.json();
    expect(bindErrors).toEqual([]);
    expect(acc("acc-on-program").campaignId).toBe(deal.id);
  });

  // 2026-11-04: a coach may link an account to, or move it off, any of the
  // student's active deals, a brand's included (never a community's program row).
  it("an account on a brand deal moves onto the joined deal", async () => {
    signIn("org-c", "BRAND");
    const res = await join({ masterId: "m-open", accountIds: ["acc-on-brand"] });
    expect(res.status).toBe(201);
    const { deal, bindErrors } = await res.json();
    expect(bindErrors).toEqual([]);
    expect(acc("acc-on-brand").campaignId).toBe(deal.id);
  });

  it("a bind that throws is reported, and the join stays", async () => {
    signIn("org-c", "BRAND");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mockPrisma.connectedAccount.updateMany.mockRejectedValueOnce(new Error("db down"));
    const res = await join({ masterId: "m-open", accountIds: ["acc-login"] });
    expect(res.status).toBe(201);
    expect((await res.json()).bindErrors).toEqual([
      { accountId: "acc-login", error: "This account could not be added. Try again." },
    ]);
    expect(replicasOf("m-open")).toHaveLength(1);
    error.mockRestore();
  });
});

describe("POST join · rate limit (30 an hour per coach, shared with the create)", () => {
  it("the 31st write in the hour is 429, and another coach is not limited", async () => {
    signIn("org-c", "BRAND");
    for (let i = 0; i < 15; i++) expect((await join({})).status).toBe(400);
    for (let i = 0; i < 15; i++) expect((await CREATE(...req({}, { path: "" }))).status).toBe(400);
    const res = await join({ masterId: "m-open" });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("3600");
    nothingJoined();

    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    expect((await join({ masterId: "m-open" })).status).toBe(201);
  });
});

describe("View-as", () => {
  it("is mutation-only, exports only POST, and the middleware 403s it", async () => {
    expect(IMPERSONATION_ROUTE_CLASSES["app/api/org/members/[creatorId]/deals/join/route.ts"]).toBe(
      "mutation-only (middleware-blocked)",
    );
    const mod = await import("@/app/api/org/members/[creatorId]/deals/join/route");
    expect(Object.keys(mod)).toEqual(["POST"]);
    const blocked = assertNotImpersonatingMutation(
      new NextRequest("http://localhost/api/org/members/creator-1/deals/join?orgKind=community", {
        method: "POST",
        headers: { cookie: `${IMPERSONATION_COOKIE}=tok` },
      }),
    );
    expect(blocked?.status).toBe(403);
  });
});
