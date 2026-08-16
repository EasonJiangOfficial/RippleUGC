/**
 * A joined replica cannot be boosted — GET names it, POST refuses it.
 *
 * Join copies someone else's program. Boosting is set on the campaign you
 * own. The wizard never offers Boosted; this file is the charge the wizard
 * is protecting: POST /boost on a replica is 403 JOINED_REPLICA and spends
 * nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: vi.fn(async () => undefined),
}));
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: async () => "https://calendar.app.google/partner-call",
}));

const mockRequireCreatorWithPlan = vi.hoisted(() =>
  vi.fn(async () => ({
    userId: "u1",
    plan: "PRO",
    creditMetered: true,
    error: null,
  })),
);
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: () => mockRequireCreatorWithPlan(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: async () => null,
}));

import { createBoostedFakePrisma } from "@/lib/plan/__tests__/fake-boosted-prisma";
import { GET, POST } from "@/app/api/campaigns/[id]/boost/route";
import { BOOSTED_CAMPAIGN_REF_TYPE } from "@/lib/plan/boosted-campaigns";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";

const fp = createBoostedFakePrisma();
holder.current = fp.client;

const ANCHOR = new Date("2025-03-15T09:30:00.000Z");
const NOW = new Date("2026-07-20T03:20:00.000Z");
const params = (id: string) => ({ params: Promise.resolve({ id }) });

const boostLedger = () =>
  [...fp.ledgerEntries.values()].filter((e) => e.refType === BOOSTED_CAMPAIGN_REF_TYPE);

async function fund(id: string) {
  fp.seedUser({ id, plan: "PRO", createdAt: ANCHOR });
  const user = fp.users.get(id)!;
  await grantCycleCredits({
    userId: id,
    plan: "PRO",
    cycleKey: billingCycleKey(user, NOW),
  });
}

beforeEach(() => {
  fp.reset();
  mockRequireCreatorWithPlan.mockResolvedValue({
    userId: "u1",
    plan: "PRO",
    creditMetered: true,
    error: null,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("a joined replica cannot be boosted", () => {
  it("GET /boost names JOINED_REPLICA before the creator confirms", async () => {
    await fund("u1");
    fp.seedCampaign({ id: "replica-1", userId: "u1", masterCampaignId: "master-1" });

    const res = await GET(new Request("http://localhost/x"), params("replica-1"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { blockedReason?: string; boosted?: boolean };
    expect(body.blockedReason).toBe("JOINED_REPLICA");
    expect(body.boosted).toBe(false);
    expect(boostLedger()).toHaveLength(0);
    expect(fp.campaigns.get("replica-1")!.fulfilment).toBe("NORMAL");
  });

  it("POST /boost is 403 JOINED_REPLICA and spends nothing — even with a live booking URL", async () => {
    await fund("u1");
    fp.seedCampaign({ id: "replica-1", userId: "u1", masterCampaignId: "master-1" });
    const before = (await fp.client.creditAccount.findUnique({ where: { userId: "u1" } }))!
      .balanceCredits.toNumber();

    const res = await POST(new Request("http://localhost/x"), params("replica-1"));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { reason?: string; error?: string };
    expect(body.reason).toBe("JOINED_REPLICA");
    expect(body.error).toMatch(/copy of a campaign you joined/i);
    expect(fp.campaigns.get("replica-1")!.fulfilment).toBe("NORMAL");
    expect(boostLedger()).toHaveLength(0);
    const after = (await fp.client.creditAccount.findUnique({ where: { userId: "u1" } }))!
      .balanceCredits.toNumber();
    expect(after).toBe(before);
  });

  it("an owned campaign is not a replica — POST still reaches the call gate, not JOINED_REPLICA", async () => {
    await fund("u1");
    fp.seedCampaign({ id: "owned", userId: "u1", masterCampaignId: null });

    const res = await POST(new Request("http://localhost/x"), params("owned"));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { reason?: string };
    expect(body.reason).toBe("PARTNER_CALL_REQUIRED");
    expect(fp.campaigns.get("owned")!.fulfilment).toBe("NORMAL");
  });
});
