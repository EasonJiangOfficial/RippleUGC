/**
 * boosted-rail-02 — unboostCampaign's detachPartnerAccountsFromCampaign is a no-op in its only caller:
 * the locked snapshot is BOOSTED, so isAdminControlledConnect is true and the helper returns 0.
 * Black-box repro: admin DELETE /api/campaigns/<boosted>/boost → 200, then the token-less PARTNER rows
 * still carry campaignId, and the creator can DELETE / re-point / disconnect them (all 200).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy({}, { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] }),
}));
vi.mock("@/lib/notification-service", () => ({ createNotification: vi.fn(async () => ({})) }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => undefined), resolveAlert: vi.fn(async () => undefined) }));
vi.mock("@/lib/site-settings", () => ({ getPartnerCallBookingUrl: vi.fn(async () => null) }));
import { createBoostedFakePrisma } from "@/lib/plan/__tests__/fake-boosted-prisma";
const real = createBoostedFakePrisma();
holder.current = real.client;
import { unboostCampaign } from "@/lib/plan/boosted-campaign-billing";

beforeEach(() => real.reset());

describe("boosted-rail-02: un-boost detaches the token-less partner handles", () => {
  it("nulls campaignId on the PARTNER rows when an admin takes the deal off the rail", async () => {
    real.seedUser({ id: "u1", plan: "MAX", createdAt: new Date("2026-01-15T00:00:00Z") });
    real.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-08-01T00:00:00Z") });
    real.connectedAccounts.push({ id: "partner-tt", campaignId: "c1", accessToken: "" });
    real.connectedAccounts.push({ id: "own-yt", campaignId: "c1", accessToken: "enc:token" });

    const r = await unboostCampaign({ userId: "u1", campaignId: "c1", now: new Date("2026-09-05T12:00:00Z") });
    expect(r.ok).toBe(true);
    expect(real.campaigns.get("c1")?.fulfilment).toBe("NORMAL");
    // The docblock on the boost route: "BOOSTED → NORMAL detaches token-less partner rows only".
    expect(real.connectedAccounts.find((a) => a.id === "partner-tt")?.campaignId).toBeNull();
    expect(real.connectedAccounts.find((a) => a.id === "own-yt")?.campaignId).toBe("c1");
  });
});
