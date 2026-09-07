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
 * ═══ WHICH FAILURES COUNT — REWRITTEN 2026-08-13 ═══════════════════════════
 * This file used to assert that a failed Sheet WRITE refunds, and the reasoning
 * was: `handOffToExternalSheet` marks the row SHEET_PENDING before writing, that
 * marker hides the row from `recoverOverdueScheduledPosts`, so the post is
 * stranded and the creator must not pay for it. "Permanently stranded" is how
 * this header ended.
 *
 * That stopped being true when `recoverPendingSheetHandoffs`
 * (lib/sheets/handoff-recovery.ts) took ownership of the SHEET_PENDING set — and
 * the refund was never updated to match. The sweep re-appends idempotently and
 * the partner delivers the post; the refund had already handed the credits back;
 * and nothing re-charges, because `scheduledPostChargeKey(postId)` is claimed by
 * the refunded debit, so every re-entry replay-acks. A premium post, delivered,
 * free, at ~$0.20/platform to the owner.
 *
 * So the line the tests below draw is the one this seam always claimed: the
 * refund compensates a post that reached NO RAIL, and nothing else. The
 * discriminator is the ROW (`publishHandoff`), not the error — a marker write
 * that never landed and an append that failed after it throw indistinguishably.
 *
 * BOTH DIRECTIONS ARE PINNED HERE, deliberately, because each is a way to break
 * the other: "reached the rail ⇒ never refund" (the new describe block) and
 * "reached nothing ⇒ always refund" (the first tests below).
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
  /** The recovery sweep's re-append. Only reached by the end-to-end test. */
  append: vi.fn<() => Promise<unknown>>(async () => ({ ok: true, updatedRange: "A2" })),
}));
/**
 * PARTIAL mock — `handoffSheetRowKey` stays REAL so the sweep's identity check
 * is the production one. Only the four functions that would talk to Google (or,
 * for `confirmHandoffSheetRow`, write through a Prisma delegate this file does
 * not model) are replaced.
 */
vi.mock("@/lib/sheets/handoff-writer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sheets/handoff-writer")>()),
  writeScheduledPostToHandoffSheet: () => sheet.write(),
  appendScheduledPostRow: () => sheet.append(),
  fetchHandoffSheetRowKeys: async () => ({ ok: true, value: new Set<string>() }),
  confirmHandoffSheetRow: async () => 0,
}));
vi.mock("@/lib/sheets/client", () => ({
  getHandoffAccessToken: async () => ({ ok: true, value: "ya29.test" }),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: vi.fn(async () => {}),
  resolveAlert: vi.fn(async () => {}),
}));
const notify = vi.hoisted(() => ({ createNotification: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/notification-service", () => notify);
vi.mock("@/lib/alerts/unchanged-set-suppression", () => ({
  shouldSuppressUnchangedSetAlert: async () => ({ suppress: false, setFingerprint: "fp" }),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();

/**
 * ⛳ THE ONE `ScheduledPost` ROW THESE TESTS OPERATE ON — STATEFUL ON PURPOSE.
 *
 * It used to be `{ update: vi.fn(async () => ({})) }`: a write-only sink. That
 * was enough while the refund ignored the row, and it is exactly what let the
 * defect this file now pins go unnoticed — the compensating refund could not
 * tell a post that reached the Sheet rail from one that reached nothing,
 * because the test double had no state to tell it with.
 *
 * `publishHandoff` is the column the fix reads (schema: "tracks where the post
 * actually got to"), so the double has to carry it, and the marker write has to
 * actually land in it.
 */
const row = {
  publishHandoff: null as string | null,
  publishTransport: null as string | null,
  scheduledAt: new Date("2026-08-01T14:00:00.000Z"),
  /** Set to model a post deleted out from under the handoff. */
  deleted: false,
};

const scheduledPost = {
  updateMany: vi.fn(async (args: { data: Record<string, unknown> }) => {
    Object.assign(row, args.data);
    return { count: 1 };
  }),
  findUnique: vi.fn(async () =>
    row.deleted
      ? null
      : { id: POST, publishTransport: row.publishTransport, publishHandoff: row.publishHandoff, scheduledAt: row.scheduledAt },
  ),
  // The recovery sweep's selection set: `publishHandoff = SHEET_PENDING`.
  findMany: vi.fn(async () =>
    row.publishHandoff === "SHEET_PENDING" && !row.deleted
      ? [{ id: POST, scheduledAt: row.scheduledAt }]
      : [],
  ),
  count: vi.fn(async () =>
    row.publishHandoff === "SHEET_PENDING" && !row.deleted ? 1 : 0,
  ),
};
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
import { SCHEDULED_POST_REF_TYPE, recordScheduledPostPublishable } from "../hooks";
import {
  recoverPendingSheetHandoffs,
  HANDOFF_PENDING_GRACE_MS,
} from "@/lib/sheets/handoff-recovery";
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
  // A CONFIRMED append flips the marker in production too
  // (`appendScheduledPostRow` → `confirmHandoffSheetRow`), and the difference
  // between SHEET_PENDING and SHEET_WRITTEN is not cosmetic here: both mean the
  // post reached the rail, and the fix reads exactly that column.
  sheet.write.mockImplementation(async () => {
    row.publishHandoff = "SHEET_WRITTEN";
    return { ok: true, updatedRange: "A1" };
  });
  sheet.append.mockImplementation(async () => {
    row.publishHandoff = "SHEET_WRITTEN";
    return { ok: true, updatedRange: "A2" };
  });
  row.publishHandoff = null;
  row.deleted = false;
  scheduledPost.updateMany.mockImplementation(async (args: { data: Record<string, unknown> }) => {
    Object.assign(row, args.data);
    return { count: 1 };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("a post that reaches NEITHER rail is not billed", () => {
  it("SHEET RAIL: the MARKER write failing means no rail — the credit comes back", async () => {
    // ⚠️ THE MUTATION SENTINEL, AND THE OTHER-DIRECTION GUARD for the 2026-08-13
    // fix below. Delete the try/catch around the rails in enqueue.ts and this is
    // short by one PREMIUM_POST; make the fix "never refund a premium post" and
    // this goes short too.
    //
    // `SHEET_HANDOFF_CLAIM_DATA` never landed, so `publishHandoff` is still NULL:
    // no sweep will find this row, the Sheet has never heard of it, and NOTHING
    // will ever deliver it. That — and, after 2026-08-13, ONLY that — is what
    // the compensating refund is for.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    scheduledPost.updateMany.mockRejectedValue(BOOM);

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() }),
    ).rejects.toThrow(BOOM);

    expect(row.publishHandoff).toBeNull();
    expect(await balance()).toBe(PRO_CREDITS);
    expect(entriesOfType("REFUND").length).toBe(1);
    expect(notify.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER,
        type: "CREDITS_REFUNDED",
      }),
    );
  });

  it("SHEET RAIL: a post DELETED out from under the handoff is refunded too", async () => {
    // No row, so no sweep can place it and no human can be shown it. Same
    // conclusion as an unmarked row by the same reasoning: nothing will deliver
    // this post, so the creator must not pay for it. Reached in production as
    // `POST_UNAVAILABLE` from the writer.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    sheet.write.mockImplementation(async () => {
      row.deleted = true;
      throw BOOM;
    });

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() }),
    ).rejects.toThrow(BOOM);

    expect(await balance()).toBe(PRO_CREDITS);
    expect(entriesOfType("REFUND").length).toBe(1);
  });

  it("SHEET RAIL: the failed handoff leaves the row IN the recovery sweep's selection set", async () => {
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

    const markerCall = scheduledPost.updateMany.mock.calls.at(-1) as
      | [{ data: Record<string, unknown> }]
      | undefined;
    expect(markerCall?.[0].data).toEqual({ ...SHEET_HANDOFF_CLAIM_DATA });
    // ...and nothing wrote a second time to undo it.
    expect(scheduledPost.updateMany).toHaveBeenCalledTimes(1);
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
    // only rail there is anything to give back on. The MARKER write is what
    // fails, because that is the failure that leaves the post on no rail at all.
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    scheduledPost.updateMany.mockRejectedValue(BOOM);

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

/**
 * ═══ THE FREE-FULFILMENT HOLE (2026-08-13) ═════════════════════════════════
 * `handOffToExternalSheet` marks `SHEET_PENDING` BEFORE the append, so that a
 * failed append leaves a RECOVERABLE row rather than a lost post. The refund
 * then fired on that failure anyway — and `recoverPendingSheetHandoffs` later
 * placed the very same row, the partner did the warmup and the post, and
 * nothing re-charged: `scheduledPostChargeKey(postId)` is already claimed by the
 * refunded debit, so every re-entry replay-acks instead of charging.
 *
 * Net: a premium post delivered for free, at ~$0.20/platform to the owner.
 *
 * The rule the fix restores is the one this function's own docblock already
 * stated — "its ONE compensating case is a post that reached NO rail" — and the
 * discriminator is the ROW, not the error: `publishHandoff` is the column the
 * schema defines as "where the post actually got to". Non-NULL ⇒ it reached the
 * rail ⇒ something can still deliver it ⇒ no refund.
 */
describe("⛳ a post that DID reach the Sheet rail is NOT refunded", () => {
  it("a failed append leaves the row SHEET_PENDING — recoverable, so the charge stands", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    sheet.write.mockRejectedValue(BOOM);

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() }),
    ).rejects.toThrow(BOOM);

    // The marker DID land: the sweep owns this row and will place it.
    expect(row.publishHandoff).toBe("SHEET_PENDING");
    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);
    expect(entriesOfType("REFUND")).toEqual([]);
  });

  it("a failure in afterEnqueue, AFTER a confirmed append, is not refunded either", async () => {
    // The same hole one step further down, and a worse instance of it: the row
    // is in the Sheet in front of staff. The VA warm-up tail throwing has never
    // been a reason to give a delivered post back.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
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

    expect(row.publishHandoff).toBe("SHEET_WRITTEN");
    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);
    expect(entriesOfType("REFUND")).toEqual([]);
  });

  it("END TO END: the sweep places the stranded row and the charge still stands", async () => {
    // ⚠️ THE WHOLE UNIT, IN ONE TEST. Charge → append fails → the row is
    // stranded SHEET_PENDING → the REAL `recoverPendingSheetHandoffs` places it
    // → the partner posts it. Exactly one DEBIT, no REFUND, at every step.
    //
    // Re-entering the charge seam afterwards (a reschedule, a release) must not
    // double-bill either: the idempotency key is claimed, so it replay-acks.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    sheet.write.mockRejectedValue(BOOM);

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() }),
    ).rejects.toThrow(BOOM);
    expect(row.publishHandoff).toBe("SHEET_PENDING");

    // ── The sweep, run for real, past its grace window. ──────────────────────
    const swept = await recoverPendingSheetHandoffs(
      Date.now() + HANDOFF_PENDING_GRACE_MS + 1,
    );
    expect(swept.reWritten).toBe(1);
    expect(swept.placedIds).toEqual([POST]);
    expect(row.publishHandoff).toBe("SHEET_WRITTEN");

    // The post was delivered. The creator paid for it exactly once, and the
    // ledger says so — this is the assertion the defect made false.
    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);
    expect(entriesOfType("REFUND")).toEqual([]);
    expect(entriesOfType("DEBIT").length).toBe(1);

    // ...and it is still not re-chargeable, so "no refund" cannot be paid for
    // twice from the other side.
    await recordScheduledPostPublishable(intent(), POST, "EXTERNAL_SHEET");
    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);
    expect(entriesOfType("DEBIT").length).toBe(1);
  });
});

/**
 * ⛳ THE OTHER HALF OF THE 2026-08-13 FIX — THE *RETAINED* REFUND BRANCH.
 *
 * The gate above settled WHEN the refund fires. It did not settle what the row
 * is worth AFTERWARDS, and that is where the free premium post moved to.
 *
 * ═══ THE MECHANISM ═════════════════════════════════════════════════════════
 * `refundCredits` posts a REFUND entry. It does NOT retract the DEBIT — the
 * ledger is append-only, so `scheduledPostChargeKey(postId)` stays CLAIMED
 * forever. `alreadyChargedForPost` asks exactly one question — "does an entry
 * exist under that key?" — so from the instant of the refund the post reports
 * ALREADY PAID while having net-paid NOTHING.
 *
 * The row, meanwhile, is untouched and fully alive: `SCHEDULED`, with a video,
 * with targets, and still `premiumRail = true`. Every path that re-resolves a
 * rail for an EXISTING row reads that column and routes it straight back to
 * `EXTERNAL_SHEET` — brand approval (lib/messaging/index.ts), release-from-hold
 * and reschedule (app/api/posts/[id]/route.ts), the draft-finalize promotion.
 * Each then writes `SHEET_HANDOFF_CLAIM_DATA` and appends the row to the staff
 * Sheet, and the partner warms the account up and posts it by hand.
 *
 * So: charged → refunded → re-resolved → DELIVERED BY THE PARTNER, and the
 * charge seam declines to bill it because the key is claimed. A premium post,
 * free, at ~$0.20/platform to the owner. Nothing self-heals it, because the
 * thing that would re-charge it is the very thing reporting "already paid".
 *
 * ⚠️ THE FIX IS NOT "NEVER REFUND" AND IT IS NOT "ALWAYS RE-CHARGE". The
 * END-TO-END test above pins the opposite direction — a post that DID reach the
 * rail and was NOT refunded must still replay-ack rather than double-bill. Both
 * tests have to pass, which is what forces the question to be answered NET
 * (charged minus refunded) instead of as "has a key been claimed".
 */
describe("⛳ a REFUNDED post has net-paid NOTHING — it must never ship premium for free", () => {
  it("re-resolving the rail after the refund CHARGES AGAIN", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    // The marker write fails ⇒ the post reached NO rail ⇒ the refund is correct
    // and fires. This is the RETAINED branch, not the one 2026-08-13 closed.
    scheduledPost.updateMany.mockRejectedValue(BOOM);

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() }),
    ).rejects.toThrow(BOOM);

    expect(row.publishHandoff).toBeNull();
    expect(await balance()).toBe(PRO_CREDITS);
    expect(entriesOfType("REFUND").length).toBe(1);

    // ── The creator drags the post to a new time. ────────────────────────────
    // `resolvePublishDestination` reads `premiumRail` from the ROW (unchanged by
    // the refund) and answers EXTERNAL_SHEET again; the site then writes the
    // marker and appends to the Sheet. The partner IS going to deliver this
    // post, so it has to be paid for — the previous charge was given back.
    await recordScheduledPostPublishable(intent(), POST, "EXTERNAL_SHEET");

    expect(entriesOfType("DEBIT").length).toBe(2);
    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);
  });

  it("the re-charge is itself idempotent — a retried re-resolution bills once", async () => {
    // The versioned key must be a pure function of the ledger, not a counter
    // that moves on every call: three re-entries after ONE refund are one
    // charge, exactly as three re-entries after none are.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    scheduledPost.updateMany.mockRejectedValue(BOOM);

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() }),
    ).rejects.toThrow(BOOM);

    await recordScheduledPostPublishable(intent(), POST, "EXTERNAL_SHEET");
    await recordScheduledPostPublishable(intent(), POST, "EXTERNAL_SHEET");
    await recordScheduledPostPublishable(intent(), POST, "EXTERNAL_SHEET");

    expect(entriesOfType("DEBIT").length).toBe(2);
    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);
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
    scheduledPost.updateMany.mockRejectedValue(BOOM);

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
