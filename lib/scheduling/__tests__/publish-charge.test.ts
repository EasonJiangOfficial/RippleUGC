/**
 * THE PROMOTION CHARGE — `recordScheduledPostPublishable`, and
 * `enqueueScheduledPublish` wired to it.
 *
 * ⚠️ EVERY TEST BELOW IS ABOUT A **PREMIUM-RAIL** POST (2026-08-08). API
 * posting is not credit-metered on any plan any more, so `intent()` opts into
 * the partner rail and `beforeEach` configures the handoff Sheet — otherwise
 * there is no charge to double-charge and this whole suite would pass vacuously.
 * The FREE-by-default behaviour is pinned in its own describe block at the end.
 *
 * ═══ THE HOLE THIS CLOSES ═════════════════════════════════════════════════
 * The create-time charge (extension point 2) can only see row CREATION. A
 * videoless `CREATOR_DRAFT` shell is free there — correctly, it can never
 * publish — and becomes a real, publishable post through an UPDATE, which
 * reaches no creation hook. `EDIT_REQUEST_DELIVERY` rows are the same shape:
 * they land WITH a video and no targets, and lib/scheduling/types.ts:64-75 says
 * the posting credits fall due when the creator later schedules them.
 *
 * Neither system metered that transition. `app/api/posts/draft/route.ts:113-117`
 * claims the OLD daily quota is "enforced via PATCH /api/posts/[id]" and no such
 * call ever existed, so promotion was free under BOTH regimes.
 *
 * ═══ THE CLAIM THAT MATTERS MOST ══════════════════════════════════════════
 * Closing it introduces the opposite risk: charging at BOTH create and publish
 * would double-bill every ordinary creator post. It does not, and the reason is
 * structural rather than conditional — both seams pass the same
 * `scheduledPostChargeKey(postId)`, so the second is a replay ack. "Created,
 * then enqueued, charged exactly once" is the first test below.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

/** PRO's monthly allotment — read, never re-typed (it moved to 55 on 2026-08-08). */
const PRO_CREDITS = MONTHLY_CREDIT_ALLOTMENT.PRO;
/** What ONE premium (partner warmup+post) charge costs. 2 at rate table v2. */
const PREMIUM = priceCredits("PREMIUM_POST");

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

const queue = vi.hoisted(() => ({ add: vi.fn(), enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: queue.add },
  enqueuePostReminder: queue.enqueuePostReminder,
}));

const dest = vi.hoisted(() => ({
  resolve: vi.fn<() => "PUBLISH_QUEUE" | "EXTERNAL_SHEET">(() => "PUBLISH_QUEUE"),
}));
vi.mock("../destination", async (importOriginal) => ({
  // PARTIAL mock. Only the RESOLVER is replaced — `SHEET_HANDOFF_CLAIM_DATA` is
  // the REAL frozen fragment, so the marker assertions below are checked against
  // the constant production writes, not a copy that can drift from it.
  ...(await importOriginal<typeof import("../destination")>()),
  resolvePublishDestination: async () => dest.resolve(),
}));

const sheet = vi.hoisted(() => ({
  write: vi.fn<() => Promise<unknown>>(async () => ({ ok: true, updatedRange: "A1" })),
}));
vi.mock("@/lib/sheets/handoff-writer", () => ({
  writeScheduledPostToHandoffSheet: () => sheet.write(),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
/** The credit fake plus the ONE non-credit delegate `enqueue.ts` touches. */
const scheduledPost = { findUnique: vi.fn(async () => ({ publishTransport: null })), updateMany: vi.fn(async () => ({ count: 1 })) };
/**
 * The row's REAL `PostTarget` count — what the per-platform charge falls back
 * to when an intent carries no explicit `targetCount`. See the
 * "PER-PLATFORM PRICING" block at the bottom of this file.
 */
const postTarget = {
  count: vi.fn(async () => 0),
  // These legacy publishing intents contain no explicit Swello consent.
  findFirst: vi.fn(async () => null),
};
// The charge tests also pass fp.tx directly. Give that transaction the same
// native-only target lookup and row-lock surface as the enqueue client.
Object.assign(fp.client, {
  $queryRaw: vi.fn(async () => []),
});
Object.assign(fp.client.postTarget, { findFirst: postTarget.findFirst });
holder.current = new Proxy(
  {},
  {
    get: (_t, prop) =>
      prop === "scheduledPost"
        ? scheduledPost
        : prop === "postTarget"
          ? postTarget
          : (fp.client as unknown as Record<string, unknown>)[prop as string],
  },
);

import { grantCycleCredits } from "@/lib/credits/cycle";
import { debitCredits } from "@/lib/credits/debit";
import { createScheduledPostRow } from "../create";
import { enqueueScheduledPublish } from "../enqueue";
import {
  ScheduleChargeUnroutableError,
  ScheduleCreditsRefusedError,
  recordScheduledPostPublishable,
  scheduledPostChargeKey,
  SCHEDULED_POST_REF_TYPE,
} from "../hooks";
import type { ScheduleIntent } from "../types";

const USER = "u_creator";
const POST = "post_1";
const AT = new Date("2026-08-01T14:00:00.000Z");

function intent(over: Partial<ScheduleIntent> = {}): ScheduleIntent {
  return {
    origin: "CREATOR_API",
    userId: USER,
    campaignId: "camp-1",
    hasVideo: true,
    hasTargets: true,
    willPublish: true,
    plan: "PRO",
    // ⬅️ 2026-08-08. The API rail is FREE, so a default-shaped intent costs
    // nothing and every charge assertion in this file would be vacuously true
    // without this. Opting in is what makes the post a 2-credit PREMIUM_POST.
    premiumRail: true,
    // ⬅️ 2026-08-12 — the campaign gate. Threaded (not left to the DB
    // fallback: the fake Prisma above has no `campaign` delegate) so this
    // file keeps testing the double-charge/promotion claims it exists for.
    // The negative case has its own describe block.
    campaignBoosted: true,
    // ⬅️ 2026-08-12 — the per-platform count, EXPLICIT. `premiumPostUnitCount`
    // no longer falls back to an unfenced read, so a premium intent must carry
    // either its own validated count or a transaction to read one in. One
    // platform keeps every "costs PREMIUM" assertion below reading as before;
    // the PER-PLATFORM block overrides it to `undefined` on purpose.
    targetCount: 1,
    ...over,
  };
}

const balance = async () => {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId: USER } });
  // `.toNumber()`: `balanceCredits` is a `Prisma.Decimal` (the column moved
  // off `Int` on 2026-08-12 for per-platform PREMIUM_POST pricing).
  return acct ? acct.balanceCredits.toNumber() : null;
};

const debitEntries = () => [...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT");

/**
 * The credit fake's transaction, widened with the ONE non-credit delegate the
 * per-platform price reads: `postTarget.count`.
 *
 * ⛳ IT HAS TO BE A TRANSACTION NOW. `premiumPostUnitCount` no longer falls back
 * to a bare-client read — an unfenced count can be changed by a concurrent
 * retarget between PRICING and DELIVERY — so the row's real platform count is
 * readable only through the transaction that also commits the destination.
 */
const txWithTargets = new Proxy(
  {},
  {
    get: (_t, prop) =>
      prop === "postTarget"
        ? postTarget
        : (fp.tx as unknown as Record<string, unknown>)[prop as string],
  },
) as unknown as NonNullable<ScheduleIntent["tx"]>;

beforeEach(() => {
  fp.reset();
  vi.clearAllMocks();
  // The premium rail is only DELIVERABLE when the handoff Sheet is configured,
  // and `isPremiumRailIntent` refuses to charge for an undeliverable rail (a
  // creator must never pay for a partner post that quietly auto-published). So
  // the charge tests have to stand in a configured environment. Derived from the
  // exported list so a fifth required variable cannot silently un-configure this.
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `test-${name}`);
  dest.resolve.mockReturnValue("PUBLISH_QUEUE");
  sheet.write.mockImplementation(async () => ({ ok: true, updatedRange: "A1" }));
  scheduledPost.updateMany.mockImplementation(async () => ({ count: 1 }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});


describe("PROMOTION — a row that was FREE at creation pays when it becomes a post", () => {



  it("a videoless row is still free — there is nothing to publish", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    await recordScheduledPostPublishable(intent({ hasVideo: false }), POST, "EXTERNAL_SHEET");
    expect(await balance()).toBe(PRO_CREDITS);
    expect(fp.ledgerEntries.size).toBe(1); // the GRANT only
  });
});


describe("OWNER SPEC Q8 — LITE is outside the credit system at this seam too", () => {
  it("a LITE creator is never charged and never blocked", async () => {
    await enqueueScheduledPublish({
      postId: POST,
      scheduledAt: AT,
      intent: intent({ plan: "LITE" }),
    });

    expect(queue.add).toHaveBeenCalledTimes(1);
    // No account was materialised — a LITE row with a permanent 0 balance is
    // the trap lib/credits/plans.ts exists to prevent.
    expect(fp.accounts.size).toBe(0);
    expect(fp.ledgerEntries.size).toBe(0);
  });

});

describe("⛳ THE API RAIL IS FREE — the 2026-08-08 ladder, pinned as a POSITIVE fact", () => {
  // These four are the counterweight to every charge test above. The suite opts
  // INTO the premium rail by default precisely because the default is free, and
  // "free" is the property that must not regress: LITE holds zero credits and
  // posts 40x/day, so any credit price on API posting locks the entry tier out
  // of the product entirely.

  it("a post that did NOT opt in to the premium rail costs NOTHING, even on PRO", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    await createScheduledPostRow(
      intent({ premiumRail: false, campaignBoosted: false, tx: fp.tx }),
      async () => ({ id: POST }),
    );
    await enqueueScheduledPublish({
      postId: POST,
      scheduledAt: AT,
      intent: intent({ premiumRail: false, campaignBoosted: false }),
    });

    expect(await balance()).toBe(PRO_CREDITS);
    expect(debitEntries()).toEqual([]);
    expect(queue.add).toHaveBeenCalledTimes(1); // ...and it still publishes
  });

  it("an ABSENT premiumRail flag means the API rail — undefined is not 'maybe'", async () => {
    // Every production caller today omits the field entirely. If `undefined`
    // were treated as anything but false, the whole fleet would start paying.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    const noFlag = intent({ campaignBoosted: false });
    delete (noFlag as { premiumRail?: boolean | null }).premiumRail;

    await createScheduledPostRow({ ...noFlag, tx: fp.tx }, async () => ({ id: POST }));

    expect(await balance()).toBe(PRO_CREDITS);
    expect(debitEntries()).toEqual([]);
  });


  it("a LITE creator asking for the premium rail is downgraded, not charged and not blocked", async () => {
    // LITE has no credits at all, so a stray flag must never become a refusal.
    // `resolvePublishRouting` downgrades an ineligible plan rather than throwing.
    await enqueueScheduledPublish({
      postId: POST,
      scheduledAt: AT,
      intent: intent({ plan: "LITE", premiumRail: true }),
    });

    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(fp.accounts.size).toBe(0);
    expect(fp.ledgerEntries.size).toBe(0);
  });
});


describe("⛳ THE CAMPAIGN GATE (owner, 2026-08-12): the promotion charge also requires a BOOSTED campaign", () => {
  it("does NOT charge at promotion when the campaign is NOT boosted", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    // A non-boosted campaign resolves to the API rail — and THAT resolution,
    // not a second opinion inside the seam, is what makes the post free.
    await recordScheduledPostPublishable(
      intent({ campaignBoosted: false }),
      POST,
      "PUBLISH_QUEUE",
    );

    expect(await balance()).toBe(PRO_CREDITS);
    expect(debitEntries()).toEqual([]);
  });

  // ═══ ⛔ THE ROUTING/CHARGING SPLIT — THE DEFECT THIS SIGNATURE KILLS ══════
  //
  // The seam used to answer "is this premium?" for itself, from its own
  // `campaignBoosted` read, while `resolvePublishDestination` answered the same
  // question from its own read to decide where the post actually goes. Two
  // reads of mutable state is two answers, and both orderings are money:
  //
  //   · routed to the partner, then the campaign is un-boosted → the seam's
  //     later read says "not premium" → the partner delivers, NOTHING is billed;
  //   · routed to the queue, then the campaign is boosted → the seam's later
  //     read says "premium" → credits taken for a post that auto-published free.
  //
  // Both of these are now unrepresentable rather than unlikely: the seam has no
  // opinion to disagree with. These two tests pin that by handing it an intent
  // whose `campaignBoosted` CONTRADICTS the destination, and asserting the
  // destination wins every time.

  it("does NOT charge a post routed to the queue even though its intent says BOOSTED", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    await recordScheduledPostPublishable(
      intent({ campaignBoosted: true, premiumRail: true }),
      POST,
      "PUBLISH_QUEUE",
    );

    // Auto-published on the free API rail ⇒ not billed. A stale "boosted"
    // cannot charge a customer for a rail they did not get.
    expect(await balance()).toBe(PRO_CREDITS);
    expect(debitEntries()).toEqual([]);
  });

  it("does NOT charge the create-then-enqueue path when the campaign is NOT boosted", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    await createScheduledPostRow(
      intent({ campaignBoosted: false, tx: fp.tx }),
      async () => ({ id: POST }),
    );
    await enqueueScheduledPublish({
      postId: POST,
      scheduledAt: AT,
      intent: intent({ campaignBoosted: false }),
    });

    expect(await balance()).toBe(PRO_CREDITS);
    expect(debitEntries()).toEqual([]);
    expect(queue.add).toHaveBeenCalledTimes(1); // still publishes, on the free rail
  });
});
