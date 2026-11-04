/**
 * POST /api/org/members/[creatorId]/deals — a community coach adds a personal
 * UGC deal FOR a student (owner, 2026-11-03: "add deals").
 *
 * The gate and the create run for real: requireOrgMemberGate, then
 * lib/campaigns/deal-write.ts `createCreatorDeal` (cap check and create in one
 * transaction under the student's deal-cap lock) against the fake in
 * lib/org/__tests__/coach-world.ts. The plan cap reads the world: the student's
 * own active personal deals against `world.caps`. Stubbed: the admin act-as
 * guard and Redis (an in-memory counter stands in for checkRateLimit).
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
const mockCanCreate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/plan", async (orig) => {
  const real = await orig<typeof import("@/lib/plan")>();
  const { fakeDealCapStatus } = await import("@/lib/org/__tests__/coach-world");
  mockCanCreate.mockImplementation(async (userId: string) => {
    const cap = (await fakeDealCapStatus(userId)) as Parameters<typeof real.dealCapRefusalReason>[0];
    return cap.allowed ? { allowed: true } : { allowed: false, reason: real.dealCapRefusalReason(cap), cap };
  });
  return { ...real, canCreateCampaign: mockCanCreate, dealCapStatus: fakeDealCapStatus };
});

import { POST } from "@/app/api/org/members/[creatorId]/deals/route";
import { IMPERSONATION_ROUTE_CLASSES } from "@/lib/community/impersonation-route-classes";
import { assertNotImpersonatingMutation } from "@/lib/community/mutation-guard";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { coachEditableDeals } from "@/lib/org/member-deal-edit";
import { DEAL_EDITABLE_FIELDS } from "@/lib/campaigns/deal-fields";
import { fakeDeal, mockPrisma, resetWorld, world } from "@/lib/org/__tests__/coach-world";

function signIn(id: string | null, role = "CREATOR") {
  mockGetServerSession.mockResolvedValue(id ? { user: { id, role } } : null);
}

function req(body: unknown, opts: { creatorId?: string; query?: string } = {}) {
  const creatorId = opts.creatorId ?? "creator-1";
  return [
    new NextRequest(`http://localhost/api/org/members/${creatorId}/deals${opts.query ?? "?orgKind=community"}`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ creatorId }) },
  ] as const;
}

const GOOD = { name: "Glow Serum", description: "Morning routine", defaultHashtags: "#glow #skin", dailyVideos: 2 };

const nothingCreated = () => expect(mockPrisma.campaign.create).not.toHaveBeenCalled();

beforeEach(() => {
  vi.clearAllMocks();
  resetWorld();
});

describe("POST · gate (nothing is created on any refusal)", () => {
  it("no session -> 401", async () => {
    signIn(null);
    expect((await POST(...req(GOOD))).status).toBe(401);
    nothingCreated();
  });

  it("a coach of a community the student is not in -> 403", async () => {
    signIn("org-c2", "BRAND");
    expect((await POST(...req(GOOD))).status).toBe(403);
    nothingCreated();
  });

  it("a brand org -> 403, on either orgKind", async () => {
    signIn("org-b", "BRAND");
    expect((await POST(...req(GOOD, { query: "?orgKind=brand" }))).status).toBe(403);
    expect((await POST(...req(GOOD))).status).toBe(403);
    nothingCreated();
  });

  it("an admin 'Log in as' session -> 403 from guardAdminImpersonation", async () => {
    signIn("org-c", "BRAND");
    mockGuard.mockResolvedValueOnce(new Response(JSON.stringify({ error: "x" }), { status: 403 }));
    expect((await POST(...req(GOOD))).status).toBe(403);
    nothingCreated();
  });

  it("a missing or repeated orgKind -> 400", async () => {
    signIn("org-c", "BRAND");
    expect((await POST(...req(GOOD, { query: "" }))).status).toBe(400);
    expect((await POST(...req(GOOD, { query: "?orgKind=community&orgKind=brand" }))).status).toBe(400);
    nothingCreated();
  });

  it("the student themself -> 403", async () => {
    signIn("creator-1");
    world.seats = [{ userId: "creator-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    expect((await POST(...req(GOOD))).status).toBe(403);
    nothingCreated();
  });
});

describe("POST · the create", () => {
  it("201: the STUDENT owns the deal, with the coach's target and hashtags, and it is in dealTerms with no account", async () => {
    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    const res = await POST(...req(GOOD));
    expect(res.status).toBe(201);
    const { deal } = await res.json();
    expect(deal).toMatchObject({ name: "Glow Serum", description: "Morning routine", defaultHashtags: "#glow #skin", dailyVideos: 2 });
    expect(Object.keys(deal).sort()).toEqual(["id", "updatedAt", ...DEAL_EDITABLE_FIELDS].sort());

    const row = world.deals.find((d) => d.id === deal.id)!;
    expect(row).toMatchObject({ userId: "creator-1", brandId: null, isMaster: false });
    expect(world.accounts).toHaveLength(0);
    // The cap that ran is the student's, never the coach's.
    expect(mockCanCreate).toHaveBeenCalledWith("creator-1", expect.anything());
    // The detail page's dealTerms: visible with no account on it.
    const terms = await coachEditableDeals({ orgId: "org-c", orgKind: "COMMUNITY" }, "creator-1");
    expect(terms.map((t) => t.id)).toContain(deal.id);
  });

  it("a student who left the roster after the gate read gets no deal (re-checked in the write)", async () => {
    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    // The gate's membership read still sees them; by the write they are gone.
    mockPrisma.brandMembership.findUnique.mockResolvedValueOnce({ id: "mem-1" });
    world.members.delete("org-c|creator-1");
    const res = await POST(...req(GOOD));
    expect(res.status).toBe(404);
    nothingCreated();
  });

  it("Silent: no notification; the log names the coach, not the values", async () => {
    signIn("org-c", "BRAND");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    expect((await POST(...req(GOOD))).status).toBe(201);
    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    const logged = info.mock.calls.flat().join(" ");
    expect(logged).toMatch(/create org=org-c actor=org-c creator=creator-1 deal=/);
    expect(logged).not.toContain("Morning routine");
    info.mockRestore();
  });

  it("the student's cap refuses in the third person, with code DEAL_CAP", async () => {
    signIn("org-c", "BRAND");
    world.caps["creator-1"] = { plan: "LITE", limit: 1 };
    world.deals = [fakeDeal({ id: "d-1", name: "Existing" })];
    const res = await POST(...req(GOOD));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "Maya is on Ripple Lite, which includes 1 UGC deal, and they have 1. They can upgrade, or you can archive one.",
      code: "DEAL_CAP",
    });
    nothingCreated();
  });

  it("a lapsed trial says so, about the student", async () => {
    signIn("org-c", "BRAND");
    world.caps["creator-1"] = { plan: "FREE", limit: 0, trialEnded: true };
    const res = await POST(...req(GOOD));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Maya's trial has ended, so you can't add UGC deals for them.");
  });

  it("two creates at once with room for one: one 201, one DEAL_CAP, one row", async () => {
    signIn("org-c", "BRAND");
    world.caps["creator-1"] = { plan: "LITE", limit: 1 };
    const [a, b] = await Promise.all([POST(...req(GOOD)), POST(...req({ ...GOOD, name: "Second" }))]);
    expect([a.status, b.status].sort()).toEqual([201, 403]);
    expect(world.deals.filter((d) => d.userId === "creator-1")).toHaveLength(1);
  });

  it("a name the student already uses -> 409", async () => {
    signIn("org-c", "BRAND");
    world.deals = [fakeDeal({ id: "d-1", name: "Glow Serum" })];
    const res = await POST(...req(GOOD));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("A UGC deal with this name already exists");
  });

  it.each([
    // Pay fields are accepted since the popup (route.pay.test.ts); a field
    // outside DEAL_EDITABLE_FIELDS still is not.
    ["an unknown key", { ...GOOD, budgetCap: 10 }, "Unknown field: budgetCap"],
    ["the student's private notes", { ...GOOD, notes: "x" }, "Unknown field: notes"],
    ["an ownership key", { ...GOOD, userId: "org-c" }, "Unknown field: userId"],
    ["no name", { dailyVideos: 2 }, null],
    ["a blank name", { name: "   " }, null],
    ["31 posts a day", { ...GOOD, dailyVideos: 31 }, null],
    ["six hashtags", { ...GOOD, defaultHashtags: "#a #b #c #d #e #f" }, null],
    ["non-JSON", "nope", null],
  ])("400s %s", async (_l, body, message) => {
    signIn("org-c", "BRAND");
    const res = await POST(...req(body));
    expect(res.status).toBe(400);
    if (message) expect((await res.json()).error).toBe(message);
    nothingCreated();
  });
});

describe("POST · rate limit (30 an hour per coach)", () => {
  it("the 31st call in the hour is 429, and another coach is not limited", async () => {
    signIn("org-c", "BRAND");
    for (let i = 0; i < 30; i++) {
      expect((await POST(...req({}))).status).toBe(400);
    }
    const res = await POST(...req(GOOD));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("3600");
    nothingCreated();

    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    expect((await POST(...req(GOOD))).status).toBe(201);
  });
});

describe("View-as", () => {
  it("is mutation-only, exports only POST, and the middleware 403s it", async () => {
    expect(IMPERSONATION_ROUTE_CLASSES["app/api/org/members/[creatorId]/deals/route.ts"]).toBe(
      "mutation-only (middleware-blocked)",
    );
    const mod = await import("@/app/api/org/members/[creatorId]/deals/route");
    expect(Object.keys(mod)).toEqual(["POST"]);
    const blocked = assertNotImpersonatingMutation(
      new NextRequest("http://localhost/api/org/members/creator-1/deals?orgKind=community", {
        method: "POST",
        headers: { cookie: `${IMPERSONATION_COOKIE}=tok` },
      }),
    );
    expect(blocked?.status).toBe(403);
  });
});
