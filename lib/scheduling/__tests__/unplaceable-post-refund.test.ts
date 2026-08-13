/**
 * CHARGED BUT NEVER PLACED — the compensating refund in `enqueueScheduledPublish`.
 *
 * ═══ THE DEFECT THIS PINS ══════════════════════════════════════════════════
 * `recordScheduledPostPublishable` is called FIRST in `enqueueScheduledPublish`,
 * and that ordering is deliberate: it is the last moment a post is still
 * unpublishable, so a REFUSAL leaves the row untouched. That argument covers the
 * charge failing. It does not cover the charge SUCCEEDING and something after it
 * throwing.
 *
 * No `tx` is passed at this seam, so `debitCredits` opens and commits its own
 * transaction. From that instant the credit is spent. Then any of
 * `resolvePublishDestination`, the `publishJobId` update, `postQueue.add`, the
 * reminder, `afterEnqueue`, or the Sheet write can throw — and every caller
 * treats an enqueue failure as NON-FATAL, keeping the row and returning success
 * to the creator ("post was created — queue/warmup failures are non-fatal").
 *
 * ═══ WHY THE OVERDUE SWEEP IS NOT A DEFENCE ════════════════════════════════
 * On the PUBLISH_QUEUE rail it nearly is: `recoverOverdueScheduledPosts`
 * re-enqueues SCHEDULED rows that have a video and targets, so a dead
 * `postQueue.add` heals once the row goes overdue.
 *
 * But that sweep filters on `NOT_HANDED_OFF_WHERE`, and `handOffToExternalSheet`
 * marks the row SHEET_PENDING BEFORE writing the Sheet (deliberately — the
 * reverse order risks a post that a human AND the worker both publish). So a
 * failed Sheet write leaves a row that is marked (invisible to every sweep) and
 * absent from the Sheet (invisible to staff).
 *
 * That rail is the PRO/MAX rail. PRO/MAX are exactly the credit-metered plans.
 * The hardest-to-recover path is the only one anybody is billed on — which is
 * why the Sheet case is the first test below.
 *
 * ═══ THIS HEADER USED TO END "Permanently stranded." — IT NO LONGER DOES ════
 * That sentence was true when this file was written, and it was describing a
 * DEFECT (D1) as though it were the design. `recoverPendingSheetHandoffs`
 * (lib/sheets/handoff-recovery.ts) now owns the SHEET_PENDING set: it re-appends
 * to the Sheet idempotently — identity-checking (post id, scheduled-for) against
 * the sheet first, so a lost response cannot become a duplicate row a human
 * posts twice — and alerts on whatever it still cannot place, which is the
 * internal-alerting half of the trade spec Q10 made.
 *
 * The REFUND assertions below are unchanged and still load-bearing: recovery is
 * best-effort and asynchronous, so the creator must not be billed at the moment
 * the post reaches neither rail. What changed is that not being billed is no
 * longer the ONLY remedy the creator gets.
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
import { enqueueScheduledPublish } from "../enqueue";
import { SHEET_HANDOFF_CLAIM_DATA } from "../destination";
import { SCHEDULED_POST_REF_TYPE } from "../hooks";
import type { ScheduleIntent } from "../types";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

const PRO_CREDITS = MONTHLY_CREDIT_ALLOTMENT.PRO;
const PREMIUM = priceCredits("PREMIUM_POST");

const USER = "u_creator";
const POST = "post_1";
const AT = new Date("2026-08-01T14:00:00.000Z");

/**
 * ⬅️ 2026-08-08: OPTED IN TO THE PREMIUM RAIL. The API rail is not
 * credit-metered on any plan, so a default-shaped intent is never charged and
 * there would be nothing for this whole file to refund. The `premiumRail: false`
 * case has its own test at the bottom, because "we never refund what we never
 * charged" is exactly the property a compensating refund must have.
 */
function intent(over: Partial<ScheduleIntent> = {}): ScheduleIntent {
  return {
    origin: "CREATOR_API",
    userId: USER,
    campaignId: null,
    hasVideo: true,
    hasTargets: true,
    willPublish: true,
    plan: "PRO",
    premiumRail: true,
    // ⬅️ 2026-08-12 — the campaign gate. Threaded (not left to the DB
    // fallback: the fake Prisma above has no `campaign` delegate) so this
    // file keeps testing the refund claims it exists for, not a vacuous
    // "never charged in the first place". The negative case is its own test.
    campaignBoosted: true,
    // ⬅️ 2026-08-12 — the per-platform count, EXPLICIT. `premiumPostUnitCount`
    // no longer falls back to an unfenced read (a concurrent retarget could
    // move it between pricing and delivery), so a premium intent must carry
    // its own validated count or a transaction to read one in.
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

const entriesOfType = (type: string) =>
  [...fp.ledgerEntries.values()].filter((e) => e.type === type);

const BOOM = new Error("rail unavailable");

beforeEach(() => {
  fp.reset();
  vi.clearAllMocks();
  // The charge only happens on a DELIVERABLE premium rail — see
  // `isPremiumRailIntent` in ../hooks.ts. Without the Sheet configured nothing
  // is debited and every refund assertion here would pass vacuously.
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `test-${name}`);
  dest.resolve.mockReturnValue("PUBLISH_QUEUE");
  sheet.write.mockImplementation(async () => ({ ok: true, updatedRange: "A1" }));
  scheduledPost.update.mockImplementation(async () => ({}));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("a post that reaches NEITHER rail is not billed", () => {
  it("SHEET RAIL: a failed Sheet write gives the credit back", async () => {
    // ⚠️ THE MUTATION SENTINEL. Delete the try/catch around the rails in
    // enqueue.ts and this is short by one PREMIUM_POST — the PRO creator paid
    // for a partner post that reached neither rail.
    //
    // ═══ THE SECOND HALF OF THIS COMMENT WAS WRONG, AND HAS BEEN INVERTED ═══
    // It used to justify itself with "…marked SHEET_PENDING (so no sweep will
    // touch it) and never reached the Sheet (so no human will either)", and the
    // file header above says the same at length: "Permanently stranded."
    //
    // That was an accurate description of a DEFECT (D1), quietly written down
    // as if it were the design. Refunding the credit was necessary and is
    // unchanged — but it never made the post whole, and a creator who is not
    // billed for a post that silently never publishes has still lost the post.
    //
    // `recoverPendingSheetHandoffs` (lib/sheets/handoff-recovery.ts) now owns
    // the SHEET_PENDING set: it re-appends idempotently (identity-checked
    // against the sheet, so a lost response cannot become a duplicate a human
    // posts twice) and alerts on whatever it cannot place. So this test still
    // pins the refund, and the stranding it used to assert as permanent is
    // pinned as RECOVERABLE next door.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    sheet.write.mockRejectedValue(BOOM);

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() }),
    ).rejects.toThrow(BOOM);

    expect(await balance()).toBe(PRO_CREDITS);
  });

  it("SHEET RAIL: the refund leaves the row IN the recovery sweep's selection set", async () => {
    // The inversion, asserted rather than merely described. The refund must not
    // "tidy up" by clearing the marker: `publishHandoff = SHEET_PENDING` is the
    // ENTIRE selection predicate of the handoff recovery sweep, so clearing it
    // would take the post out of the one queue that can still save it AND hand
    // it back to the auto-publisher, which spec Q4 forbids.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    sheet.write.mockRejectedValue(BOOM);

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() }),
    ).rejects.toThrow(BOOM);

    const markerCall = scheduledPost.update.mock.calls.at(-1) as
      | [{ data: Record<string, unknown> }]
      | undefined;
    expect(markerCall?.[0].data).toEqual({ ...SHEET_HANDOFF_CLAIM_DATA });
    // ...and nothing wrote a second time to undo it.
    expect(scheduledPost.update).toHaveBeenCalledTimes(1);
  });

  // ⛔ REWRITTEN 2026-08-12. This used to read "QUEUE RAIL: a dead
  // postQueue.add gives the credit back too", and it passed for the WRONG
  // reason: the charge re-derived premium-ness for itself, so a post the
  // destination resolver sent to the FREE queue rail was billed anyway and then
  // refunded. Charged-then-refunded on a free rail is not a feature, it is the
  // routing/charging split this seam now makes unrepresentable. The honest
  // statement of the same line of code is below.
  it("QUEUE RAIL: nothing was charged, so a dead postQueue.add gives nothing back", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    queue.add.mockRejectedValue(BOOM);

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() }),
    ).rejects.toThrow(BOOM);

    expect(await balance()).toBe(PRO_CREDITS);
    // The point: not merely "the balance is whole", but that the API rail never
    // touched the ledger at all. A DEBIT here would mean a creator paying for
    // Post-for-Me, which no plan is metered for.
    expect(entriesOfType("DEBIT")).toEqual([]);
    expect(entriesOfType("REFUND")).toEqual([]);
  });

  it("a failure in afterEnqueue refunds as well", async () => {
    // afterEnqueue carries the VA warm-up tail. It runs after the job is on the
    // queue, so this one IS sweep-recoverable — but the refund is keyed on the
    // post id, so a later re-enqueue re-charges and the creator still pays
    // exactly once for a post that publishes.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    // On the PREMIUM rail, so there is a charge for the failure to give back.
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");

    await expect(
      enqueueScheduledPublish({
        postId: POST,
        scheduledAt: AT,
        intent: intent(),
        afterEnqueue: async () => {
          throw BOOM;
        },
      }),
    ).rejects.toThrow(BOOM);

    expect(await balance()).toBe(PRO_CREDITS);
    expect(entriesOfType("REFUND").length).toBe(1);
  });

  it("the ORIGINAL error propagates unchanged — the refund never masks it", async () => {
    // Every caller's catch logs this error. Replacing it with a refund failure
    // would erase the root cause a human needs.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    dest.resolve.mockImplementation(() => {
      throw BOOM;
    });

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() }),
    ).rejects.toBe(BOOM);
  });

  it("the give-back is posted as a REFUND against the post, not a fresh grant", async () => {
    // Bounded by refType+refId so Σ REFUND can never exceed Σ DEBIT for this
    // post. A grant would have no such bound.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    // The SHEET rail — the only rail anyone is charged for, and therefore the
    // only rail there is anything to give back on.
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    sheet.write.mockRejectedValue(BOOM);

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() }),
    ).rejects.toThrow(BOOM);

    const refunds = entriesOfType("REFUND");
    expect(refunds.length).toBe(1);
    expect(refunds[0].refType).toBe(SCHEDULED_POST_REF_TYPE);
    expect(refunds[0].refId).toBe(POST);
    expect(refunds[0].amountCredits).toBe(PREMIUM);
  });
});

describe("the refund cannot mint credits", () => {
  it("a NON-metered plan was never charged, so nothing is given back", async () => {
    // LITE/FREE/ADMIN are outside the credit system (spec Q8). Refunding here
    // would create credits against a debit that never happened.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    queue.add.mockRejectedValue(BOOM);

    await expect(
      enqueueScheduledPublish({
        postId: POST,
        scheduledAt: AT,
        intent: intent({ plan: "LITE" }),
      }),
    ).rejects.toThrow(BOOM);

    expect(await balance()).toBe(PRO_CREDITS);
    expect(entriesOfType("REFUND").length).toBe(0);
  });

  it("a videoless row was free, so nothing is given back", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    queue.add.mockRejectedValue(BOOM);

    await expect(
      enqueueScheduledPublish({
        postId: POST,
        scheduledAt: AT,
        intent: intent({ hasVideo: false }),
      }),
    ).rejects.toThrow(BOOM);

    expect(await balance()).toBe(PRO_CREDITS);
    expect(entriesOfType("REFUND").length).toBe(0);
  });

  it("retrying a failing enqueue never refunds more than was taken", async () => {
    // Charge -> fail -> refund, five times over. The per-reference bound is what
    // holds this at parity; without it a flapping queue would pay the creator.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    sheet.write.mockRejectedValue(BOOM);

    for (let i = 0; i < 5; i += 1) {
      await expect(
        enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() }),
      ).rejects.toThrow(BOOM);
    }

    expect(await balance()).toBe(PRO_CREDITS);
    const refunded = entriesOfType("REFUND").reduce((n, e) => n + e.amountCredits, 0);
    const debited = -entriesOfType("DEBIT").reduce((n, e) => n + e.amountCredits, 0);
    expect(refunded).toBe(debited);
  });
});

describe("⛳ a post whose campaign is NOT boosted was never charged either (owner, 2026-08-12)", () => {
  it("no debit and no refund when the campaign is not boosted", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    queue.add.mockRejectedValue(BOOM);

    await expect(
      enqueueScheduledPublish({
        postId: POST,
        scheduledAt: AT,
        intent: intent({ campaignBoosted: false }),
      }),
    ).rejects.toThrow(BOOM);

    expect(await balance()).toBe(PRO_CREDITS);
    expect(entriesOfType("DEBIT").length).toBe(0);
    expect(entriesOfType("REFUND").length).toBe(0);
  });
});

describe("⛳ an API-RAIL post was never charged, so there is nothing to give back", () => {
  it("no debit and no refund when the post did not opt in to the partner rail", async () => {
    // ⬅️ ADDED 2026-08-08. This is the shape of EVERY post in the product today
    // (nothing sets `premiumRail`), so it is the case the compensating refund
    // must handle most often — and the one where minting credits from nothing
    // would be easiest. `refundUnplaceableScheduledPost` mirrors the charge's
    // rail gate exactly for that reason.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    queue.add.mockRejectedValue(BOOM);

    await expect(
      enqueueScheduledPublish({
        postId: POST,
        scheduledAt: AT,
        intent: intent({ premiumRail: false }),
      }),
    ).rejects.toThrow(BOOM);

    expect(await balance()).toBe(PRO_CREDITS);
    expect(entriesOfType("DEBIT").length).toBe(0);
    expect(entriesOfType("REFUND").length).toBe(0);
  });
});
