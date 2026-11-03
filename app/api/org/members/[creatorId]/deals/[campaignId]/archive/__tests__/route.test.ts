/**
 * POST / DELETE /api/org/members/[creatorId]/deals/[campaignId]/archive — a
 * community coach archives and restores a student's UGC deal. No hard delete.
 *
 * Real: the gate, lib/org/member-deal-edit.ts, and lib/campaign-archive.ts
 * (archiveCampaign / restoreCampaign) against lib/org/__tests__/coach-world.ts.
 * The restore's cap is the STUDENT's (`world.caps`, counted from the world's
 * active personal deals). Stubbed: the admin act-as guard.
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
vi.mock("@/lib/plan", async (orig) => ({
  ...(await orig<typeof import("@/lib/plan")>()),
  dealCapStatus: (await import("@/lib/org/__tests__/coach-world")).fakeDealCapStatus,
}));

import { POST, DELETE } from "@/app/api/org/members/[creatorId]/deals/[campaignId]/archive/route";
import { IMPERSONATION_ROUTE_CLASSES } from "@/lib/community/impersonation-route-classes";
import { coachArchivedDeals, coachEditableDeals } from "@/lib/org/member-deal-edit";
import { fakeDeal, mockPrisma, resetWorld, world } from "@/lib/org/__tests__/coach-world";

const GATE = { orgId: "org-c", orgKind: "COMMUNITY" as const };

function signIn(id: string | null, role = "CREATOR") {
  mockGetServerSession.mockResolvedValue(id ? { user: { id, role } } : null);
}

function req(method: "POST" | "DELETE", opts: { creatorId?: string; campaignId?: string; query?: string } = {}) {
  const creatorId = opts.creatorId ?? "creator-1";
  const campaignId = opts.campaignId ?? "d-live";
  return [
    new NextRequest(
      `http://localhost/api/org/members/${creatorId}/deals/${campaignId}/archive${opts.query ?? "?orgKind=community"}`,
      { method },
    ),
    { params: Promise.resolve({ creatorId, campaignId }) },
  ] as const;
}

const archive = (o?: Parameters<typeof req>[1]) => POST(...req("POST", o));
const restore = (o?: Parameters<typeof req>[1]) => DELETE(...req("DELETE", o));
const deal = (id: string) => world.deals.find((d) => d.id === id)!;

beforeEach(() => {
  vi.clearAllMocks();
  resetWorld();
  world.deals = [
    fakeDeal({ id: "d-live", name: "Live" }),
    fakeDeal({ id: "d-old", name: "Old", archivedAt: new Date("2026-10-01T00:00:00Z"), archiveReason: "MANUAL" }),
    fakeDeal({ id: "d-sponsored", name: "Acme Q4", brandId: "org-b" }),
    fakeDeal({ id: "d-other", userId: "creator-2", name: "Theirs" }),
    fakeDeal({
      id: "d-replica-old",
      name: "Starter",
      masterCampaignId: "m-1",
      archivedAt: new Date("2026-10-02T00:00:00Z"),
      archiveReason: "MANUAL",
    }),
  ];
});

describe("gate (nothing changes on any refusal)", () => {
  it.each([
    ["not a member of this community", () => signIn("org-c2", "BRAND"), 403],
    ["a brand org", () => signIn("org-b", "BRAND"), 403],
    ["no session", () => signIn(null), 401],
  ])("%s -> %s on both verbs", async (_l, setup, status) => {
    setup();
    expect((await archive()).status).toBe(status);
    expect((await restore({ campaignId: "d-old" })).status).toBe(status);
    expect(deal("d-live").archivedAt).toBeNull();
    expect(deal("d-old").archivedAt).not.toBeNull();
  });

  it("an admin 'Log in as' session -> 403 on both verbs", async () => {
    signIn("org-c", "BRAND");
    mockGuard.mockResolvedValue(new Response(JSON.stringify({ error: "x" }), { status: 403 }));
    expect((await archive()).status).toBe(403);
    expect((await restore({ campaignId: "d-old" })).status).toBe(403);
    mockGuard.mockResolvedValue(null);
    expect(deal("d-live").archivedAt).toBeNull();
  });

  it("a missing orgKind -> 400", async () => {
    signIn("org-c", "BRAND");
    expect((await archive({ query: "" })).status).toBe(400);
  });
});

describe("archive", () => {
  it("archives (MANUAL), drops out of dealTerms and shows in archivedDeals", async () => {
    signIn("org-c", "BRAND");
    const res = await archive();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(deal("d-live")).toMatchObject({ archiveReason: "MANUAL" });
    expect(deal("d-live").archivedAt).toBeInstanceOf(Date);
    expect((await coachEditableDeals(GATE, "creator-1")).map((d) => d.id)).not.toContain("d-live");
    expect((await coachArchivedDeals(GATE, "creator-1")).map((d) => d.id)).toContain("d-live");
    // Never a hard delete.
    expect(world.deals).toHaveLength(5);
  });

  it.each([
    ["a brand-sponsored deal", "d-sponsored"],
    ["another student's deal", "d-other"],
    ["an already archived deal", "d-old"],
    ["an unknown id", "nope"],
  ])("404s %s", async (_l, id) => {
    signIn("org-c", "BRAND");
    expect((await archive({ campaignId: id })).status).toBe(404);
    expect(mockPrisma.campaign.updateMany).not.toHaveBeenCalled();
  });
});

describe("archive · roster", () => {
  it("a student who left the roster after the gate read is not archived", async () => {
    signIn("org-c", "BRAND");
    mockPrisma.brandMembership.findUnique.mockResolvedValueOnce({ id: "mem-1" });
    world.members.delete("org-c|creator-1");
    expect((await archive()).status).toBe(404);
    expect(deal("d-live").archivedAt).toBeNull();
  });
});

describe("restore", () => {
  it("restores with room under the student's cap", async () => {
    signIn("org-c", "BRAND");
    world.caps["creator-1"] = { plan: "PRO", limit: 3 };
    const res = await restore({ campaignId: "d-old" });
    expect(res.status).toBe(200);
    expect(deal("d-old").archivedAt).toBeNull();
    expect((await coachEditableDeals(GATE, "creator-1")).map((d) => d.id)).toContain("d-old");
  });

  it("at the student's cap: 403 DEAL_CAP in the third person, nothing restored", async () => {
    signIn("org-c", "BRAND");
    world.caps["creator-1"] = { plan: "LITE", limit: 1 };
    const res = await restore({ campaignId: "d-old" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "Maya is on Ripple Lite, which includes 1 UGC deal, and they have 1. They can upgrade, or you can archive one.",
      code: "DEAL_CAP",
    });
    expect(deal("d-old").archivedAt).not.toBeNull();
  });

  it("archive one, then the restore fits: the round trip the coach uses to swap deals", async () => {
    signIn("org-c", "BRAND");
    world.caps["creator-1"] = { plan: "LITE", limit: 1 };
    expect((await archive()).status).toBe(200);
    expect((await restore({ campaignId: "d-old" })).status).toBe(200);
    expect(deal("d-old").archivedAt).toBeNull();
    expect(deal("d-live").archivedAt).not.toBeNull();
  });

  it("a standalone-master replica never counts toward the cap, so it restores at the cap", async () => {
    signIn("org-c", "BRAND");
    world.caps["creator-1"] = { plan: "LITE", limit: 1 };
    expect((await restore({ campaignId: "d-replica-old" })).status).toBe(200);
    expect(deal("d-replica-old").archivedAt).toBeNull();
  });

  it("the count and the restore run under the student's deal-cap lock", async () => {
    signIn("org-c", "BRAND");
    await restore({ campaignId: "d-old" });
    expect(mockPrisma.$transaction).toHaveBeenCalled();
    expect(mockPrisma.$executeRaw).toHaveBeenCalled();
    const sql = JSON.stringify(mockPrisma.$executeRaw.mock.calls[0]);
    expect(sql).toContain("deal-create:creator-1");
  });

  it("an active deal that now uses the archived deal's name -> 409, nothing restored", async () => {
    signIn("org-c", "BRAND");
    world.deals.push(fakeDeal({ id: "d-new-old", name: "Old" }));
    const res = await restore({ campaignId: "d-old" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("A UGC deal with this name already exists");
    expect(deal("d-old").archivedAt).not.toBeNull();
  });

  it("a student who left the roster after the gate read is not restored", async () => {
    signIn("org-c", "BRAND");
    mockPrisma.brandMembership.findUnique.mockResolvedValueOnce({ id: "mem-1" });
    world.members.delete("org-c|creator-1");
    expect((await restore({ campaignId: "d-old" })).status).toBe(404);
    expect(deal("d-old").archivedAt).not.toBeNull();
  });

  it.each([
    ["a live deal", "d-live"],
    ["another student's archived deal", "nope"],
  ])("404s %s", async (_l, id) => {
    signIn("org-c", "BRAND");
    expect((await restore({ campaignId: id })).status).toBe(404);
  });
});

it("is registered mutation-only and exports POST and DELETE only", async () => {
  expect(IMPERSONATION_ROUTE_CLASSES["app/api/org/members/[creatorId]/deals/[campaignId]/archive/route.ts"]).toBe(
    "mutation-only (middleware-blocked)",
  );
  const mod = await import("@/app/api/org/members/[creatorId]/deals/[campaignId]/archive/route");
  expect(Object.keys(mod).sort()).toEqual(["DELETE", "POST"]);
});
