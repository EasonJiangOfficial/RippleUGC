/**
 * credits-plans-billing-04 — the create-time charge must take its idempotency key from
 * `premiumPostChargeState`, not from the bare `scheduledPostChargeKey(postId)`.
 *
 * ═══ THE FINDING ═══════════════════════════════════════════════════════════
 * Every other premium-post charge site takes its key from `premiumPostChargeState`
 * (lib/scheduling/hooks.ts), which appends `@r<alreadyRefunded>` precisely so a
 * charge → refund → recharge cycle mints a FRESH key. `recordScheduledPostsCreated`
 * passed the BARE key, so `debitCreditsInTx` found the ORIGINAL entry, replay-acked it
 * (`ok:true`, no money moved), the caller proceeded, and the row went out unpaid.
 *
 * ═══ ⛔ THIS FILE WAS MOVED TO THE RULING (2026-09-06). READ WHY. ═══════════
 * It previously called `debitCredits` directly with the same bare key TWICE and
 * asserted `duplicate:false` — i.e. it pinned the fix one layer down, in
 * `lib/credits/debit.ts`. That layer is the WRONG one and making it green as written
 * would have been a far worse defect than the one it names: the replay-ack is the
 * guarantee that an at-least-once redelivery (a Stripe webhook retry, a BullMQ retry,
 * a retried route) charges ONCE. A `debitCredits` that billed twice for one key would
 * double-charge on EVERY money path in the repo.
 *
 * What is actually wrong is the KEY the create seam derives, so the test now drives
 * `recordScheduledPostsCreated` itself and asserts the ruling in both directions:
 *
 *   1. same key, delivered twice  → charged ONCE   (the replay-ack, preserved)
 *   2. same key, delivered twice CONCURRENTLY → charged ONCE; a loser is the typed
 *      `StaleCreditVersionError` retry signal (nothing written), never a second debit
 *   3. charged → fully refunded → re-created → charged AGAIN, under `…@r2`
 *   4. a post that is still net-paid is not re-priced when it re-enters
 *
 * Nothing was weakened or deleted: the original file's single assertion (a fully
 * refunded post must not ship free) is claim 3 below, now made against the seam that
 * owns the bug instead of against the primitive that does not.
 *
 * ═══ WHY THE FAKE PRISMA AND NOT THE LANE DATABASE ═════════════════════════
 * `createFakePrisma` is the harness `lib/scheduling/__tests__/credit-charge.test.ts`
 * already drives this exact seam through. It runs the REAL credit engine (debit,
 * refund, ledger, the `refundableCredits` netting) and it MODELS the advisory lock —
 * `requireAccountLock` throws if a balance write happens without
 * `acquireCreditAccountLock` first — so the concurrency claim below is not vacuous.
 * The lane database is not reachable from an ordinary worktree (no `.env.qa`), and a
 * money invariant that only runs in one checkout is an invariant that stops running.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
holder.current = fp.client;

import { postCreditEntryInTx } from "@/lib/credits/ledger";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { refundCredits } from "@/lib/credits/refund";
import { StaleCreditVersionError } from "@/lib/credits/errors";
import {
  recordScheduledPostsCreated,
  scheduledPostChargeKey,
  premiumPostChargeState,
  SCHEDULED_POST_REF_TYPE,
} from "@/lib/scheduling/hooks";
import type { ScheduleIntent } from "@/lib/scheduling/types";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";
import { priceCredits } from "@/lib/credits/rates";

const UID = "qa-cpb04-user";
const POST_ID = "qa-cpb04-post";
const PLATFORMS = 4;
/** READ from the rate table, never re-typed — v3 moved this price once already. */
const CHARGE = priceCredits("PREMIUM_POST") * PLATFORMS;
const SEED = 100;

/** The create seam's intent: a PREMIUM-rail CREATOR_API row on a boosted campaign. */
function intent(over: Partial<ScheduleIntent> = {}): ScheduleIntent {
  return {
    origin: "CREATOR_API",
    userId: UID,
    campaignId: "qa-cpb04-camp",
    hasVideo: true,
    hasTargets: true,
    willPublish: true,
    tx: fp.tx,
    plan: "PRO",
    premiumRail: true,
    campaignBoosted: true,
    targetCount: PLATFORMS,
    ...over,
  };
}

async function balance(): Promise<number> {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId: UID } });
  return Number(acct!.balanceCredits);
}

/** Every DEBIT posted against this post, oldest first — the money, not the API's word. */
function debitKeys(): string[] {
  return [...fp.ledgerEntries.values()]
    .filter(
      (e) =>
        e.type === "DEBIT" &&
        e.refType === SCHEDULED_POST_REF_TYPE &&
        e.refId === POST_ID,
    )
    .map((e) => e.idempotencyKey);
}

beforeEach(async () => {
  fp.reset();
  // The premium rail is only DELIVERABLE with the handoff Sheet configured, and
  // `isPremiumRailIntent` refuses to charge for an undeliverable rail. Without
  // this every assertion below would pass vacuously against no charge at all.
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `test-${name}`);

  fp.seedUser({ id: UID, plan: "PRO" });
  const acct = await getOrCreateCreditAccount(UID);
  await fp.client.$transaction(async (tx) => {
    await postCreditEntryInTx(tx as never, {
      creditAccountId: acct.id,
      type: "GRANT",
      amountCredits: SEED,
      idempotencyKey: `qa-cpb04-seed:${acct.id}`,
      memo: "seed",
    });
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("credits-plans-billing-04: the create-time charge and its idempotency key", () => {
  // ═══ THE HAZARD THE WRONG FIX WOULD HAVE OPENED ═════════════════════════
  it("charges ONCE when the same create is delivered twice (at-least-once redelivery)", async () => {
    await recordScheduledPostsCreated(intent(), [POST_ID]);
    await recordScheduledPostsCreated(intent(), [POST_ID]);

    expect({ balance: await balance(), debits: debitKeys() }).toEqual({
      balance: SEED - CHARGE,
      debits: [scheduledPostChargeKey(POST_ID)],
    });
  });

  it("charges ONCE when two deliveries race, and the loser is a TYPED retry, not a second debit", async () => {
    const results = await Promise.allSettled([
      recordScheduledPostsCreated(intent(), [POST_ID]),
      recordScheduledPostsCreated(intent(), [POST_ID]),
    ]);

    // ⛳ THE MONEY IS THE ASSERTION. Exactly one debit, whatever the two callers
    // were each told. This is the claim a wrong fix in `debitCreditsInTx` would
    // have broken: two concurrent redeliveries would each have billed.
    expect({ balance: await balance(), debits: debitKeys() }).toEqual({
      balance: SEED - CHARGE,
      debits: [scheduledPostChargeKey(POST_ID)],
    });

    // A loser is ALLOWED, but only as the documented compare-and-set signal —
    // `StaleCreditVersionError` means NOTHING was written and the caller's
    // contract is to retry the whole operation (lib/credits/tx.ts). Any OTHER
    // rejection here would be a real defect, so it is not swallowed.
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(rejected.length).toBeLessThanOrEqual(1);
    for (const r of rejected) expect(r.reason).toBeInstanceOf(StaleCreditVersionError);

    // And that retry is a replay-ack, not a second charge — which is the whole
    // point of the key being stable while the post stays net-paid.
    await recordScheduledPostsCreated(intent(), [POST_ID]);
    expect({ balance: await balance(), debits: debitKeys() }).toEqual({
      balance: SEED - CHARGE,
      debits: [scheduledPostChargeKey(POST_ID)],
    });
  });

  it("does not re-price a post that is still net-paid when it re-enters", async () => {
    await recordScheduledPostsCreated(intent(), [POST_ID]);
    // A legitimate retarget between the two: 4 platforms became 2. Charging
    // again under a claimed key with a DIFFERENT amount is a hard failure in
    // `debitCreditsInTx`; the net-paid skip is what keeps a normal edit normal.
    await recordScheduledPostsCreated(intent({ targetCount: 2 }), [POST_ID]);

    expect({ balance: await balance(), debits: debitKeys() }).toEqual({
      balance: SEED - CHARGE,
      debits: [scheduledPostChargeKey(POST_ID)],
    });
  });

  // ═══ THE ORIGINAL FINDING, AGAINST THE SEAM THAT OWNS IT ════════════════
  it("charges AGAIN when a fully refunded post id re-enters the create path", async () => {
    const bare = scheduledPostChargeKey(POST_ID);

    await recordScheduledPostsCreated(intent(), [POST_ID]);
    expect(await balance()).toBe(SEED - CHARGE);

    await refundCredits({
      userId: UID,
      refType: SCHEDULED_POST_REF_TYPE,
      refId: POST_ID,
      idempotencyKey: `${bare}:unplaceable-refund`,
    });
    expect(await balance()).toBe(SEED);

    // The refund-aware key the seam MUST now derive.
    const state = await premiumPostChargeState(UID, POST_ID, fp.tx);
    expect(state).toEqual({ paid: false, idempotencyKey: `${bare}@r${CHARGE}` });

    // THE RULING: the re-created row is charged for real, under the fresh key —
    // not replay-acked under the claimed one and shipped premium for free.
    await recordScheduledPostsCreated(intent(), [POST_ID]);

    expect({ balance: await balance(), debits: debitKeys() }).toEqual({
      balance: SEED - CHARGE,
      debits: [bare, `${bare}@r${CHARGE}`],
    });
  });

  it("still charges only ONCE after the refund, however many times it is redelivered", async () => {
    const bare = scheduledPostChargeKey(POST_ID);
    await recordScheduledPostsCreated(intent(), [POST_ID]);
    await refundCredits({
      userId: UID,
      refType: SCHEDULED_POST_REF_TYPE,
      refId: POST_ID,
      idempotencyKey: `${bare}:unplaceable-refund`,
    });

    await recordScheduledPostsCreated(intent(), [POST_ID]);
    await recordScheduledPostsCreated(intent(), [POST_ID]);
    await recordScheduledPostsCreated(intent(), [POST_ID]);

    expect({ balance: await balance(), debits: debitKeys() }).toEqual({
      balance: SEED - CHARGE,
      debits: [bare, `${bare}@r${CHARGE}`],
    });
  });
});
