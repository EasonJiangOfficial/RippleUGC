/**
 * POST /api/org/members/[creatorId]/accounts — a community coach adds a
 * student's account by USERNAME (owner, 2026-11-03: "connecting accounts via
 * username instead of connecting via oatuh"). Tracking only: no token, no
 * password, never a posting target.
 *
 * Real: the gate, lib/org/member-account-edit.ts and
 * lib/connected-account/public-handle.ts (the row, the duplicate rules, the
 * revive, the bind guard) against lib/org/__tests__/coach-world.ts. Stubbed:
 * the admin act-as guard, Redis (an in-memory counter), the advisory public-read
 * probe (it calls paid scrapers) and the cross-platform match enqueue.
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
const mockProbe = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => ({ status: "readable" as "readable" | "unknown", message: "ok" })),
);
vi.mock("@/lib/connected-account/boosted-readability", () => ({
  probeBoostedReadability: (...a: unknown[]) => mockProbe(...a),
}));
const mockMatch = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
vi.mock("@/lib/matching/trigger", () => ({
  triggerMatchIfCampaignCrossPlatform: (...a: unknown[]) => mockMatch(...a),
}));
// The inspiration step the student's own attach runs (tested with that route).
const mockInspiration = vi.hoisted(() => vi.fn(async (..._a: unknown[]): Promise<string[]> => []));
vi.mock("@/lib/accounts/account-move-inspiration", () => ({
  syncInspirationAfterAccountMove: (...a: unknown[]) => mockInspiration(...a),
}));

// The first scrape after an add (owner 2026-11-05), tested in
// lib/sync/__tests__/first-sync-on-attach.test.ts; here only that it fires.
const mockKick = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sync/first-sync-on-attach", () => ({
  kickFirstSyncOnAttach: (...a: unknown[]) => mockKick(...a),
}));

import { POST } from "@/app/api/org/members/[creatorId]/accounts/route";
import { IMPERSONATION_ROUTE_CLASSES } from "@/lib/community/impersonation-route-classes";
import { CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS } from "@/lib/connected-account/forbidden-response-fields";
import { fakeAccount, fakeDeal, mockPrisma, resetWorld, world } from "@/lib/org/__tests__/coach-world";

function signIn(id: string | null, role = "CREATOR") {
  mockGetServerSession.mockResolvedValue(id ? { user: { id, role } } : null);
}

function req(body: unknown, opts: { creatorId?: string; query?: string } = {}) {
  const creatorId = opts.creatorId ?? "creator-1";
  return [
    new NextRequest(`http://localhost/api/org/members/${creatorId}/accounts${opts.query ?? "?orgKind=community"}`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ creatorId }) },
  ] as const;
}

const ADD = { platform: "INSTAGRAM", handle: "@Maya.Glow" };
const liveRows = () => world.accounts.filter((a) => a.disconnectedAt === null);

beforeEach(() => {
  vi.clearAllMocks();
  mockProbe.mockResolvedValue({ status: "readable", message: "ok" });
  resetWorld();
  world.deals = [
    fakeDeal({ id: "d-own", name: "Glow" }),
    fakeDeal({ id: "d-sponsored", name: "Acme", brandId: "org-b" }),
    fakeDeal({ id: "d-other", userId: "creator-2", name: "Theirs" }),
    fakeDeal({ id: "d-program", name: "UGM Program", brandId: "org-c" }),
  ];
});

describe("POST · gate (nothing is written on any refusal)", () => {
  it.each([
    ["no session", () => signIn(null), 401],
    ["not a member of this community", () => signIn("org-c2", "BRAND"), 403],
    ["a brand org", () => signIn("org-b", "BRAND"), 403],
  ])("%s -> %s", async (_l, setup, status) => {
    setup();
    expect((await POST(...req(ADD))).status).toBe(status);
    expect(world.accounts).toHaveLength(0);
  });

  it("a brand org that HAS the student as a member, asking orgKind=brand -> 403, no write", async () => {
    signIn("org-b", "BRAND");
    const res = await POST(...req(ADD, { query: "?orgKind=brand" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Forbidden" });
    expect(world.accounts).toHaveLength(0);
  });

  it("an admin 'Log in as' session -> 403", async () => {
    signIn("org-c", "BRAND");
    mockGuard.mockResolvedValueOnce(new Response(JSON.stringify({ error: "x" }), { status: 403 }));
    expect((await POST(...req(ADD))).status).toBe(403);
    expect(world.accounts).toHaveLength(0);
  });

  it("a missing orgKind -> 400", async () => {
    signIn("org-c", "BRAND");
    expect((await POST(...req(ADD, { query: "" }))).status).toBe(400);
  });
});

describe("POST · add by username", () => {
  it("201: a tracking-only row for the STUDENT, no token, on the coach's deal", async () => {
    signIn("org-c", "BRAND");
    const res = await POST(...req({ ...ADD, campaignId: "d-own" }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toEqual({
      account: { id: expect.any(String), platform: "INSTAGRAM", username: "Maya.Glow", kind: "TRACKING", campaignId: "d-own" },
    });
    for (const field of CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS) expect(JSON.stringify(body)).not.toContain(field);
    expect(world.accounts).toHaveLength(1);
    expect(world.accounts[0]).toMatchObject({
      userId: "creator-1",
      provider: "PUBLIC_HANDLE",
      accessToken: "",
      refreshToken: null,
      platformUserId: "handle:maya.glow",
      username: "Maya.Glow",
      campaignId: "d-own",
    });
    expect(mockProbe).toHaveBeenCalledWith("INSTAGRAM", "Maya.Glow");
    expect(mockMatch).toHaveBeenCalledWith("creator-1", "d-own");
  });

  it("accepts a profile link and no deal", async () => {
    signIn("org-c", "BRAND");
    const res = await POST(...req({ platform: "TIKTOK", handle: "https://www.tiktok.com/@maya.tt", campaignId: null }));
    expect(res.status).toBe(201);
    expect((await res.json()).account).toMatchObject({ platform: "TIKTOK", username: "maya.tt", campaignId: null });
  });

  it("the probe finds nothing public: 201 with the spelling warning, and the row stays", async () => {
    signIn("org-c", "BRAND");
    mockProbe.mockResolvedValueOnce({ status: "unknown", message: "x" });
    const res = await POST(...req(ADD));
    expect(res.status).toBe(201);
    expect((await res.json()).warning).toBe("We couldn't find @Maya.Glow on Instagram. Check the spelling.");
    expect(liveRows()).toHaveLength(1);
  });

  it("ALREADY_CONNECTED: the student already holds it live, any provider, any case", async () => {
    signIn("org-c", "BRAND");
    world.accounts = [fakeAccount({ id: "acc-login", username: "maya.glow", provider: "POST_FOR_ME" })];
    const res = await POST(...req(ADD));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "@Maya.Glow is already connected.", code: "ALREADY_CONNECTED" });
    expect(world.accounts).toHaveLength(1);
  });

  it("HELD_BY_OTHER_USER: another Ripple user holds it live", async () => {
    signIn("org-c", "BRAND");
    world.accounts = [fakeAccount({ id: "acc-sam", userId: "creator-2", username: "Maya.Glow" })];
    const res = await POST(...req(ADD));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "@Maya.Glow is connected to another Ripple account.",
      code: "HELD_BY_OTHER_USER",
    });
    expect(world.accounts).toHaveLength(1);
  });

  it("re-adding a removed tracking-only account revives the same row", async () => {
    signIn("org-c", "BRAND");
    world.accounts = [
      fakeAccount({
        id: "acc-old",
        provider: "PUBLIC_HANDLE",
        accessToken: "",
        platformUserId: "handle:maya.glow",
        username: "Maya.Glow",
        disconnectedAt: new Date("2026-10-01T00:00:00Z"),
      }),
    ];
    const res = await POST(...req({ ...ADD, campaignId: "d-own" }));
    expect(res.status).toBe(201);
    expect((await res.json()).account.id).toBe("acc-old");
    expect(world.accounts).toHaveLength(1);
    expect(world.accounts[0]).toMatchObject({ disconnectedAt: null, campaignId: "d-own" });
  });

  it.each([
    ["Facebook", { platform: "FACEBOOK", handle: "maya" }],
    ["Snapchat", { platform: "SNAPCHAT", handle: "maya" }],
    ["a handle with spaces", { platform: "INSTAGRAM", handle: "maya glow" }],
    ["an unknown key", { ...ADD, password: "hunter2" }],
    ["no handle", { platform: "INSTAGRAM" }],
    ["non-JSON", "nope"],
  ])("400s %s", async (_l, body) => {
    signIn("org-c", "BRAND");
    expect((await POST(...req(body))).status).toBe(400);
    expect(world.accounts).toHaveLength(0);
  });

  it.each([
    ["another student's deal", "d-other"],
    ["the community's own program row", "d-program"],
    ["an unknown deal", "nope"],
  ])("404s a campaignId that is %s", async (_l, campaignId) => {
    signIn("org-c", "BRAND");
    const res = await POST(...req({ ...ADD, campaignId }));
    expect(res.status).toBe(404);
    expect(world.accounts).toHaveLength(0);
  });

  it("onto a deal: the inspiration links pick the account up, as the student's own attach does", async () => {
    signIn("org-c", "BRAND");
    expect((await POST(...req({ ...ADD, campaignId: "d-own" }))).status).toBe(201);
    expect(mockInspiration).toHaveBeenCalledWith({
      creatorId: "creator-1",
      target: { id: "d-own", brandId: null, masterCampaignId: null },
      previousCampaignId: null,
    });
  });

  it("a student who left the roster mid-request is not written to: 404, no row", async () => {
    signIn("org-c", "BRAND");
    const transaction = mockPrisma.$transaction.getMockImplementation()!;
    mockPrisma.$transaction.mockImplementationOnce(async (fn) => {
      world.members.delete("org-c|creator-1");
      return transaction(fn);
    });
    const res = await POST(...req(ADD));
    expect(res.status).toBe(404);
    expect(world.accounts).toHaveLength(0);
  });

  it("a brand-sponsored deal is refused with the tracking-only reason, nothing written", async () => {
    signIn("org-c", "BRAND");
    const res = await POST(...req({ ...ADD, campaignId: "d-sponsored" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      "A username-only account can't be attached to a brand-sponsored UGC deal. Connect the account with login first.",
    );
    expect(world.accounts).toHaveLength(0);
  });

  it("two adds of one handle at once leave one row", async () => {
    signIn("org-c", "BRAND");
    const [a, b] = await Promise.all([POST(...req(ADD)), POST(...req({ ...ADD, handle: "maya.glow" }))]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(world.accounts).toHaveLength(1);
  });

  it("a serialization conflict is replayed, not surfaced", async () => {
    signIn("org-c", "BRAND");
    mockPrisma.$transaction.mockImplementationOnce(async () => {
      throw Object.assign(new Error("write conflict"), { code: "P2034" });
    });
    expect((await POST(...req(ADD))).status).toBe(201);
    expect(world.accounts).toHaveLength(1);
  });

  it("Silent: no notification", async () => {
    signIn("org-c", "BRAND");
    await POST(...req(ADD));
    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
  });
});

describe("POST · the first scrape starts now (owner 2026-11-05)", () => {
  it("a 201 add queues the new row's first read exactly once", async () => {
    signIn("org-c", "BRAND");
    const res = await POST(...req({ ...ADD, campaignId: "d-own" }));
    expect(res.status).toBe(201);
    const { account } = await res.json();
    expect(mockKick).toHaveBeenCalledTimes(1);
    expect(mockKick).toHaveBeenCalledWith(account.id, "coach-add");
  });

  it("is scheduled right after the commit: a throw in a later post-commit step cannot skip it", async () => {
    signIn("org-c", "BRAND");
    mockMatch.mockRejectedValueOnce(new Error("match trigger down"));
    await expect(POST(...req({ ...ADD, campaignId: "d-own" }))).rejects.toThrow("match trigger down");
    expect(mockKick).toHaveBeenCalledTimes(1);
    expect(mockKick.mock.invocationCallOrder[0]).toBeLessThan(mockMatch.mock.invocationCallOrder[0]);
  });

  it("a refused add (409, 400, 404) queues nothing", async () => {
    signIn("org-c", "BRAND");
    world.accounts = [fakeAccount({ id: "acc-login", username: "maya.glow", provider: "POST_FOR_ME" })];
    expect((await POST(...req(ADD))).status).toBe(409);
    expect((await POST(...req({ ...ADD, handle: "bad handle!" }))).status).toBe(400);
    expect((await POST(...req({ platform: "INSTAGRAM", handle: "fresh.one", campaignId: "d-other" }))).status).toBe(404);
    expect(mockKick).not.toHaveBeenCalled();
  });
});

describe("POST · rate limit (30 an hour per coach)", () => {
  it("the 31st call in the hour is 429", async () => {
    signIn("org-c", "BRAND");
    for (let i = 0; i < 30; i++) expect((await POST(...req({ platform: "FACEBOOK", handle: "x" }))).status).toBe(400);
    const res = await POST(...req(ADD));
    expect(res.status).toBe(429);
    expect(world.accounts).toHaveLength(0);
  });
});

it("is registered mutation-only and exports only POST", async () => {
  expect(IMPERSONATION_ROUTE_CLASSES["app/api/org/members/[creatorId]/accounts/route.ts"]).toBe(
    "mutation-only (middleware-blocked)",
  );
  const mod = await import("@/app/api/org/members/[creatorId]/accounts/route");
  expect(Object.keys(mod)).toEqual(["POST"]);
});
