/**
 * PATCH / DELETE /api/org/members/[creatorId]/accounts/[accountId] — a
 * community coach puts a student's account on one of their UGC deals (or takes
 * it off), and removes a tracking-only account. A logged-in account is the
 * student's to disconnect, never the coach's.
 *
 * Real: the gate, lib/org/member-account-edit.ts, the shared bind guard and
 * public-handle.ts's soft disconnect, against lib/org/__tests__/coach-world.ts.
 * Stubbed: the admin act-as guard and the cross-platform match enqueue.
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
const mockMatch = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
vi.mock("@/lib/matching/trigger", () => ({
  triggerMatchIfCampaignCrossPlatform: (...a: unknown[]) => mockMatch(...a),
}));

import { PATCH, DELETE } from "@/app/api/org/members/[creatorId]/accounts/[accountId]/route";
import { IMPERSONATION_ROUTE_CLASSES } from "@/lib/community/impersonation-route-classes";
import { fakeAccount, fakeDeal, mockPrisma, resetWorld, world } from "@/lib/org/__tests__/coach-world";

function signIn(id: string | null, role = "CREATOR") {
  mockGetServerSession.mockResolvedValue(id ? { user: { id, role } } : null);
}

function req(method: "PATCH" | "DELETE", accountId: string, body?: unknown, opts: { creatorId?: string; query?: string } = {}) {
  const creatorId = opts.creatorId ?? "creator-1";
  return [
    new NextRequest(
      `http://localhost/api/org/members/${creatorId}/accounts/${accountId}${opts.query ?? "?orgKind=community"}`,
      {
        method,
        ...(body === undefined
          ? {}
          : { body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
      },
    ),
    { params: Promise.resolve({ creatorId, accountId }) },
  ] as const;
}

const assign = (accountId: string, campaignId: string | null, opts?: { creatorId?: string; query?: string }) =>
  PATCH(...req("PATCH", accountId, { campaignId }, opts));
const remove = (accountId: string, opts?: { creatorId?: string; query?: string }) =>
  DELETE(...req("DELETE", accountId, undefined, opts));
const acc = (id: string) => world.accounts.find((a) => a.id === id)!;

beforeEach(() => {
  vi.clearAllMocks();
  resetWorld();
  world.deals = [
    fakeDeal({ id: "d-own", name: "Glow" }),
    fakeDeal({ id: "d-own-2", name: "Serum" }),
    fakeDeal({ id: "d-sponsored", name: "Acme", brandId: "org-b" }),
    fakeDeal({ id: "d-other", userId: "creator-2", name: "Theirs" }),
    // A legacy boosted deal the admin controls.
    fakeDeal({ id: "d-boosted", name: "Boosted", fulfilment: "BOOSTED" }),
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
    fakeAccount({ id: "acc-on-brand", platform: "YOUTUBE", username: "mayayt", campaignId: "d-sponsored" }),
    fakeAccount({ id: "acc-partner", username: "maya.partner", provider: "PARTNER", accessToken: "" }),
    fakeAccount({ id: "acc-sam", userId: "creator-2", username: "sam" }),
    fakeAccount({ id: "acc-fb-1", platform: "FACEBOOK", username: "Maya Page", campaignId: "d-own" }),
    fakeAccount({ id: "acc-fb-2", platform: "FACEBOOK", username: "Maya Page 2" }),
  ];
});

describe("gate (nothing changes on any refusal)", () => {
  it.each([
    ["no session", () => signIn(null), 401],
    ["not a member of this community", () => signIn("org-c2", "BRAND"), 403],
    ["a brand org", () => signIn("org-b", "BRAND"), 403],
  ])("%s -> %s on both verbs", async (_l, setup, status) => {
    setup();
    expect((await assign("acc-login", "d-own")).status).toBe(status);
    expect((await remove("acc-track")).status).toBe(status);
    expect(acc("acc-login").campaignId).toBeNull();
    expect(acc("acc-track").disconnectedAt).toBeNull();
  });

  it("a brand org that HAS the student as a member, asking orgKind=brand -> 403 on both verbs, no write", async () => {
    signIn("org-b", "BRAND");
    const query = "?orgKind=brand";
    const patched = await assign("acc-login", "d-own", { query });
    expect(patched.status).toBe(403);
    expect(await patched.json()).toEqual({ error: "Forbidden" });
    const removed = await remove("acc-track", { query });
    expect(removed.status).toBe(403);
    expect(await removed.json()).toEqual({ error: "Forbidden" });
    expect(acc("acc-login").campaignId).toBeNull();
    expect(acc("acc-track").disconnectedAt).toBeNull();
  });

  it("an admin 'Log in as' session -> 403 on both verbs", async () => {
    signIn("org-c", "BRAND");
    mockGuard.mockResolvedValue(new Response(JSON.stringify({ error: "x" }), { status: 403 }));
    expect((await assign("acc-login", "d-own")).status).toBe(403);
    expect((await remove("acc-track")).status).toBe(403);
    mockGuard.mockResolvedValue(null);
    expect(acc("acc-login").campaignId).toBeNull();
  });

  it("a missing orgKind -> 400", async () => {
    signIn("org-c", "BRAND");
    expect((await assign("acc-login", "d-own", { query: "" })).status).toBe(400);
  });
});

describe("PATCH · assign and unassign", () => {
  it("puts a logged-in account on the student's deal, then moves it, then takes it off", async () => {
    signIn("org-c", "BRAND");
    const res = await assign("acc-login", "d-own");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      account: { id: "acc-login", platform: "INSTAGRAM", username: "maya", kind: "LOGIN", campaignId: "d-own" },
    });
    expect(acc("acc-login").campaignId).toBe("d-own");
    expect(mockMatch).toHaveBeenCalledWith("creator-1", "d-own");

    expect((await assign("acc-login", "d-own-2")).status).toBe(200);
    expect(acc("acc-login").campaignId).toBe("d-own-2");

    expect((await assign("acc-login", null)).status).toBe(200);
    expect(acc("acc-login").campaignId).toBeNull();
  });

  it("a tracking-only account can be assigned too", async () => {
    signIn("org-c", "BRAND");
    const res = await assign("acc-track", "d-own");
    expect(res.status).toBe(200);
    expect((await res.json()).account.kind).toBe("TRACKING");
  });

  it("the write is compare-and-set on the account's current deal", async () => {
    signIn("org-c", "BRAND");
    await assign("acc-login", "d-own");
    expect(mockPrisma.connectedAccount.updateMany.mock.calls[0][0]).toEqual({
      where: {
        userId: "creator-1",
        disconnectedAt: null,
        provider: { not: "PARTNER" },
        id: "acc-login",
        campaignId: null,
      },
      data: { campaignId: "d-own" },
    });
  });

  it.each([
    ["another student's deal", "d-other"],
    ["a brand-sponsored deal", "d-sponsored"],
    ["an unknown deal", "nope"],
  ])("404s a target that is %s", async (_l, campaignId) => {
    signIn("org-c", "BRAND");
    expect((await assign("acc-login", campaignId)).status).toBe(404);
    expect(acc("acc-login").campaignId).toBeNull();
  });

  it.each([
    ["another student's account", "acc-sam"],
    ["a legacy partner row", "acc-partner"],
    ["an unknown account", "nope"],
  ])("404s %s", async (_l, id) => {
    signIn("org-c", "BRAND");
    expect((await assign(id, "d-own")).status).toBe(404);
    expect(mockPrisma.connectedAccount.updateMany).not.toHaveBeenCalled();
  });

  it("never moves an account off a deal the coach cannot edit", async () => {
    signIn("org-c", "BRAND");
    const res = await assign("acc-on-brand", null);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("This account is on a UGC deal you can't change.");
    expect(acc("acc-on-brand").campaignId).toBe("d-sponsored");
  });

  it("the shared bind guard refuses a token-less row onto an admin-controlled deal", async () => {
    signIn("org-c", "BRAND");
    const res = await assign("acc-track", "d-boosted");
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe("ADMIN_CONTROLLED");
    expect(acc("acc-track").campaignId).toBeNull();
  });

  it("a Facebook Page keeps the one-Page-per-deal rule", async () => {
    signIn("org-c", "BRAND");
    const res = await assign("acc-fb-2", "d-own");
    expect(res.status).toBe(409);
    expect(acc("acc-fb-2").campaignId).toBeNull();
  });

  it("a Facebook Page assign checks the holder under the Page switch's row locks", async () => {
    signIn("org-c", "BRAND");
    expect((await assign("acc-fb-2", "d-own-2")).status).toBe(200);
    const [strings, ...values] = mockPrisma.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(strings.join("?").replace(/\s+/g, " ")).toContain(
      `WHERE platform = 'FACEBOOK' AND ("userId" = ? OR "campaignId" = ?) ORDER BY id FOR UPDATE`,
    );
    expect(values).toEqual(["creator-1", "d-own-2"]);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("moves an account off the student's ARCHIVED personal deal onto a live one", async () => {
    signIn("org-c", "BRAND");
    world.deals.push(fakeDeal({ id: "d-archived", name: "Old", archivedAt: new Date("2026-10-30T00:00:00Z") }));
    acc("acc-login").campaignId = "d-archived";
    const res = await assign("acc-login", "d-own");
    expect(res.status).toBe(200);
    expect(acc("acc-login").campaignId).toBe("d-own");
  });

  it("still never assigns ONTO an archived deal", async () => {
    signIn("org-c", "BRAND");
    world.deals.push(fakeDeal({ id: "d-archived", name: "Old", archivedAt: new Date("2026-10-30T00:00:00Z") }));
    expect((await assign("acc-login", "d-archived")).status).toBe(404);
    expect(acc("acc-login").campaignId).toBeNull();
  });

  it.each([
    ["an unknown key", { campaignId: "d-own", provider: "META_DIRECT" }],
    ["no campaignId", {}],
    ["non-JSON", "nope"],
  ])("400s %s", async (_l, body) => {
    signIn("org-c", "BRAND");
    expect((await PATCH(...req("PATCH", "acc-login", body))).status).toBe(400);
    expect(acc("acc-login").campaignId).toBeNull();
  });
});

describe("DELETE · remove", () => {
  it("a tracking-only account is soft-disconnected: off its deal, history kept", async () => {
    signIn("org-c", "BRAND");
    acc("acc-track").campaignId = "d-own";
    const res = await remove("acc-track");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(acc("acc-track").disconnectedAt).toBeInstanceOf(Date);
    expect(acc("acc-track").campaignId).toBeNull();
    // The row stays, so its PlatformPost history stays.
    expect(world.accounts.map((a) => a.id)).toContain("acc-track");
  });

  it("a tracking-only account on a deal the coach cannot edit is 403 and stays", async () => {
    signIn("org-c", "BRAND");
    acc("acc-track").campaignId = "d-sponsored";
    const res = await remove("acc-track");
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("This account is on a UGC deal you can't change.");
    expect(acc("acc-track")).toMatchObject({ disconnectedAt: null, campaignId: "d-sponsored" });
  });

  it("a tracking-only account on the student's archived personal deal can be removed", async () => {
    signIn("org-c", "BRAND");
    world.deals.push(fakeDeal({ id: "d-archived", name: "Old", archivedAt: new Date("2026-10-30T00:00:00Z") }));
    acc("acc-track").campaignId = "d-archived";
    expect((await remove("acc-track")).status).toBe(200);
    expect(acc("acc-track").campaignId).toBeNull();
  });

  it("a logged-in account is 403: only the student can disconnect it", async () => {
    signIn("org-c", "BRAND");
    const res = await remove("acc-login");
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Only the student can disconnect a logged-in account.");
    expect(acc("acc-login").disconnectedAt).toBeNull();
  });

  it.each([
    ["another student's account", "acc-sam"],
    ["an already removed account", "acc-gone"],
  ])("404s %s", async (_l, id) => {
    signIn("org-c", "BRAND");
    world.accounts.push(
      fakeAccount({ id: "acc-gone", provider: "PUBLIC_HANDLE", accessToken: "", disconnectedAt: new Date("2026-10-01T00:00:00Z") }),
    );
    expect((await remove(id)).status).toBe(404);
  });

  it("Silent: no notification on either verb", async () => {
    signIn("org-c", "BRAND");
    await assign("acc-login", "d-own");
    await remove("acc-track");
    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
  });
});

it("is registered mutation-only and exports PATCH and DELETE only", async () => {
  expect(IMPERSONATION_ROUTE_CLASSES["app/api/org/members/[creatorId]/accounts/[accountId]/route.ts"]).toBe(
    "mutation-only (middleware-blocked)",
  );
  const mod = await import("@/app/api/org/members/[creatorId]/accounts/[accountId]/route");
  expect(Object.keys(mod).sort()).toEqual(["DELETE", "PATCH"]);
});
