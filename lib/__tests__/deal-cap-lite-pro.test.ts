/**
 * THE UGC-DEAL CAP: LITE 3, PRO 5, MAX UNLIMITED — AND THE FOUR THINGS THAT
 * MUST STAY TRUE AROUND IT.
 *
 * Owner, 2026-09-02, verbatim: *"limit the pro UGC deals to Just Five total,
 * boosted or normal. Also for the light plan, limited to three"*.
 *
 * This file pins the four claims that are easy to break one at a time:
 *
 *   1. THE NUMBERS. LITE 3, PRO 5, MAX untouched. A cap that drifts silently is
 *      a card that lies, in whichever direction it drifts.
 *   2. IT IS ENFORCED WHERE A DEAL IS CREATED, not merely printed on a pricing
 *      card. `canCreateCampaign` (lib/plan.ts) is the one door every creation
 *      path routes through — POST /api/campaigns, the invite-accept route, and
 *      both join-campaign paths — so it is the only place this has to hold.
 *   3. THE BOOSTED ALLOWANCE IS A SUBSET, NOT AN ADDITION. There is ONE
 *      counter. `BOOSTED_CAMPAIGN_CEILING[tier]` may never exceed
 *      `PLAN_LIMITS[tier].campaigns` — PRO is 5 deals of which up to 3 may be
 *      boosted, never 5 + 3.
 *   4. AN OVER-CAP CREATOR LOSES NOTHING. They keep every deal they hold and
 *      are refused only on creating a NEW one; the way back under the cap is
 *      the reversible soft-archive in lib/campaign-archive.ts, never a delete.
 *
 * ⚠️ CLAIM 4 IS THE ONE WITH REAL MONEY BEHIND IT. A pricing change that
 * truncates existing customers' data is unrecoverable, so the assertions below
 * check the NEGATIVE (nothing calls delete) as well as the positive.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    scheduledPost: { count: vi.fn() },
    campaign: {
      count: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    connectedAccount: { updateMany: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ stripe: {}, planForPriceId: vi.fn() }));

import { canCreateCampaign, getCampaignLimit, PLAN_LIMITS } from "@/lib/plan";
import { PLAN_LIMITS as MARKETED_PLAN_LIMITS } from "@/lib/plan-features";
import {
  BOOSTED_CAMPAIGN_CEILING,
  INCLUDED_BOOSTED_CAMPAIGNS,
} from "@/lib/plan/boosted-campaigns";
import { PLAN_TIERS } from "@/lib/plan-tiers";
import { reconcileDowngrade } from "@/lib/campaign-archive";

/** Give the plan lookup a user on `plan`, holding `held` active deals. */
function creatorOn(plan: string, held: number) {
  prismaMock.user.findUnique.mockResolvedValue({ plan, trialEndsAt: null });
  prismaMock.campaign.count.mockResolvedValue(held);
}

describe("1. the caps themselves", () => {
  beforeEach(() => vi.clearAllMocks());

  it("LITE is 3 and PRO is 5, in the marketed table and the enforced one", () => {
    // Both tables, because they are the pair that historically drifted: the
    // enforced `PLAN_LIMITS` in lib/plan.ts re-exports the marketed rows, and
    // a future edit that breaks that aliasing is exactly what this catches.
    expect(MARKETED_PLAN_LIMITS.lite.campaigns).toBe(3);
    expect(MARKETED_PLAN_LIMITS.pro.campaigns).toBe(5);
    expect(PLAN_LIMITS.LITE.campaigns).toBe(3);
    expect(PLAN_LIMITS.PRO.campaigns).toBe(5);
  });

  it("MAX and ADMIN are untouched — the owner did not ask", () => {
    expect(MARKETED_PLAN_LIMITS.max.campaigns).toBe(Infinity);
    expect(PLAN_LIMITS.MAX.campaigns).toBe(Infinity);
    expect(PLAN_LIMITS.ADMIN.campaigns).toBe(Infinity);
    // The other two fields on the LITE/PRO rows must not have moved either — a
    // cap change is not a licence to retune posts/day.
    expect(PLAN_LIMITS.LITE.postsPerDay).toBe(40);
    expect(PLAN_LIMITS.PRO.postsPerDay).toBe(60);
    expect(PLAN_LIMITS.MAX.postsPerDay).toBe(100);
  });
});

describe("2. enforced where a deal is created", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["LITE", 3],
    ["PRO", 5],
  ] as const)("%s is allowed below the cap and refused AT it", async (plan, cap) => {
    creatorOn(plan, cap - 1);
    expect((await canCreateCampaign("u1")).allowed).toBe(true);

    creatorOn(plan, cap);
    expect((await canCreateCampaign("u1")).allowed).toBe(false);
  });

  it("the refusal names the plan, what they hold, and the cap", async () => {
    // ⛔ NEVER a bare "limit reached". A creator refused here is usually one who
    // was already over the cap when it changed, so the sentence has to answer
    // "why now?" — and it must not tell them to DELETE anything.
    creatorOn("PRO", 7);
    const result = await canCreateCampaign("u1");
    expect(result.allowed).toBe(false);
    if (result.allowed) throw new Error("unreachable");
    expect(result.reason).toContain("Creator Pro");
    expect(result.reason).toContain("5");
    expect(result.reason).toContain("7");
    expect(result.reason).toContain("Archive");
    expect(result.reason.toLowerCase()).not.toContain("delete");
    // The copy rule: UGC Deal, never "campaign".
    expect(result.reason.toLowerCase()).not.toContain("campaign");
  });

  it("MAX still short-circuits before it even counts", async () => {
    creatorOn("MAX", 500);
    expect((await canCreateCampaign("u1")).allowed).toBe(true);
    expect(prismaMock.campaign.count).not.toHaveBeenCalled();
  });

  it("getCampaignLimit reports the finite cap to the UI, null only for unlimited", async () => {
    creatorOn("PRO", 2);
    await expect(getCampaignLimit("u1")).resolves.toEqual({ used: 2, limit: 5 });
    creatorOn("LITE", 1);
    await expect(getCampaignLimit("u1")).resolves.toEqual({ used: 1, limit: 3 });
    creatorOn("MAX", 9);
    // `null` IS the wire spelling of unlimited — `Infinity` does not survive
    // JSON, so a raw number here would reach the client as `null` anyway.
    await expect(getCampaignLimit("u1")).resolves.toEqual({ used: 9, limit: null });
  });
});

describe("3. boosted is a SUBSET of the total, not a second counter", () => {
  it.each(PLAN_TIERS)(
    "%s: the boosted ceiling never exceeds the total deal cap",
    (tier) => {
      const total =
        tier === "ADMIN"
          ? Infinity
          : MARKETED_PLAN_LIMITS[
              tier.toLowerCase() as "free" | "lite" | "pro" | "max"
            ].campaigns;
      expect(BOOSTED_CAMPAIGN_CEILING[tier]).toBeLessThanOrEqual(total);
      // …and the INCLUSION never exceeds the ceiling, which is the invariant
      // lib/plan/__tests__/boosted-campaigns.test.ts already owns; restated
      // here only so the three numbers are checked as one chain.
      expect(INCLUDED_BOOSTED_CAMPAIGNS[tier]).toBeLessThanOrEqual(
        BOOSTED_CAMPAIGN_CEILING[tier],
      );
    },
  );

  it("PRO is 5 total, of which up to 3 may be boosted — never 5 + 3", () => {
    expect(MARKETED_PLAN_LIMITS.pro.campaigns).toBe(5);
    expect(BOOSTED_CAMPAIGN_CEILING.PRO).toBe(3);
    expect(INCLUDED_BOOSTED_CAMPAIGNS.PRO).toBe(1);
    // Anti-vacuity: the ceiling is a real constraint inside the total, not a
    // number that happens to be smaller. If someone ever "adds" the two, this
    // is the sentence that reads as false.
    expect(BOOSTED_CAMPAIGN_CEILING.PRO).toBeLessThan(
      MARKETED_PLAN_LIMITS.pro.campaigns,
    );
  });

  it("LITE holds 3 deals and none of them may be boosted", () => {
    expect(MARKETED_PLAN_LIMITS.lite.campaigns).toBe(3);
    expect(BOOSTED_CAMPAIGN_CEILING.LITE).toBe(0);
    expect(INCLUDED_BOOSTED_CAMPAIGNS.LITE).toBe(0);
  });
});

describe("4. an over-cap creator keeps every deal", () => {
  beforeEach(() => vi.clearAllMocks());

  it("a PRO creator holding 8 is refused a NEW deal and nothing is archived or deleted", async () => {
    creatorOn("PRO", 8);
    const result = await canCreateCampaign("u1");

    expect(result.allowed).toBe(false);
    // The refusal is the WHOLE effect. Reading the cap must never mutate.
    expect(prismaMock.campaign.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.campaign.delete).not.toHaveBeenCalled();
    expect(prismaMock.campaign.deleteMany).not.toHaveBeenCalled();
  });

  it("reconciling a downgrade ARCHIVES the overflow — it never deletes", async () => {
    // The creator picks 5 of their 8; the other 3 are soft-archived with
    // `DOWNGRADE`, which is the reason `restoreCampaignsOnUpgrade` looks for.
    // A MANUAL archive is deliberately NOT auto-restored, so a forced archive
    // must never be stamped MANUAL.
    prismaMock.user.findUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null });
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
    prismaMock.campaign.findMany.mockResolvedValue(ids.map((id) => ({ id })));
    prismaMock.campaign.updateMany.mockResolvedValue({ count: 3 });

    const result = await reconcileDowngrade("u1", ["a", "b", "c", "d", "e"], {
      user: prismaMock.user,
      campaign: prismaMock.campaign,
    } as never);

    expect(result).toEqual({ ok: true, archivedCount: 3, keptCount: 5 });
    expect(prismaMock.campaign.delete).not.toHaveBeenCalled();
    expect(prismaMock.campaign.deleteMany).not.toHaveBeenCalled();

    const [[call]] = prismaMock.campaign.updateMany.mock.calls;
    expect(call.where.id.in.sort()).toEqual(["f", "g", "h"]);
    expect(call.data.archiveReason).toBe("DOWNGRADE");
    expect(call.data.archivedAt).toBeInstanceOf(Date);
    // ⛔ Nothing but the two archive columns is written. Posts, videos,
    // accounts, payments and earnings are untouched by construction.
    expect(Object.keys(call.data).sort()).toEqual(["archiveReason", "archivedAt"]);
  });

  it("a creator already UNDER the cap cannot reconcile, so nobody can self-archive by accident", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null });
    prismaMock.campaign.findMany.mockResolvedValue(
      ["a", "b", "c"].map((id) => ({ id })),
    );

    const result = await reconcileDowngrade("u1", ["a"], {
      user: prismaMock.user,
      campaign: prismaMock.campaign,
    } as never);

    expect(result.ok).toBe(false);
    expect(prismaMock.campaign.updateMany).not.toHaveBeenCalled();
  });
});
