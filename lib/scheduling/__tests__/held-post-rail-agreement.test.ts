/**
 * ⛳ A POST IS CHARGED FOR THE RAIL IT ACTUALLY GETS — INCLUDING A HELD ONE.
 *
 * ═══ THE DEFECT (Codex gpt-5.6, 2026-08, HIGH, reproduced below) ═══════════
 *   "`isChargeableScheduleIntent` ignores `willPublish` and creation passes the
 *    CURRENT plan, so a HELD premium post is charged at creation. Brand approval
 *    then independently reloads plan and Sheet availability. The row persists
 *    only `premiumRail` INTENT, never the charged/resolved rail, so re-reading
 *    mutable state cannot reconstruct the monetary decision."
 *
 * The asymmetry in one line, and it is the whole bug:
 *
 *   `resolvePublishDestination` returns PUBLISH_QUEUE for any row that is not
 *   `willPublish` (destination.ts:237) — a held post has NO destination yet.
 *   `isChargeableScheduleIntent` had no such conjunct, so it billed one.
 *
 * A held post can sit at PENDING_APPROVAL for days. Between the charge and the
 * approval the creator can downgrade, upgrade, or the operator can provision or
 * un-provision the handoff Sheet — and the approval re-derives the rail from
 * whatever is true THEN. Charged on one rail, delivered on the other, no refund.
 *
 * ═══ THE FIX THIS PINS ═════════════════════════════════════════════════════
 * The resolved rail IS already persisted — as `publishHandoff = SHEET_PENDING`
 * (the Sheet rail) or a minted `publishJobId` (the API rail). Nothing needed a
 * new column: the charge simply has to fall at the moment that marker is
 * written, from the same plan snapshot, instead of guessing days ahead of it.
 * So creation charges only a row it is actually enqueuing, and every path that
 * releases a hold charges through `recordScheduledPostPublishable`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

vi.mock("@/lib/swello/transport-selection", () => ({ selectSwelloTransportInTx: async () => false }));
import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
Object.assign(fp.client.postTarget, { findFirst: async () => null });
holder.current = fp.client;

import { grantCycleCredits } from "@/lib/credits/cycle";
import { createScheduledPostRow } from "../create";
import { recordScheduledPostPublishable } from "../hooks";
import { resolvePublishDestination } from "../destination";
import type { ScheduleIntent } from "../types";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

const PRO_CREDITS = MONTHLY_CREDIT_ALLOTMENT.PRO;
const PREMIUM = priceCredits("PREMIUM_POST");
const USER = "u_creator";

/** What `POST /api/posts` hands the seam for a post the brand must approve. */
function heldIntent(over: Partial<ScheduleIntent> = {}): ScheduleIntent {
  return {
    origin: "CREATOR_API",
    userId: USER,
    campaignId: "camp-1",
    hasVideo: true,
    hasTargets: true,
    // ⛳ THE HOLD. The brand's approve mints the publish job later; this request
    // enqueues nothing and therefore chooses no rail.
    willPublish: false,
    tx: fp.tx,
    plan: "PRO",
    premiumRail: true,
    // ⬅️ 2026-08-12 — the campaign gate. Threaded (not left to the DB
    // fallback: the fake Prisma has no `campaign` delegate) so this file
    // keeps testing the PLAN/rail-agreement claims it exists for.
    campaignBoosted: true,
    ...over,
  };
}

const balance = () => [...fp.accounts.values()][0]?.balanceCredits ?? PRO_CREDITS;

beforeEach(async () => {
  fp.reset();
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `test-${name}`);
  await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ a HELD post is not billed for a rail that has not been chosen yet", () => {
  it("creating a PENDING_APPROVAL premium post takes NO credits", async () => {
    await createScheduledPostRow(heldIntent(), async () => ({ id: "post_held" }));

    // The destination seam already refuses to route this row…
    expect(
      await resolvePublishDestination({
        userId: USER,
      campaignId: "camp-1",
        hasVideo: true,
        willPublish: false,
        premiumRail: true,
        plan: "PRO",
        campaignBoosted: true,
      }),
    ).toBe("PUBLISH_QUEUE");
    // …so the charge seam must refuse to bill it.
    expect(balance()).toBe(PRO_CREDITS);
  });

  it("⛳ THE MONEY: charged on PRO at creation, downgraded, then delivered on the FREE rail", async () => {
    // Day 0 — a PRO creator opts into the partner rail on a post the brand holds.
    await createScheduledPostRow(heldIntent(), async () => ({ id: "post_dg" }));

    // Day 3 — the subscription lapses. The brand approves; the approval path
    // reloads the plan and resolves the destination from what is true NOW.
    const deliveredTo = await resolvePublishDestination({
      origin: "BRAND_APPROVAL",
      userId: USER,
      campaignId: "camp-1",
      hasVideo: true,
      willPublish: true,
      premiumRail: true,
      plan: "LITE",
      campaignBoosted: true,
    });
    expect(deliveredTo).toBe("PUBLISH_QUEUE");

    // The invariant, stated as the money: nobody pays for the partner rail
    // unless the post is actually handed to the partner.
    const charged = PRO_CREDITS - balance();
    expect(
      charged,
      "the creator was debited for the PREMIUM rail and the post went out on the free API rail — no refund exists for this",
    ).toBe(0);
  });

  it("⛳ THE OTHER DIRECTION: not charged on LITE, upgraded, then delivered on the PARTNER rail", async () => {
    // A LITE opt-in is silently downgraded at creation, so nothing is charged…
    await createScheduledPostRow(
      heldIntent({ plan: "LITE" }),
      async () => ({ id: "post_up" }),
    );
    expect(balance()).toBe(PRO_CREDITS);

    // …and by approval time the creator is on PRO, so the SAME flag now routes
    // to the partner. Charging at the moment the rail is chosen is what keeps
    // this billed; charging at creation could not have.
    const deliveredTo = await resolvePublishDestination({
      origin: "BRAND_APPROVAL",
      userId: USER,
      campaignId: "camp-1",
      hasVideo: true,
      willPublish: true,
      premiumRail: true,
      plan: "PRO",
      campaignBoosted: true,
    });
    expect(deliveredTo).toBe("EXTERNAL_SHEET");

    await recordScheduledPostPublishable(
      {
        origin: "CREATOR_API",
        userId: USER,
      campaignId: "camp-1",
        hasVideo: true,
        hasTargets: true,
        willPublish: true,
        premiumRail: true,
        plan: "PRO",
        campaignBoosted: true,
        targetCount: 1,
      },
      "post_up",
      // ⛳ NOT a second derivation — the verdict `resolvePublishDestination`
      // just returned, threaded straight through. "Delivered to the partner"
      // and "billed for the partner" are now the same value.
      deliveredTo,
    );

    expect(
      PRO_CREDITS - balance(),
      "the post reached the partner's Sheet unbilled",
    ).toBe(PREMIUM);
  });
});

describe("the charge still lands for every post that IS being enqueued now", () => {
  it("an unheld premium post pays at creation, exactly as before", async () => {
    await createScheduledPostRow(
      heldIntent({ willPublish: true }),
      async () => ({ id: "post_live" }),
    );
    expect(PRO_CREDITS - balance()).toBe(PREMIUM);
  });

  it("releasing the hold charges ONCE, even though creation already ran the seam", async () => {
    // `scheduledPostChargeKey` is a function of the post id, so the promotion
    // charge on an already-paid post is a replay ack. This is what makes the
    // approval-time call safe to make unconditionally.
    await createScheduledPostRow(
      heldIntent({ willPublish: true }),
      async () => ({ id: "post_twice" }),
    );
    await recordScheduledPostPublishable(
      heldIntent({ willPublish: true, tx: undefined, targetCount: 1 }),
      "post_twice",
      "EXTERNAL_SHEET",
    );
    expect(PRO_CREDITS - balance()).toBe(PREMIUM);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ THE CAMPAIGN GATE, THE SAME AGREEMENT (owner, 2026-08-12)", () => {
  it("⛳ THE MONEY: charged while boosted, campaign un-boosted before approval, delivered FREE — no shortfall", async () => {
    // Day 0 — a PRO creator opts in on a post filed under a BOOSTED campaign;
    // the brand holds it.
    await createScheduledPostRow(
      heldIntent({ campaignBoosted: true }),
      async () => ({ id: "post_unboosted" }),
    );

    // Day 3 — the campaign is un-boosted (owner un-boosts it, or the sweep
    // suspends it). The brand approves; the approval path re-resolves the
    // destination from what is true NOW.
    const deliveredTo = await resolvePublishDestination({
      origin: "BRAND_APPROVAL",
      userId: USER,
      campaignId: "camp-1",
      hasVideo: true,
      willPublish: true,
      premiumRail: true,
      plan: "PRO",
      campaignBoosted: false,
    });
    expect(deliveredTo).toBe("PUBLISH_QUEUE");

    // The SAME invariant as the plan-downgrade case above: nobody pays for
    // the partner rail unless the post is actually handed to the partner.
    expect(
      PRO_CREDITS - balance(),
      "the creator was debited for the PREMIUM rail and the post went out on the free API rail — no refund exists for this",
    ).toBe(0);
  });

  it("not charged while un-boosted, campaign re-boosted, delivered on the PARTNER rail", async () => {
    await createScheduledPostRow(
      heldIntent({ campaignBoosted: false }),
      async () => ({ id: "post_reboosted" }),
    );
    expect(balance()).toBe(PRO_CREDITS);

    const deliveredTo = await resolvePublishDestination({
      origin: "BRAND_APPROVAL",
      userId: USER,
      campaignId: "camp-1",
      hasVideo: true,
      willPublish: true,
      premiumRail: true,
      plan: "PRO",
      campaignBoosted: true,
    });
    expect(deliveredTo).toBe("EXTERNAL_SHEET");

    await recordScheduledPostPublishable(
      {
        origin: "CREATOR_API",
        userId: USER,
      campaignId: "camp-1",
        hasVideo: true,
        hasTargets: true,
        willPublish: true,
        premiumRail: true,
        plan: "PRO",
        campaignBoosted: true,
        targetCount: 1,
      },
      "post_reboosted",
      deliveredTo,
    );

    expect(
      PRO_CREDITS - balance(),
      "the post reached the partner's Sheet unbilled",
    ).toBe(PREMIUM);
  });
});
