/**
 * PATCH / DELETE /api/org/members/[creatorId]/accounts/[accountId] — a
 * community coach puts a student's account on any of their active UGC deals
 * (or takes it off), and removes a tracking-only account. A logged-in account
 * is the student's to disconnect, never the coach's.
 *
 * Owner, 2026-11-04: "I should be able to connect social medai accounts to
 * camapigns ... from my side". A joined brand-sponsored deal is linkable now,
 * through the student's own bind guards; a community's program row never is a
 * target, and only THIS community's may be moved off.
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
// The inspiration step the student's own attach runs (tested with that route).
const mockInspiration = vi.hoisted(() => vi.fn(async (..._a: unknown[]): Promise<string[]> => []));
vi.mock("@/lib/accounts/account-move-inspiration", () => ({
  syncInspirationAfterAccountMove: (...a: unknown[]) => mockInspiration(...a),
}));

// The first read after a bind (owner 2026-11-05), tested in
// lib/sync/__tests__/first-sync-on-attach.test.ts; here only when it fires.
const mockKick = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sync/first-sync-on-attach", () => ({
  kickFirstSyncOnAttach: (...a: unknown[]) => mockKick(...a),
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
    // A joined brand-sponsored deal (a replica of the brand's master).
    fakeDeal({ id: "d-sponsored", name: "Acme", brandId: "org-b", masterCampaignId: "m-acme" }),
    fakeDeal({ id: "d-other", userId: "creator-2", name: "Theirs" }),
    // A legacy boosted deal the admin controls, and a boosted brand deal.
    fakeDeal({ id: "d-boosted", name: "Boosted", fulfilment: "BOOSTED" }),
    fakeDeal({ id: "d-sponsored-boosted", name: "Acme Boost", brandId: "org-b", fulfilment: "BOOSTED" }),
    // The community's own program row: never one of the student's UGC deals.
    fakeDeal({ id: "d-program", name: "UGM Program", brandId: "org-c", masterCampaignId: "m-ugm" }),
    // Another community's program row, and the brand's master itself.
    fakeDeal({ id: "d-program-2", name: "Other Program", brandId: "org-c2" }),
    fakeDeal({ id: "d-master", name: "Acme Master", isMaster: true, brandId: "org-b" }),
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
    fakeAccount({ id: "acc-on-program", platform: "TIKTOK", username: "maya.ugm", campaignId: "d-program" }),
    // A token-less row that is not tracking-only: the shared bind guard's case.
    fakeAccount({ id: "acc-tokenless", platform: "TIKTOK", username: "maya.nt", accessToken: "" }),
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

describe("PATCH · a bind starts the account's first read (owner 2026-11-05)", () => {
  it("onto a deal: fires once per bind, login and tracking-only alike", async () => {
    signIn("org-c", "BRAND");
    expect((await assign("acc-track", "d-own")).status).toBe(200);
    expect((await assign("acc-login", "d-own")).status).toBe(200);
    expect(mockKick.mock.calls).toEqual([
      ["acc-track", "coach-assign"],
      ["acc-login", "coach-assign"],
    ]);
  });

  it("is scheduled right after the commit: a throw in a later post-commit step cannot skip it", async () => {
    signIn("org-c", "BRAND");
    mockMatch.mockRejectedValueOnce(new Error("match trigger down"));
    await expect(assign("acc-track", "d-own")).rejects.toThrow("match trigger down");
    expect(mockKick).toHaveBeenCalledWith("acc-track", "coach-assign");
    expect(mockKick.mock.invocationCallOrder[0]).toBeLessThan(mockMatch.mock.invocationCallOrder[0]);
  });

  it("off a deal, a no-op re-assign, a refusal and a remove fire nothing", async () => {
    signIn("org-c", "BRAND");
    expect((await assign("acc-on-brand", null)).status).toBe(200);
    expect((await assign("acc-fb-1", "d-own")).status).toBe(200); // already there
    expect((await assign("acc-track", "d-sponsored")).status).not.toBe(200);
    expect((await remove("acc-track")).status).toBe(200);
    expect(mockKick).not.toHaveBeenCalled();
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
        // Still on this org's roster at write time.
        user: { creatorMemberships: { some: { brandId: "org-c" } } },
      },
      data: { campaignId: "d-own" },
    });
  });

  it("a student who left the roster mid-request is not written to: 404", async () => {
    signIn("org-c", "BRAND");
    // The gate read the roster; by the write the student has left.
    const findFirst = mockPrisma.campaign.findFirst.getMockImplementation()!;
    mockPrisma.campaign.findFirst.mockImplementationOnce(async (args) => {
      world.members.delete("org-c|creator-1");
      return findFirst(args);
    });
    const res = await assign("acc-login", "d-own");
    expect(res.status).toBe(404);
    expect(acc("acc-login").campaignId).toBeNull();
    expect(mockInspiration).not.toHaveBeenCalled();
  });

  it("an archive that lands between the read and the write refuses the bind: never onto an archived deal", async () => {
    signIn("org-c", "BRAND");
    // The pre-read sees the brand deal active; the archive commits before the
    // transaction's re-read under the FOR SHARE row lock.
    mockPrisma.$queryRaw.mockImplementationOnce(async () => {
      world.deals.find((d) => d.id === "d-sponsored")!.archivedAt = new Date("2026-11-04T12:00:00Z");
      return [];
    });
    const res = await assign("acc-login", "d-sponsored");
    expect(res.status).toBe(404);
    expect(acc("acc-login").campaignId).toBeNull();
  });

  // Verifier, 2026-11-04: ONE lock convention, Campaign BEFORE ConnectedAccount
  // (the Drive import, the analytics link, the Swello paths, and now
  // removeCreatorFromOrg). The coach bind takes it too, or it deadlocks (40P01)
  // with them. A real two-connection proof is
  // integration/coach-bind-lock-order.integration.test.ts.
  const rawSql = () =>
    mockPrisma.$queryRaw.mock.calls.map((c) => {
      const [strings, ...values] = c as unknown as [TemplateStringsArray, ...unknown[]];
      return { sql: strings.join("?").replace(/\s+/g, " ").trim(), values };
    });

  it("lock order: the target deal FOR SHARE first, then the account row FOR UPDATE, then the write", async () => {
    signIn("org-c", "BRAND");
    expect((await assign("acc-login", "d-sponsored")).status).toBe(200);
    expect(rawSql()).toEqual([
      { sql: `SELECT id FROM "Campaign" WHERE id = ? FOR SHARE`, values: ["d-sponsored"] },
      { sql: `SELECT id FROM "ConnectedAccount" WHERE id = ? FOR UPDATE`, values: ["acc-login"] },
    ]);
    // The write comes after both locks.
    const writeOrder = mockPrisma.connectedAccount.updateMany.mock.invocationCallOrder[0];
    expect(writeOrder).toBeGreaterThan(mockPrisma.$queryRaw.mock.invocationCallOrder[1]);
  });

  it("lock order for a Facebook Page: the target deal first, then the Page switch's row locks", async () => {
    signIn("org-c", "BRAND");
    expect((await assign("acc-fb-2", "d-own-2")).status).toBe(200);
    const sql = rawSql();
    expect(sql[0]).toEqual({ sql: `SELECT id FROM "Campaign" WHERE id = ? FOR SHARE`, values: ["d-own-2"] });
    expect(sql[1].sql).toContain(`FROM "ConnectedAccount" WHERE platform = 'FACEBOOK'`);
    expect(sql[1].sql).toContain("ORDER BY id FOR UPDATE");
    expect(sql).toHaveLength(2);
  });

  it("taking an account OFF its deal locks only the account", async () => {
    signIn("org-c", "BRAND");
    expect((await assign("acc-on-brand", null)).status).toBe(200);
    expect(rawSql()).toEqual([{ sql: `SELECT id FROM "ConnectedAccount" WHERE id = ? FOR UPDATE`, values: ["acc-on-brand"] }]);
  });

  const deadlock = () => Object.assign(new Error("Transaction failed due to a write conflict or a deadlock"), { code: "P2034" });

  it("a deadlock or serialization abort is replayed once, and the bind lands", async () => {
    signIn("org-c", "BRAND");
    mockPrisma.$transaction.mockRejectedValueOnce(deadlock());
    const res = await assign("acc-login", "d-own");
    expect(res.status).toBe(200);
    expect(acc("acc-login").campaignId).toBe("d-own");
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2);
  });

  // Measured on real Postgres (integration/coach-bind-lock-order): a deadlock
  // on one of the raw row locks surfaces as P2010 with meta.code "40P01".
  it("a deadlock on a raw row lock (P2010, meta.code 40P01) is replayed too", async () => {
    signIn("org-c", "BRAND");
    mockPrisma.$transaction.mockRejectedValueOnce(
      Object.assign(new Error("Raw query failed. Code: `40P01`. Message: `ERROR: deadlock detected`"), {
        code: "P2010",
        meta: { code: "40P01", message: "ERROR: deadlock detected" },
      }),
    );
    expect((await assign("acc-login", "d-own")).status).toBe(200);
    expect(acc("acc-login").campaignId).toBe("d-own");
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it("two aborts in a row: a retryable 409 with a plain sentence, never a 500", async () => {
    signIn("org-c", "BRAND");
    mockPrisma.$transaction.mockRejectedValueOnce(deadlock()).mockRejectedValueOnce(
      Object.assign(new Error("deadlock detected"), { code: "40P01" }),
    );
    const res = await assign("acc-login", "d-own");
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("Someone changed this account at the same moment. Try again.");
    expect(acc("acc-login").campaignId).toBeNull();
  });

  it("an error that is not an abort is never retried", async () => {
    signIn("org-c", "BRAND");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mockPrisma.$transaction.mockRejectedValueOnce(new Error("db down"));
    await expect(assign("acc-login", "d-own")).rejects.toThrow("db down");
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it("lost the compare-and-set to a disconnect: 404, not 'changed'", async () => {
    signIn("org-c", "BRAND");
    mockPrisma.$queryRaw.mockImplementationOnce(async () => {
      acc("acc-track").disconnectedAt = new Date("2026-11-04T12:00:00Z");
      return [];
    });
    const res = await assign("acc-track", "d-own");
    expect(res.status).toBe(404);
  });

  it("lost the compare-and-set to a real concurrent move: 409", async () => {
    signIn("org-c", "BRAND");
    mockPrisma.$queryRaw.mockImplementationOnce(async () => {
      acc("acc-login").campaignId = "d-own-2";
      return [];
    });
    const res = await assign("acc-login", "d-own");
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("This account changed since you opened it.");
  });

  it("an account left on an archived BRAND deal can still be moved off", async () => {
    signIn("org-c", "BRAND");
    world.deals.find((d) => d.id === "d-sponsored")!.archivedAt = new Date("2026-11-04T12:00:00Z");
    expect((await assign("acc-on-brand", "d-own")).status).toBe(200);
    expect(acc("acc-on-brand").campaignId).toBe("d-own");
  });

  it("the inspiration links follow the account: the new deal synced, the old one reconciled", async () => {
    signIn("org-c", "BRAND");
    expect((await assign("acc-on-brand", "d-own")).status).toBe(200);
    expect(mockInspiration).toHaveBeenLastCalledWith({
      creatorId: "creator-1",
      target: { id: "d-own", brandId: null, masterCampaignId: null },
      previousCampaignId: "d-sponsored",
    });
    expect((await assign("acc-on-brand", null)).status).toBe(200);
    expect(mockInspiration).toHaveBeenLastCalledWith({ creatorId: "creator-1", target: null, previousCampaignId: "d-own" });
  });

  it("a failed inspiration sync never fails the assign", async () => {
    signIn("org-c", "BRAND");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mockInspiration.mockRejectedValueOnce(new Error("redis down"));
    expect((await assign("acc-login", "d-sponsored")).status).toBe(200);
    expect(acc("acc-login").campaignId).toBe("d-sponsored");
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it.each([
    ["another student's deal", "d-other"],
    ["the community's own program row", "d-program"],
    ["another community's program row", "d-program-2"],
    ["a master", "d-master"],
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

  it("links a logged-in account onto a joined brand-sponsored deal", async () => {
    signIn("org-c", "BRAND");
    const res = await assign("acc-login", "d-sponsored");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      account: { id: "acc-login", platform: "INSTAGRAM", username: "maya", kind: "LOGIN", campaignId: "d-sponsored" },
    });
    expect(acc("acc-login").campaignId).toBe("d-sponsored");
    expect(mockMatch).toHaveBeenCalledWith("creator-1", "d-sponsored");
  });

  it("a tracking-only account never goes on a brand-sponsored deal (the student's own rule)", async () => {
    signIn("org-c", "BRAND");
    const res = await assign("acc-track", "d-sponsored");
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(
      "A username-only account can't be attached to a brand-sponsored UGC deal. Connect the account with login first.",
    );
    expect(acc("acc-track").campaignId).toBeNull();
    expect(mockPrisma.connectedAccount.updateMany).not.toHaveBeenCalled();
  });

  it("the shared bind guard still refuses a token-less row onto a boosted brand deal", async () => {
    signIn("org-c", "BRAND");
    const res = await assign("acc-tokenless", "d-sponsored-boosted");
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe("ADMIN_CONTROLLED");
    expect(acc("acc-tokenless").campaignId).toBeNull();
  });

  it("a Facebook Page keeps the one-Page-per-deal rule on a brand deal too, under the row locks", async () => {
    signIn("org-c", "BRAND");
    world.accounts.push(fakeAccount({ id: "acc-fb-3", platform: "FACEBOOK", username: "Maya Page 3", campaignId: "d-sponsored" }));
    const res = await assign("acc-fb-2", "d-sponsored");
    expect(res.status).toBe(409);
    expect(acc("acc-fb-2").campaignId).toBeNull();
    // The target row lock, then the Facebook row locks.
    expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(2);
  });

  // The student's own holder predicate (campaignPlatformHolderWhere): a
  // partner handle and the creator's own login Page are two different slots.
  it("the holder check is per rail: a token-less partner Page on the deal does not block a login Page", async () => {
    signIn("org-c", "BRAND");
    world.accounts.push(
      fakeAccount({ id: "acc-fb-partner", userId: "creator-2", platform: "FACEBOOK", username: "Partner Page", provider: "PARTNER", accessToken: "", campaignId: "d-own-2" }),
    );
    expect((await assign("acc-fb-2", "d-own-2")).status).toBe(200);
    const holderCall = mockPrisma.connectedAccount.findFirst.mock.calls.find(
      (c) => (c[0] as { where: { platform?: string } }).where.platform === "FACEBOOK",
    )![0] as { where: Record<string, unknown> };
    expect(holderCall.where).toEqual({
      campaignId: "d-own-2",
      platform: "FACEBOOK",
      disconnectedAt: null,
      id: { not: "acc-fb-2" },
      accessToken: { not: "" },
    });
  });

  it("moves an account off a brand-sponsored deal, and from one deal to another", async () => {
    signIn("org-c", "BRAND");
    expect((await assign("acc-on-brand", "d-own")).status).toBe(200);
    expect(acc("acc-on-brand").campaignId).toBe("d-own");
    expect((await assign("acc-on-brand", "d-sponsored")).status).toBe(200);
    expect((await assign("acc-on-brand", null)).status).toBe(200);
    expect(acc("acc-on-brand").campaignId).toBeNull();
  });

  // Owner, 2026-11-10: "for students attaching accounts on their side ... i
  // should be able to move it". Joining put it on the program row.
  it("moves an account off THIS community's program row onto a deal", async () => {
    signIn("org-c", "BRAND");
    const res = await assign("acc-on-program", "d-own");
    expect(res.status).toBe(200);
    expect(acc("acc-on-program").campaignId).toBe("d-own");
  });

  it("never moves an account off ANOTHER community's program row", async () => {
    signIn("org-c", "BRAND");
    acc("acc-on-program").campaignId = "d-program-2";
    const res = await assign("acc-on-program", "d-own");
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("This account is on a UGC deal you can't change.");
    expect(acc("acc-on-program").campaignId).toBe("d-program-2");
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
    // [0] is the target deal (Campaign first), [1] the Page switch's row locks.
    const [strings, ...values] = mockPrisma.$queryRaw.mock.calls[1] as unknown as [TemplateStringsArray, ...unknown[]];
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

  it("a tracking-only account on ANOTHER community's program row is 403 and stays", async () => {
    signIn("org-c", "BRAND");
    acc("acc-track").campaignId = "d-program-2";
    const res = await remove("acc-track");
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("This account is on a UGC deal you can't change.");
    expect(acc("acc-track")).toMatchObject({ disconnectedAt: null, campaignId: "d-program-2" });
  });

  it("a tracking-only account on THIS community's program row can be removed", async () => {
    signIn("org-c", "BRAND");
    acc("acc-track").campaignId = "d-program";
    expect((await remove("acc-track")).status).toBe(200);
    expect(acc("acc-track")).toMatchObject({ campaignId: null });
    expect(acc("acc-track").disconnectedAt).toBeInstanceOf(Date);
  });

  it("a tracking-only account on the student's archived personal deal can be removed", async () => {
    signIn("org-c", "BRAND");
    world.deals.push(fakeDeal({ id: "d-archived", name: "Old", archivedAt: new Date("2026-10-30T00:00:00Z") }));
    acc("acc-track").campaignId = "d-archived";
    expect((await remove("acc-track")).status).toBe(200);
    expect(acc("acc-track").campaignId).toBeNull();
  });

  it("removing takes it off its deal: that deal's inspiration links are reconciled", async () => {
    signIn("org-c", "BRAND");
    acc("acc-track").campaignId = "d-own";
    expect((await remove("acc-track")).status).toBe(200);
    expect(mockInspiration).toHaveBeenCalledWith({ creatorId: "creator-1", target: null, previousCampaignId: "d-own" });
  });

  it("a student who left the roster mid-request: 404, the account stays", async () => {
    signIn("org-c", "BRAND");
    const transaction = mockPrisma.$transaction.getMockImplementation()!;
    mockPrisma.$transaction.mockImplementationOnce(async (fn) => {
      world.members.delete("org-c|creator-1");
      return transaction(fn);
    });
    expect((await remove("acc-track")).status).toBe(404);
    expect(acc("acc-track").disconnectedAt).toBeNull();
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
