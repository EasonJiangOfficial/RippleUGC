/**
 * ⛔ THE PLATFORM SET IS THE PRICE, AND IT USED TO BE FROZEN AT THE FIRST CHARGE.
 *
 * `PREMIUM_POST` is 0.5 credits PER TARGET, charged at schedule time. Change the
 * platform set afterwards and the charge was stale in both directions: drop a
 * platform and the creator kept paying for a post that will never happen; add
 * one and the post went out for free. Nothing on the retarget path touched the
 * ledger at all — it only reshaped `PostTarget` rows and re-armed the job.
 *
 * `reconcilePremiumPostCharge` closes it WITHOUT re-opening the hole the old
 * "price is fixed at first charge" policy actually existed to plug:
 * `debitCreditsInTx` refuses to ack a replay whose amount differs, and every
 * later re-resolution re-presents `scheduledPostChargeKey(postId)`. So the
 * original key must keep its original amount forever — every adjustment here
 * goes under a `…:sync@<charged>/<refunded>` key instead.
 *
 * The fake ledger below is a faithful model of the two properties this depends
 * on and NOTHING else: an append-only log, and a claimed idempotency key
 * replay-acking instead of moving money a second time. That is what lets these
 * tests answer "does it move money twice?" honestly rather than by counting
 * stub calls.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface Entry {
  type: "DEBIT" | "REFUND";
  credits: number;
  key: string;
}

const led = vi.hoisted(() => ({
  entries: [] as Entry[],
  /** Set to refuse the next debit, as an out-of-credits account would. */
  insufficient: false,
  hasAccount: true,
  /** Set to answer as `debitCreditsInTx` does for a FULL admin (check 0a). */
  exempt: false,
}));

const db = vi.hoisted(() => ({
  creditAccount: {
    findUnique: vi.fn(async () => (led.hasAccount ? { id: "acct-1" } : null)),
  },
  postTarget: {
    // The reconcile prices by target count alone (every platform billed). A
    // free-platform branch reading target rows would call this; it must not.
    findMany: vi.fn(async () => []),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

vi.mock("@/lib/credits/debit", () => ({
  debitCredits: vi.fn(),
  debitCreditsInTx: vi.fn(
    async (
      _tx: unknown,
      input: { unitCount?: number; idempotencyKey: string },
    ) => {
      if (led.exempt) {
        return { ok: true as const, metered: false as const, reason: "NOT_CREDIT_METERED" as const };
      }
      if (led.insufficient) {
        return {
          ok: false as const,
          reason: "INSUFFICIENT_CREDITS" as const,
          requiredCredits: 0.5,
          balanceCredits: 0,
          shortfallCredits: 0.5,
          message: "Not enough credits.",
        };
      }
      // A claimed key REPLAY-ACKS — ok, but no money moves. This is the exact
      // behaviour that makes an oscillating "resulting target set" key wrong.
      if (led.entries.some((e) => e.key === input.idempotencyKey)) {
        return { ok: true as const, metered: true, duplicate: true };
      }
      led.entries.push({
        type: "DEBIT",
        credits: (input.unitCount ?? 1) * 0.5,
        key: input.idempotencyKey,
      });
      return { ok: true as const, metered: true, duplicate: false };
    },
  ),
}));

vi.mock("@/lib/credits/refund", () => ({
  refundCredits: vi.fn(),
  refundableCredits: vi.fn(async () => {
    const sum = (t: Entry["type"]) =>
      led.entries.filter((e) => e.type === t).reduce((a, e) => a + e.credits, 0);
    const chargedCredits = sum("DEBIT");
    const alreadyRefundedCredits = sum("REFUND");
    return {
      chargedCredits,
      alreadyRefundedCredits,
      refundableCredits: Math.max(0, chargedCredits - alreadyRefundedCredits),
    };
  }),
  refundCreditsInTx: vi.fn(
    async (_tx: unknown, input: { credits?: number; idempotencyKey: string }) => {
      if (led.entries.some((e) => e.key === input.idempotencyKey)) {
        return { ok: true as const, duplicate: true, refundedCredits: 0, balanceCredits: 0, entryId: "dup" };
      }
      const credits = input.credits ?? 0;
      led.entries.push({ type: "REFUND", credits, key: input.idempotencyKey });
      return {
        ok: true as const,
        duplicate: false,
        refundedCredits: credits,
        balanceCredits: 0,
        entryId: `e${led.entries.length}`,
      };
    },
  ),
}));

import {
  reconcilePremiumPostCharge,
  isScheduleCreditsRefusedError,
  PREMIUM_POST_CREDITS,
  scheduledPostChargeKey,
} from "@/lib/scheduling/hooks";

const POST = "post-1";

/** The ledger's net for the post — what the creator has actually paid. */
function net(): number {
  return led.entries.reduce(
    (a, e) => a + (e.type === "DEBIT" ? e.credits : -e.credits),
    0,
  );
}

/** Charge the post as scheduling would, for `n` platforms. */
function seedOriginalCharge(n: number): void {
  led.entries.push({
    type: "DEBIT",
    credits: PREMIUM_POST_CREDITS * n,
    key: scheduledPostChargeKey(POST),
  });
}

function reconcile(targetCount: number, onPremiumRail = true) {
  return reconcilePremiumPostCharge({
    tx: db as never,
    userId: "user-1",
    plan: "MAX",
    postId: POST,
    targetCount,
    onPremiumRail,
    origin: "CREATOR_API",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  led.entries = [];
  led.insufficient = false;
  led.hasAccount = true;
  led.exempt = false;
});

describe("the per-target price is real", () => {
  it("one platform costs one unit", () => {
    expect(PREMIUM_POST_CREDITS).toBe(0.5);
  });
});







describe("LEAVING THE PARTNER RAIL refunds the post, not the campaign", () => {

  it("is idempotent — a second switch-off gives nothing more back", async () => {
    seedOriginalCharge(2);
    await reconcile(2, false);
    const after = led.entries.length;

    const again = await reconcile(2, false);

    expect(again).toEqual({ charged: 0, refunded: 0, netCredits: 0 });
    expect(led.entries.length).toBe(after);
  });

  it("refunds only what THIS POST paid — a post that paid nothing gets nothing", async () => {
    // No original charge: the campaign's monthly boosted fee is a different
    // reference entirely and must never be given back because one post moved.
    const r = await reconcile(2, false);
    expect(r).toEqual({ charged: 0, refunded: 0, netCredits: 0 });
    expect(led.entries).toHaveLength(0);
  });
});

describe("the ORIGINAL charge key is never re-presented with a new amount", () => {
  it("every adjustment lands under a distinct :sync# key", async () => {
    seedOriginalCharge(2);
    await reconcile(3);
    await reconcile(1);

    const original = scheduledPostChargeKey(POST);
    const keys = led.entries.map((e) => e.key);
    expect(keys.filter((k) => k === original)).toHaveLength(1);
    for (const k of keys.slice(1)) {
      expect(k.startsWith(`${original}:sync@`)).toBe(true);
    }
    expect(new Set(keys).size).toBe(keys.length);
  });
});


describe("⛔ IT CORRECTS A CHARGE, IT NEVER CREATES THE FIRST ONE", () => {
  it("a post that has net-paid nothing is left entirely alone", async () => {
    // The approval defer depends on this: a premium finalize that re-enters
    // PENDING_APPROVAL is deliberately unbilled until the approval decision, and
    // a retarget in the same request must not bill it early.
    const r = await reconcile(2);
    expect(r).toEqual({ charged: 0, refunded: 0, netCredits: 0 });
    expect(led.entries).toHaveLength(0);
  });

  it("an account that does not exist yet is never charged here", async () => {
    led.hasAccount = false;
    const r = await reconcile(2);
    expect(r).toEqual({ charged: 0, refunded: 0, netCredits: 0 });
    expect(led.entries).toHaveLength(0);
  });

});

describe("Snapchat is billed like every Boosted platform on a retarget (owner 2026-10-19)", () => {
  it("prices by target count alone: never reads target platforms", async () => {
    db.postTarget.findMany.mockClear();
    seedOriginalCharge(1);
    await reconcile(2);
    expect(db.postTarget.findMany).not.toHaveBeenCalled();
  });
});
