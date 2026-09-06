/**
 * boosted-rail-05 — boostCampaign silently detaches every API-rail (has-token) account from the campaign at
 * boost time (detachOauthAccountsFromCampaign), contradicting the bind guard's "two sets of accounts" ruling
 * (lib/connected-account/campaign-bind-guard.ts) that ALLOWS the creator's own OAuth accounts on a boosted deal.
 * Black-box repro: 3 connected accounts on a NORMAL deal → POST /boost → all three campaignId=null, the campaign
 * page shows 0 accounts, no notification, nothing in the boost response.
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
import { boostCampaign } from "@/lib/plan/boosted-campaign-billing";

beforeEach(() => real.reset());

describe("boosted-rail-05: boosting a deal keeps the creator's own API accounts on it", () => {
  it("does not null campaignId on has-token accounts when NORMAL → BOOSTED", async () => {
    real.seedUser({ id: "u1", plan: "MAX", createdAt: new Date("2026-01-15T00:00:00Z") });
    real.seedCampaign({ id: "c1", userId: "u1" });
    real.connectedAccounts.push({ id: "own-ig", campaignId: "c1", accessToken: "enc:token" });
    const r = await boostCampaign({ userId: "u1", plan: "MAX", campaignId: "c1", now: new Date("2026-09-05T12:00:00Z") });
    expect(r.ok).toBe(true);
    expect(real.connectedAccounts.find((a) => a.id === "own-ig")?.campaignId).toBe("c1");
  });
});
