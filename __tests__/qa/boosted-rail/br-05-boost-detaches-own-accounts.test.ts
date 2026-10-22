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

// SPEC CHANGE (owner 2026-10-21, verbatim): "prevent peopel from using boosted
// or making boosted campaigns". Boosting is refused, so the finding's question
// (does a boost detach the creator's own accounts?) now has one answer: the
// refusal changes nothing at all, accounts included.
describe("boosted-rail-05: a refused boost keeps the creator's own API accounts on the deal", () => {
  it("refuses with RETIRED, stays NORMAL, and never touches campaignId on has-token accounts", async () => {
    real.seedUser({ id: "u1", plan: "MAX", createdAt: new Date("2026-01-15T00:00:00Z") });
    real.seedCampaign({ id: "c1", userId: "u1" });
    real.connectedAccounts.push({ id: "own-ig", campaignId: "c1", accessToken: "enc:token" });
    const r = await boostCampaign({ userId: "u1", plan: "MAX", campaignId: "c1", now: new Date("2026-09-05T12:00:00Z") });
    expect(r).toMatchObject({ ok: false, reason: "RETIRED" });
    expect(real.campaigns.get("c1")?.fulfilment).toBe("NORMAL");
    expect(real.connectedAccounts.find((a) => a.id === "own-ig")?.campaignId).toBe("c1");
  });
});
