/**
 * ⛔ BOOSTING IS ONE-WAY FOR A CREATOR.
 *
 * Owner, verbatim (2026-08-26): *"and for the boosted campaigns you shouldnt
 * be able to revert it to normal"*.
 *
 * The load-bearing assertion is not the status code but the ROW: a 403 that
 * already un-boosted the deal is the bug worth catching. An admin holding
 * BOOSTED_CAMPAIGNS keeps the operational escape hatch.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
const getServerSessionMock = vi.hoisted(() => vi.fn());
const userAuthFindUnique = vi.hoisted(() => vi.fn());

vi.mock("next-auth", () => ({
  getServerSession: (...a: unknown[]) => getServerSessionMock(...a),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get: (_t, prop) => {
        // `requireAdmin`'s scoped lookup is the ONE user.findUnique this file
        // stubs by hand; everything else is the boosted fake.
        if (prop === "user") {
          const real = ((holder.current as Record<string, unknown>).user ??
            {}) as Record<string, unknown> & { findUnique: (a: unknown) => unknown };
          return {
            ...real,
            // ONLY `requireAdmin`'s capability lookup is stubbed — it is the
            // one call that selects `adminCapabilities`. Everything else (the
            // billing anchor read inside `unboostCampaign`) must reach the
            // real fake, or the escape-hatch cases would fail on plumbing.
            findUnique: (args: { select?: Record<string, unknown> }) =>
              args?.select?.adminCapabilities
                ? userAuthFindUnique(args)
                : real.findUnique(args),
          };
        }
        return (holder.current as Record<string, unknown>)[prop as string];
      },
    },
  ),
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => undefined) }));
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: async () => "https://calendar.app.google/x",
}));
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: async () => ({
    userId: "u1",
    plan: "PRO",
    creditMetered: true,
    error: null,
  }),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: async () => null,
}));

import { createBoostedFakePrisma } from "@/lib/plan/__tests__/fake-boosted-prisma";
import { DELETE } from "@/app/api/campaigns/[id]/boost/route";

const fp = createBoostedFakePrisma();
holder.current = fp.client;

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const ANCHOR = new Date("2025-03-15T09:30:00.000Z");

function seedBoosted() {
  fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR });
  fp.seedCampaign({
    id: "c1",
    userId: "u1",
    fulfilment: "BOOSTED",
    boostedAt: new Date("2026-06-01"),
  });
}

beforeEach(() => {
  fp.reset();
  vi.clearAllMocks();
  seedBoosted();
});

describe("a creator cannot revert a boosted UGC Deal", () => {
  it("DELETE is a readable 403 and the deal is STILL boosted afterwards", async () => {
    getServerSessionMock.mockResolvedValue({ user: { id: "u1", adminRole: "USER" } });
    userAuthFindUnique.mockResolvedValue({ adminRole: "USER", adminCapabilities: [] });

    const res = await DELETE(new Request("http://localhost/x"), params("c1"));

    expect(res.status).toBe(403);
    const body = (await res.json()) as { error?: string; reason?: string };
    expect(body.reason).toBe("ADMIN_ONLY");
    expect(body.error).toMatch(/cannot be switched back to normal/i);
    expect(body.error).toContain("UGC Deal");
    // ⛔ THE ROW, not just the status code.
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("BOOSTED");
  });

  it("a scoped admin holding only PARTNER_CALLS is refused too", async () => {
    getServerSessionMock.mockResolvedValue({ user: { id: "p1", adminRole: "USER" } });
    userAuthFindUnique.mockResolvedValue({
      adminRole: "USER",
      adminCapabilities: ["PARTNER_CALLS"],
    });

    const res = await DELETE(new Request("http://localhost/x"), params("c1"));
    expect(res.status).toBe(403);
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("BOOSTED");
  });

  it("no session at all is 401, not the readable 403", async () => {
    getServerSessionMock.mockResolvedValue(null);
    const res = await DELETE(new Request("http://localhost/x"), params("c1"));
    expect(res.status).toBe(401);
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("BOOSTED");
  });
});

describe("an admin holding BOOSTED_CAMPAIGNS keeps the escape hatch", () => {
  it("a scoped admin with BOOSTED_CAMPAIGNS un-boosts the creator's deal", async () => {
    getServerSessionMock.mockResolvedValue({ user: { id: "p1", adminRole: "USER" } });
    userAuthFindUnique.mockResolvedValue({
      adminRole: "USER",
      adminCapabilities: ["BOOSTED_CAMPAIGNS"],
    });

    const res = await DELETE(new Request("http://localhost/x"), params("c1"));
    expect(res.status).toBe(200);
    // ⚠️ Resolved against the DEAL'S OWNER, never the admin's own id.
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("NORMAL");
  });

  it("a FULL admin un-boosts it too", async () => {
    getServerSessionMock.mockResolvedValue({ user: { id: "a1", adminRole: "ADMIN" } });
    const res = await DELETE(new Request("http://localhost/x"), params("c1"));
    expect(res.status).toBe(200);
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("NORMAL");
  });

  it("an unknown deal is 404, not a 500", async () => {
    getServerSessionMock.mockResolvedValue({ user: { id: "a1", adminRole: "ADMIN" } });
    const res = await DELETE(new Request("http://localhost/x"), params("nope"));
    expect(res.status).toBe(404);
  });
});

// ⛳ OWNER, 2026-10-19 (to a creator whose Pro might lapse): "naw it'll just be
// there but u cant post more vids unless u switch it back to normal campaign".
// The creator's way out: on a deal their plan NO LONGER covers, they switch it
// to normal posting themselves. A covered deal stays one-way (above).
describe("a creator CAN switch a deal their plan no longer covers", () => {
  beforeEach(() => {
    getServerSessionMock.mockResolvedValue({ user: { id: "u1", adminRole: "USER" } });
    userAuthFindUnique.mockResolvedValue({ adminRole: "USER", adminCapabilities: [] });
  });

  it("PRO → LITE: DELETE switches it to normal posting and detaches only partner-run accounts", async () => {
    fp.users.get("u1")!.plan = "LITE";
    fp.connectedAccounts.push(
      { id: "partner", campaignId: "c1", accessToken: "" },
      { id: "own", campaignId: "c1", accessToken: "enc-token" },
    );

    const res = await DELETE(new Request("http://localhost/x"), params("c1"));

    // RED BEFORE 2026-10-19: 403 ADMIN_ONLY on every plan.
    expect(res.status).toBe(200);
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("NORMAL");
    expect(fp.connectedAccounts.find((a) => a.id === "partner")!.campaignId).toBeNull();
    expect(fp.connectedAccounts.find((a) => a.id === "own")!.campaignId).toBe("c1");
  });

  it("an UNPAID paid deal on PRO can be switched too", async () => {
    fp.seedCampaign({ id: "c0", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-05-01") });
    fp.campaigns.get("c1")!.boostUnpaidAt = new Date("2026-07-20");

    const res = await DELETE(new Request("http://localhost/x"), params("c1"));
    expect(res.status).toBe(200);
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("NORMAL");
    expect(fp.campaigns.get("c1")!.boostUnpaidAt).toBeNull();
    // The covered deal is untouched.
    expect(fp.campaigns.get("c0")!.fulfilment).toBe("BOOSTED");
  });

  it("keeps the 3-hour freeze: a Boosted post the partner is about to post blocks the switch", async () => {
    fp.users.get("u1")!.plan = "LITE";
    fp.scheduledPosts.push({ campaignId: "c1", premiumRail: true, scheduledAt: new Date(Date.now() + 60 * 60 * 1000), status: "SCHEDULED" });

    const res = await DELETE(new Request("http://localhost/x"), params("c1"));
    expect(res.status).toBe(409);
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("BOOSTED");
  });
});
