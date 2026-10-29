/**
 * THE UGC-DEAL CAP: LITE 3, PRO 3, MAX 10, ADMIN UNLIMITED — AND THE THREE
 * THINGS THAT MUST STAY TRUE AROUND IT.
 *
 * Owner, 2026-09-02: *"limit the pro UGC deals to Just Five total ... for the
 * light plan, limited to three"*. SUPERSEDED 2026-10-21 — owner: *"revert the
 * prices to the previous versions"*, answered "Old plans exactly": the pre-V2
 * caps are back (PRO 3, MAX 10). LITE is a sold plan again (owner,
 * 2026-10-23) and keeps 3. Boosted deals no longer exist, so the old "boosted is a subset of the
 * total" chain (claim 3) went with them.
 *
 *   1. THE NUMBERS. A cap that drifts silently is a card that lies.
 *   2. IT IS ENFORCED WHERE A DEAL IS CREATED, not merely printed on a pricing
 *      card. `canCreateCampaign` (lib/plan.ts) is the one door every creation
 *      path routes through.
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
import { LEGACY_LITE_LIMITS, PLAN_LIMITS as MARKETED_PLAN_LIMITS } from "@/lib/plan-features";
import { reconcileDowngrade } from "@/lib/campaign-archive";

/** Give the plan lookup a user on `plan`, holding `held` active deals. */
function creatorOn(plan: string, held: number) {
  prismaMock.user.findUnique.mockResolvedValue({ plan, trialEndsAt: null });
  prismaMock.campaign.count.mockResolvedValue(held);
}

describe("1. the caps themselves", () => {
  beforeEach(() => vi.clearAllMocks());

  // 2026-10-23 ruling: the new Lite holds 1 UGC deal; the old Lite subscribers keep 3.
  it("LITE is 1 (legacy 3), PRO is 3 and MAX is 10, in the marketed table and the enforced one", () => {
    // Both tables, because they are the pair that historically drifted: the
    // enforced `PLAN_LIMITS` in lib/plan.ts re-exports the marketed rows, and
    // a future edit that breaks that aliasing is exactly what this catches.
    expect(MARKETED_PLAN_LIMITS.lite.campaigns).toBe(1);
    expect(LEGACY_LITE_LIMITS.campaigns).toBe(3);
    expect(MARKETED_PLAN_LIMITS.pro.campaigns).toBe(3);
    expect(MARKETED_PLAN_LIMITS.max.campaigns).toBe(10);
    expect(PLAN_LIMITS.LITE.campaigns).toBe(1);
    expect(PLAN_LIMITS.PRO.campaigns).toBe(3);
    expect(PLAN_LIMITS.MAX.campaigns).toBe(10);
  });

  it("ADMIN stays unlimited, and posts/day is the pre-V2 ladder", () => {
    expect(PLAN_LIMITS.ADMIN.campaigns).toBe(Infinity);
    // 2026-10-23 ruling: LITE 5, PRO 20, MAX 40. The old Lite subscribers keep 40.
    expect(PLAN_LIMITS.LITE.postsPerDay).toBe(5);
    expect(LEGACY_LITE_LIMITS.postsPerDay).toBe(40);
    expect(PLAN_LIMITS.PRO.postsPerDay).toBe(20);
    expect(PLAN_LIMITS.MAX.postsPerDay).toBe(40);
  });
});

describe("2. enforced where a deal is created", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["LITE", 1], // 2026-10-23 ruling
    ["PRO", 3],
    ["MAX", 10],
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
    expect(result.reason).toContain("3");
    expect(result.reason).toContain("7");
    expect(result.reason).toContain("Archive");
    expect(result.reason.toLowerCase()).not.toContain("delete");
    // The copy rule: UGC Deal, never "campaign".
    expect(result.reason.toLowerCase()).not.toContain("campaign");
  });

  it("a lapsed trial (FREE) is told the trial ended, never that it is on a \"Free\" plan", async () => {
    // Owner, 2026-10-23: "there is no free tier, theres lite, pro and max".
    creatorOn("FREE", 1);
    const result = await canCreateCampaign("u1");
    expect(result.allowed).toBe(false);
    if (result.allowed) throw new Error("unreachable");
    expect(result.reason).toBe(
      "Your trial has ended. Choose Lite, Pro or Max to add UGC deals.",
    );
  });

  it("a full ADMIN still short-circuits before it even counts", async () => {
    // ⬅️ Was MAX until 2026-10-21; MAX is capped at 10 again.
    prismaMock.user.findUnique.mockResolvedValue({ plan: "MAX", adminRole: "ADMIN", trialEndsAt: null });
    prismaMock.campaign.count.mockResolvedValue(500);
    expect((await canCreateCampaign("u1")).allowed).toBe(true);
    expect(prismaMock.campaign.count).not.toHaveBeenCalled();
  });

  it("getCampaignLimit reports the finite cap to the UI, null only for unlimited", async () => {
    creatorOn("PRO", 2);
    await expect(getCampaignLimit("u1")).resolves.toEqual({ used: 2, limit: 3 });
    creatorOn("LITE", 1);
    // 2026-10-23 ruling: the new Lite holds 1.
    await expect(getCampaignLimit("u1")).resolves.toEqual({ used: 1, limit: 1 });
    creatorOn("MAX", 9);
    await expect(getCampaignLimit("u1")).resolves.toEqual({ used: 9, limit: 10 });
    // `null` IS the wire spelling of unlimited — `Infinity` does not survive
    // JSON, so a raw number here would reach the client as `null` anyway.
    prismaMock.user.findUnique.mockResolvedValue({ plan: "MAX", adminRole: "ADMIN", trialEndsAt: null });
    prismaMock.campaign.count.mockResolvedValue(9);
    await expect(getCampaignLimit("u1")).resolves.toEqual({ used: 9, limit: null });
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

  // SPEC CHANGE 2026-10-21 (owner: existing deals stay on PRO / MAX; review
  // m2): reconcile is a LITE / FREE path now, so the over-cap creator is LITE.
  it("reconciling a downgrade ARCHIVES the overflow — it never deletes", async () => {
    // The creator picks 3 of their 8 (a legacy Lite subscriber's cap, 2026-10-23
    // ruling); the other 5 are soft-archived with
    // `DOWNGRADE`, which is the reason `restoreCampaignsOnUpgrade` looks for.
    // A MANUAL archive is deliberately NOT auto-restored, so a forced archive
    // must never be stamped MANUAL.
    prismaMock.user.findUnique.mockResolvedValue({ plan: "LITE", trialEndsAt: null, liteLegacyLimits: true });
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
    prismaMock.campaign.findMany.mockResolvedValue(ids.map((id) => ({ id })));
    prismaMock.campaign.updateMany.mockResolvedValue({ count: 5 });

    const result = await reconcileDowngrade("u1", ["a", "b", "c"], {
      user: prismaMock.user,
      campaign: prismaMock.campaign,
    } as never);

    expect(result).toEqual({ ok: true, archivedCount: 5, keptCount: 3 });
    expect(prismaMock.campaign.delete).not.toHaveBeenCalled();
    expect(prismaMock.campaign.deleteMany).not.toHaveBeenCalled();

    const [[call]] = prismaMock.campaign.updateMany.mock.calls;
    expect(call.where.id.in.sort()).toEqual(["d", "e", "f", "g", "h"]);
    expect(call.data.archiveReason).toBe("DOWNGRADE");
    expect(call.data.archivedAt).toBeInstanceOf(Date);
    // ⛔ Nothing but the two archive columns is written. Posts, videos,
    // accounts, payments and earnings are untouched by construction.
    expect(Object.keys(call.data).sort()).toEqual(["archiveReason", "archivedAt"]);
  });

  it.each(["PRO", "MAX"])("a %s creator OVER the restored cap keeps every deal: reconcile refuses and archives nothing", async (plan) => {
    prismaMock.user.findUnique.mockResolvedValue({ plan, trialEndsAt: null });
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"];
    prismaMock.campaign.findMany.mockResolvedValue(ids.map((id) => ({ id })));

    const result = await reconcileDowngrade("u1", ids.slice(0, plan === "PRO" ? 3 : 10), {
      user: prismaMock.user,
      campaign: prismaMock.campaign,
    } as never);

    expect(result.ok).toBe(false);
    expect(prismaMock.campaign.updateMany).not.toHaveBeenCalled();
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
