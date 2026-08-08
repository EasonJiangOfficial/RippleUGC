/**
 * THE PROMOTION CHARGE — `recordScheduledPostPublishable`, and
 * `enqueueScheduledPublish` wired to it.
 *
 * ═══ THE HOLE THIS CLOSES ═════════════════════════════════════════════════
 * The create-time charge (extension point 2) can only see row CREATION. A
 * videoless `CREATOR_DRAFT` shell is free there — correctly, it can never
 * publish — and becomes a real, publishable post through an UPDATE, which
 * reaches no creation hook. `EDIT_REQUEST_DELIVERY` rows are the same shape:
 * they land WITH a video and no targets, and lib/scheduling/types.ts:64-75 says
 * the 1 POST credit falls due when the creator later schedules them.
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
const scheduledPost = { update: vi.fn(async () => ({})) };
holder.current = new Proxy(
  {},
  {
    get: (_t, prop) =>
      prop === "scheduledPost"
        ? scheduledPost
        : (fp.client as unknown as Record<string, unknown>)[prop as string],
  },
);

import { grantCycleCredits } from "@/lib/credits/cycle";
import { debitCredits } from "@/lib/credits/debit";
import { createScheduledPostRow } from "../create";
import { enqueueScheduledPublish } from "../enqueue";
import {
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
    campaignId: null,
    hasVideo: true,
    hasTargets: true,
    willPublish: true,
    plan: "PRO",
    ...over,
  };
}

const balance = async () =>
  (await fp.client.creditAccount.findUnique({ where: { userId: USER } }))?.balanceCredits ?? null;

const debitEntries = () => [...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT");

beforeEach(() => {
  fp.reset();
  vi.clearAllMocks();
  dest.resolve.mockReturnValue("PUBLISH_QUEUE");
  sheet.write.mockImplementation(async () => ({ ok: true, updatedRange: "A1" }));
  scheduledPost.update.mockImplementation(async () => ({}));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("NO DOUBLE CHARGE — create then enqueue costs exactly ONE credit", () => {
  it("a CREATOR_API post charged at creation is NOT charged again at enqueue", async () => {
    // ⚠️ THE MUTATION SENTINEL FOR THE DOUBLE-CHARGE GUARD. Give the publish
    // seam its own idempotency key (say `publish:${postId}`) instead of
    // `scheduledPostChargeKey`, and this drops to 98 — every ordinary creator
    // post silently costs two credits.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    await createScheduledPostRow(intent({ tx: fp.tx }), async () => ({ id: POST }));
    expect(await balance()).toBe(99);

    await enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() });

    expect(await balance()).toBe(99);
    // ONE debit entry, not two — the ledger is the authority, not the balance.
    expect(debitEntries().length).toBe(1);
  });

  it("both seams use the SAME key, derived from the post id alone", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    await createScheduledPostRow(intent({ tx: fp.tx }), async () => ({ id: POST }));
    await enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() });

    const entry = debitEntries()[0];
    expect(entry.idempotencyKey).toBe(scheduledPostChargeKey(POST));
    // The refType/refId pair the worker's permanent-failure REFUND is bounded
    // over. A publish-seam charge keyed on anything else would be unrefundable.
    expect(entry.refType).toBe(SCHEDULED_POST_REF_TYPE);
    expect(entry.refId).toBe(POST);
  });

  it("re-enqueueing the same post any number of times stays at one credit", async () => {
    // Rescheduling mints a fresh publishJobId and re-enters this seam. A
    // creator must not pay again for moving a post an hour later.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    await createScheduledPostRow(intent({ tx: fp.tx }), async () => ({ id: POST }));

    for (let i = 0; i < 5; i += 1) {
      await enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() });
    }

    expect(await balance()).toBe(99);
    expect(debitEntries().length).toBe(1);
  });

  it("AN ALREADY-PAID POST STILL PUBLISHES ON A ZERO BALANCE", async () => {
    // The replay ack is checked BEFORE the balance gate (lib/credits/debit.ts:135-143).
    // Without that ordering, a creator who spent their last credit on this very
    // post would be blocked from publishing the post they just paid for.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01", credits: 1 });
    await createScheduledPostRow(intent({ tx: fp.tx }), async () => ({ id: POST }));
    expect(await balance()).toBe(0);

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() }),
    ).resolves.toMatchObject({ postId: POST, destination: "PUBLISH_QUEUE" });
    expect(queue.add).toHaveBeenCalledTimes(1);
  });
});

describe("PROMOTION — a row that was FREE at creation pays when it becomes a post", () => {
  it("a CREATOR_DRAFT shell is free at creation and CHARGED at the publish seam", async () => {
    // The whole gap, end to end.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    await createScheduledPostRow(
      intent({ origin: "CREATOR_DRAFT", hasVideo: false, hasTargets: false, willPublish: false, tx: fp.tx }),
      async () => ({ id: POST }),
    );
    expect(await balance()).toBe(100); // free — nothing to publish yet

    await recordScheduledPostPublishable(intent({ origin: "CREATOR_DRAFT" }), POST);

    expect(await balance()).toBe(99);
  });

  it("an EDIT_REQUEST_DELIVERY row is free at creation and CHARGED when scheduled", async () => {
    // types.ts:64-75 — the 4 EDIT credits were taken at request submission, so
    // charging at creation would bill 5 for one edit. The 1 POST credit is owed
    // at this later moment, and before this seam existed it was never taken.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    await createScheduledPostRow(
      intent({ origin: "EDIT_REQUEST_DELIVERY", hasTargets: false, willPublish: false, tx: fp.tx }),
      async () => ({ id: POST }),
    );
    expect(await balance()).toBe(100);

    await recordScheduledPostPublishable(intent({ origin: "EDIT_REQUEST_DELIVERY" }), POST);

    expect(await balance()).toBe(99);
    expect(debitEntries().length).toBe(1);
  });

  it("ORIGIN IS NOT CONSULTED HERE — every origin's row pays once it can publish", async () => {
    // The deliberate difference from the create seam. `CHARGEABLE_SCHEDULE_ORIGINS`
    // answers "was CREATING this a deliberate act"; by publish time that is the
    // wrong question, and honouring it would leave three free posting rails.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    const freeAtCreate = ["CREATOR_DRAFT", "PLANNER_DAILY_ROWS", "EDIT_REQUEST_DELIVERY"] as const;
    for (const [i, origin] of freeAtCreate.entries()) {
      await recordScheduledPostPublishable(intent({ origin }), `p_${i}`);
    }

    expect(await balance()).toBe(97);
  });

  it("a videoless row is still free — there is nothing to publish", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    await recordScheduledPostPublishable(intent({ hasVideo: false }), POST);
    expect(await balance()).toBe(100);
    expect(fp.ledgerEntries.size).toBe(1); // the GRANT only
  });
});

describe("REFUSAL — nothing is minted, queued or handed off", () => {
  it("throws BEFORE the publishJobId write and BEFORE postQueue.add", async () => {
    // The ordering IS the safety argument: the charge runs first, so a refused
    // post is left exactly as unpublishable as it already was. Move the call
    // below either write and a refused post is already on a rail.
    fp.seedUser({ id: USER, plan: "PRO" });

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent({ plan: null }) }),
    ).rejects.toBeInstanceOf(ScheduleCreditsRefusedError);

    expect(scheduledPost.update).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(queue.enqueuePostReminder).not.toHaveBeenCalled();
  });

  it("carries the numbers the buy-top-ups upsell needs (spec Q6)", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01", credits: 1 });
    await debitCredits({
      userId: USER,
      plan: "PRO",
      action: "POST",
      refType: "SCHEDULED_POST",
      refId: "other",
      idempotencyKey: "other",
    });

    const err = await enqueueScheduledPublish({
      postId: POST,
      scheduledAt: AT,
      intent: intent(),
    }).catch((e) => e);

    expect(err).toBeInstanceOf(ScheduleCreditsRefusedError);
    expect(err.reason).toBe("INSUFFICIENT_CREDITS");
    expect(err.requiredCredits).toBe(1);
    expect(err.balanceCredits).toBe(0);
    expect(err.shortfallCredits).toBe(1);
  });

  it("refuses the SHEET rail too — and writes no Sheet row and no handoff marker", async () => {
    // ⚠️ EXTERNAL_SHEET is the PRO/MAX rail (spec Q4) and PRO/MAX are exactly
    // the credit-metered plans. A charge placed after the destination split
    // would make the metered tiers the free ones — the worst possible place to
    // leak. This is why the seam sits ABOVE `resolvePublishDestination`.
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    fp.seedUser({ id: USER, plan: "PRO" });

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent({ plan: null }) }),
    ).rejects.toBeInstanceOf(ScheduleCreditsRefusedError);

    expect(sheet.write).not.toHaveBeenCalled();
    expect(scheduledPost.update).not.toHaveBeenCalled();
  });

  it("charges the SHEET rail on success, exactly once", async () => {
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    const job = await enqueueScheduledPublish({
      postId: POST,
      scheduledAt: AT,
      intent: intent(),
    });

    expect(job.destination).toBe("EXTERNAL_SHEET");
    expect(job.jobId).toBe(null);
    expect(await balance()).toBe(99);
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

  it("resolves the plan from the database when the intent omits it", async () => {
    // The worker's Drive dispatch has no session and passes no plan; a seam
    // that treated "no plan supplied" as "not metered" would hand out free
    // posts on exactly that path.
    fp.seedUser({ id: USER, plan: "PRO" });
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    await enqueueScheduledPublish({
      postId: POST,
      scheduledAt: AT,
      intent: intent({ plan: null }),
    });

    expect(await balance()).toBe(99);
  });
});
