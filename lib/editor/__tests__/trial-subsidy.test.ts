/**
 * lib/editor/__tests__/trial-subsidy.test.ts
 *
 * THE FREE TRIAL'S AUTO-EDIT SUBSIDY — BOUNDED, STAMPED, AND COUNTED,
 * ASSERTED ON DATABASE STATE.
 *
 * Owner, 2026-08-08, verbatim: *"they get five posts autoposted for free and
 * auto-warm up and auto-edited. For the posting and warm up, that's already
 * included with my partnership but auto-editing is not. I'm going to have to
 * subsidize that."*
 *
 * Two of the three benefits are free to Ripple; the third accrues REAL CASH to
 * a human editor. The three failure modes this file exists to catch, each of
 * which is invisible to a constants test:
 *
 *   1. THE CAP HELD ONLY IF THE USER BEHAVED. `TRIAL_GRANT_CREDITS` (25) looks
 *      like a bound on five edits and is not one: a creator who never posts
 *      buys SIX edits with it, and the balance is not the grant anyway (credits
 *      roll over, the cycle driver tops metered accounts up, both Q14 sweeps
 *      refund spend so it can be re-spent). Every test below that spends past
 *      five does it with a LARGE balance on purpose.
 *   2. THE STAMP DRIFTING FROM THE BOUND. The column that measures the subsidy
 *      and the check that limits it must be the same verdict, or the owner's
 *      report and the owner's exposure stop describing the same thing.
 *   3. A CAP THAT LOCKS OUT REAL CUSTOMERS. A paying subscriber, a comped
 *      account, and a trial account whose requests all timed out unclaimed must
 *      every one of them be unaffected. That is the failure mode the brief
 *      calls worse than the abuse.
 *
 * Same non-vacuity discipline as editor-credit-economics.test.ts: the REAL
 * credit engine runs against the REAL credit fake and every assertion reads
 * ROWS, never a spy call count.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();
const fakeRef = fake;

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fakeRef.client;
  },
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));

vi.mock("@/lib/platform-org", () => ({
  getOrCreatePlatformOrg: vi.fn(async () => ({ id: "org_platform", isPlatformOrg: true })),
  isPlatformOrgId: vi.fn(async (_tx: unknown, id: string) => id === "org_platform"),
}));

import {
  EDIT_REQUEST_STATUS,
  claimEditRequest,
  createEditRequest,
  deliverEditRequest,
  editDeliveryPrefix,
} from "@/lib/editor/requests";
import {
  TRIAL_SUBSIDY_EXEMPT_STATUS,
  assertTrialEditBudget,
  maxTrialSubsidyCents,
  remainingTrialEdits,
  summariseTrialSubsidy,
  trialSubsidyCentsPerEdit,
  trialSubsidyLockKey,
} from "@/lib/editor/trial-subsidy";
import { EDITOR_PAY_RATE_CENTS_V3 } from "@/lib/editor/earnings";
import { TRIAL_FREE_EDITS, isTrialFunded } from "@/lib/trial-gate";
import { TRIAL_GRANT_CREDITS } from "@/lib/credits/trial-grant";
import { priceCredits } from "@/lib/credits/rates";

const TRIALER = "u_trialer";
const ORG_A = "org_a";
const FUTURE = new Date(Date.now() + 5 * 86_400_000);

const deliveryPath = (id: string) => `${editDeliveryPrefix(id)}cut.mp4`;

/** A freshly-registered trial account: MAX, no subscription, 7 days left. */
async function seedTrialCreator(credits = TRIAL_GRANT_CREDITS) {
  fake.seedUser({
    id: TRIALER,
    plan: "MAX",
    brandId: ORG_A,
    trialEndsAt: FUTURE,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
  });
  await fake.seedCredits(TRIALER, credits);
}

async function submit(userId = TRIALER, title = "A video") {
  return createEditRequest({
    creatorUserId: userId,
    plan: "MAX",
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    brandId: ORG_A,
    title,
  });
}

/** Submit, claim and deliver one request — the only path that accrues money. */
async function deliverOne(userId = TRIALER): Promise<string> {
  const created = await submit(userId);
  if (!created.ok) throw new Error(`submit failed: ${created.reason}`);
  fake.seedEditor("ed_1", { brandId: ORG_A });
  await claimEditRequest(created.editRequestId, "ed_1", ORG_A);
  const res = await deliverEditRequest(created.editRequestId, "ed_1", ORG_A, {
    assetPath: deliveryPath(created.editRequestId),
  });
  if (!res.ok) throw new Error("delivery failed");
  return created.editRequestId;
}

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
});

// ═══════════════════════════════════════════════════════════════════════════
describe("THE NUMBERS ARE DERIVED, NOT TYPED", () => {
  it("one subsidised edit costs exactly what a delivered job accrues", () => {
    // ⚠️ MUTATION SENTINEL for a hardcoded 350 anywhere in the subsidy module.
    expect(trialSubsidyCentsPerEdit()).toBe(EDITOR_PAY_RATE_CENTS_V3);
    expect(trialSubsidyCentsPerEdit()).toBe(350);
  });

  it("the ceiling on ONE trial account is $17.50 — five edits at $3.50", () => {
    expect(maxTrialSubsidyCents()).toBe(TRIAL_FREE_EDITS * EDITOR_PAY_RATE_CENTS_V3);
    expect(maxTrialSubsidyCents()).toBe(1750);
  });

  it("the status this module exempts IS the lifecycle's CANCELLED", () => {
    // The pinned derivation. `trial-subsidy.ts` cannot import
    // `EDIT_REQUEST_STATUS` (requests.ts imports IT — a cycle whose consumer is
    // a top-level constant resolves to `undefined` in some bundlings), so the
    // agreement is asserted here instead. Rename the status and this goes red.
    expect(TRIAL_SUBSIDY_EXEMPT_STATUS).toBe(EDIT_REQUEST_STATUS.CANCELLED);
  });

  it("⚠️ THE GRANT ALONE DOES NOT PROVE THE POINT — WHICH IS WHY THE CAP IS A COUNT, NOT A CREDIT BOUND", () => {
    // The grant (5 posts × 4 platforms × 0.5 + 5 edits × 4 = 30, see
    // lib/credits/trial-grant.ts) buys SEVEN edits (28 credits, 2 left over)
    // against a five-edit entitlement — dramatic proof that a credit-derived
    // bound is not the cap. This briefly read differently (2026-08-12): a
    // bug in the trial grant priced PREMIUM_POST against a POST count instead
    // of a PLATFORM count, which dropped the grant to 22.5 and made the floor
    // land on exactly five by coincidence — that never was the module's real
    // safety property, and the bug's fix (30, full platform fan-out) restores
    // the "the grant alone is not the cap" case this test exists to prove.
    //
    // `THE CAP` below still enforces five DELIVERED edits by COUNT,
    // independent of the credit balance, precisely because — as
    // lib/credits/trial-subsidy.ts's header argues — the balance is not the
    // grant (credits roll over, top-ups and the nightly cycle driver can add
    // to it, and a refund restores spend). Seeding a trial account with 1000
    // credits in the next block is what actually proves the count-based cap
    // holds regardless of the grant's own arithmetic.
    const editsAffordableFromTheGrant = Math.floor(
      TRIAL_GRANT_CREDITS / priceCredits("EDIT", 1),
    );
    expect(editsAffordableFromTheGrant).toBeGreaterThan(TRIAL_FREE_EDITS);
    expect(editsAffordableFromTheGrant).toBe(7);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("THE CAP — a trial account can never accrue more than five edits", () => {
  it("allows exactly five and refuses the sixth, WITH A FAT BALANCE", () => {
    // 1000 credits = 250 edits' worth. If the cap were really the credit grant,
    // this account would sail past five. It must not.
    return (async () => {
      await seedTrialCreator(1000);

      for (let i = 0; i < TRIAL_FREE_EDITS; i += 1) {
        const r = await submit(TRIALER, `Video ${i}`);
        expect(r.ok).toBe(true);
      }

      const sixth = await submit(TRIALER, "Video 6");
      expect(sixth.ok).toBe(false);
      if (sixth.ok) throw new Error("unreachable");
      expect(sixth.reason).toBe("TRIAL_EDIT_LIMIT");
      // 403 (entitlement), NOT 402 — a 402 drives the buy-top-ups upsell, and
      // this creator has 980 credits. Selling them more would not unblock them.
      expect(sixth.status).toBe(403);
      expect(fake.editRequests.size).toBe(TRIAL_FREE_EDITS);
    })();
  });

  it("⛔ THE REFUSED SIXTH REQUEST IS NOT CHARGED — no ledger entry, no row", async () => {
    // The order-of-checks property. `createEditRequest` RETURNS refusals rather
    // than throwing, and a return COMMITS the transaction — so a cap checked
    // AFTER the debit would refuse the request and keep the creator's 4
    // credits. Asserted on the LEDGER, which is the only thing that can tell.
    await seedTrialCreator(1000);
    for (let i = 0; i < TRIAL_FREE_EDITS; i += 1) await submit(TRIALER, `V${i}`);

    const debitsBefore = [...fake.credits.ledgerEntries.values()].filter(
      (e) => e.type === "DEBIT",
    ).length;
    // Read through the CREDIT fake's own typed store rather than the merged
    // `client` record (which is deliberately `Record<string, unknown>` — see
    // that fake's docblock on why it is not cast to a Prisma client).
    const balanceOf = () =>
      [...fake.credits.accounts.values()].find((a) => a.userId === TRIALER)!
        .balanceCredits;
    const balanceBefore = balanceOf();

    const sixth = await submit(TRIALER, "Video 6");
    expect(sixth.ok).toBe(false);

    const debitsAfter = [...fake.credits.ledgerEntries.values()].filter(
      (e) => e.type === "DEBIT",
    ).length;
    expect(debitsAfter).toBe(debitsBefore);
    expect(balanceOf()).toBe(balanceBefore);
  });

  it("caps DELIVERED edits at five even when withdrawn requests free the count up", async () => {
    // The farming attempt: CANCELLED rows are exempt (they refund and accrue
    // nothing), so a creator can churn open requests. What they cannot do is
    // grow the DELIVERED count, because DELIVERED is terminal and monotone —
    // five of them permanently fill the budget. That is the liability bound.
    await seedTrialCreator(1000);
    for (let i = 0; i < TRIAL_FREE_EDITS; i += 1) await deliverOne();

    // Every one of the five is terminal-delivered, so nothing can be withdrawn
    // to make room, and the sixth is refused.
    const delivered = [...fake.editRequests.values()].filter(
      (r) => r.status === EDIT_REQUEST_STATUS.DELIVERED,
    );
    expect(delivered).toHaveLength(TRIAL_FREE_EDITS);
    const sixth = await submit(TRIALER, "Video 6");
    expect(sixth.ok).toBe(false);

    // ⚠️ THE DOLLAR BOUND, READ OFF THE EARNINGS TABLE. This is the sentence
    // the owner is owed: one trial account, worst case, $17.50.
    const accrued = [...fake.editorEarnings.values()].reduce(
      (n, e) => n + e.amountCents,
      0,
    );
    expect(accrued).toBe(maxTrialSubsidyCents());
    expect(accrued).toBe(1750);
  });

  it("a CANCELLED request does NOT consume the budget — a dead editor pool must not cost the creator", async () => {
    // The lock-out failure the brief calls worse than the abuse: a request that
    // timed out unclaimed refunded the credits and accrued NOTHING, so charging
    // it against the five would punish the creator for an empty pool.
    await seedTrialCreator(1000);
    const ids: string[] = [];
    for (let i = 0; i < TRIAL_FREE_EDITS; i += 1) {
      const r = await submit(TRIALER, `V${i}`);
      if (!r.ok) throw new Error("setup");
      ids.push(r.editRequestId);
    }
    // Cancel three, exactly as the Q14 claim-timeout sweep does.
    for (const id of ids.slice(0, 3)) {
      fake.editRequests.get(id)!.status = EDIT_REQUEST_STATUS.CANCELLED;
    }

    expect(await remainingTrialEdits(TRIALER, fake.client as never)).toBe(3);
    const again = await submit(TRIALER, "A replacement");
    expect(again.ok).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("THE CAP APPLIES TO NOBODY ELSE", () => {
  it("a PAYING subscriber is never capped — twenty requests, all accepted", async () => {
    fake.seedUser({
      id: "u_paid",
      plan: "MAX",
      brandId: ORG_A,
      trialEndsAt: null,
      stripeSubscriptionId: "sub_live_1",
      trialDecisionMade: true,
    });
    await fake.seedCredits("u_paid", 1000);

    for (let i = 0; i < 20; i += 1) {
      const r = await submit("u_paid", `Paid ${i}`);
      expect(r.ok).toBe(true);
    }
    expect(await remainingTrialEdits("u_paid", fake.client as never)).toBeNull();
  });

  it("a subscriber whose trialEndsAt is STILL IN THE FUTURE is not capped", async () => {
    // Converting mid-trial does not clear `trialEndsAt` — only `deactivatePro`
    // does — so a real subscriber routinely carries a future trial date. A
    // date-only rule would cap a paying customer, which is the exact
    // false-positive the brief warns about.
    fake.seedUser({
      id: "u_converted",
      plan: "MAX",
      brandId: ORG_A,
      trialEndsAt: FUTURE,
      stripeSubscriptionId: "sub_live_2",
      trialDecisionMade: true,
    });
    await fake.seedCredits("u_converted", 1000);

    for (let i = 0; i < 8; i += 1) {
      expect((await submit("u_converted", `C${i}`)).ok).toBe(true);
    }
  });

  it("an operator-comped account (admin-override sentinel) is not capped", async () => {
    fake.seedUser({
      id: "u_comped",
      plan: "MAX",
      brandId: ORG_A,
      trialEndsAt: FUTURE,
      stripeSubscriptionId: "admin-override",
      trialDecisionMade: true,
    });
    await fake.seedCredits("u_comped", 1000);
    for (let i = 0; i < 8; i += 1) {
      expect((await submit("u_comped", `O${i}`)).ok).toBe(true);
    }
  });

  it("an operator-provisioned seat with NO trial date at all is not capped", async () => {
    // lib/team/provision.ts writes exactly this shape: stored MAX, no trial, no
    // subscription. `effectivePlan` says MAX and nobody is subsidising it.
    fake.seedUser({
      id: "u_provisioned",
      plan: "MAX",
      brandId: ORG_A,
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    await fake.seedCredits("u_provisioned", 1000);
    for (let i = 0; i < 8; i += 1) {
      expect((await submit("u_provisioned", `P${i}`)).ok).toBe(true);
    }
    expect(isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: null })).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("THE LOCK — a count alone cannot enforce a cap", () => {
  it("is taken, with the creator-namespaced key, BEFORE the count", async () => {
    // Same property `claim-cap.test.ts` asserts for the editor cap: under READ
    // COMMITTED two concurrent submits both count 4 and both pass. The order is
    // what makes the lock mean anything — a lock taken after its read is as
    // good as no lock — so this asserts an interleaved TRACE, not a call count.
    await seedTrialCreator(1000);

    const trace: string[] = [];
    const realExec = fake.mutable.$executeRaw;
    const realCount = fake.mutable.editRequest.count;
    fake.mutable.$executeRaw = async (...args: unknown[]) => {
      trace.push(`lock:${JSON.stringify(args).includes("advisory") ? "advisory" : "other"}`);
      return realExec(...args);
    };
    fake.mutable.editRequest.count = async (args?: unknown) => {
      trace.push("count");
      return realCount(args);
    };
    try {
      await submit(TRIALER, "Traced");
    } finally {
      fake.mutable.$executeRaw = realExec;
      fake.mutable.editRequest.count = realCount;
    }

    expect(trace[0]).toBe("lock:advisory");
    expect(trace).toContain("count");
    expect(trace.indexOf("lock:advisory")).toBeLessThan(trace.indexOf("count"));
  });

  it("the key is namespaced so it cannot collide with the other advisory locks", () => {
    // `editor-active-claims:*`, `credit-account:*`, `credit-account-create:*`
    // and `ultra-va-slot:*` share one hashtextextended keyspace.
    expect(trialSubsidyLockKey("u1")).toBe("trial-subsidy-edits:u1");
    expect(trialSubsidyLockKey("u1")).not.toBe("editor-active-claims:u1");
    expect(trialSubsidyLockKey("u1")).not.toBe("credit-account:u1");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("THE STAMP AND THE MEASUREMENT", () => {
  it("stamps trialSubsidised on a trial account's request and NOT on a paying one's", async () => {
    await seedTrialCreator(1000);
    fake.seedUser({
      id: "u_paid",
      plan: "MAX",
      brandId: ORG_A,
      trialEndsAt: null,
      stripeSubscriptionId: "sub_live_1",
      trialDecisionMade: true,
    });
    await fake.seedCredits("u_paid", 1000);

    const t = await submit(TRIALER, "Trial one");
    const p = await submit("u_paid", "Paid one");
    if (!t.ok || !p.ok) throw new Error("setup");

    expect(fake.editRequests.get(t.editRequestId)!.trialSubsidised).toBe(true);
    expect(fake.editRequests.get(p.editRequestId)!.trialSubsidised).toBe(false);
  });

  it("the stamp and the cap are ONE verdict — every stamped row counts toward the five", async () => {
    // Drift between them would mean the owner's report and the owner's exposure
    // describe different sets. Five stamped rows, and the sixth refused.
    await seedTrialCreator(1000);
    for (let i = 0; i < TRIAL_FREE_EDITS; i += 1) await submit(TRIALER, `V${i}`);

    const stamped = [...fake.editRequests.values()].filter((r) => r.trialSubsidised);
    expect(stamped).toHaveLength(TRIAL_FREE_EDITS);
    expect((await submit(TRIALER, "V6")).ok).toBe(false);
  });

  it("sums ONLY trial-subsidised earnings — a paying customer's edit is not the trial's cost", async () => {
    await seedTrialCreator(1000);
    fake.seedUser({
      id: "u_paid",
      plan: "MAX",
      brandId: ORG_A,
      trialEndsAt: null,
      stripeSubscriptionId: "sub_live_1",
      trialDecisionMade: true,
    });
    await fake.seedCredits("u_paid", 1000);

    await deliverOne(TRIALER);
    await deliverOne(TRIALER);
    await deliverOne("u_paid");

    // Three earnings exist in total...
    expect(fake.editorEarnings.size).toBe(3);
    // ...and exactly two of them are the trial's cost.
    const summary = await summariseTrialSubsidy(fake.client as never);
    expect(summary.allTime.jobCount).toBe(2);
    expect(summary.allTime.totalCents).toBe(2 * EDITOR_PAY_RATE_CENTS_V3);
    expect(summary.allTime.totalCents).toBe(700);
    expect(summary.allTime.totalCredits).toBe("7.00");
  });

  it("reports the per-trial ceiling and the rate alongside the totals", async () => {
    const summary = await summariseTrialSubsidy(fake.client as never);
    expect(summary.editsPerTrial).toBe(TRIAL_FREE_EDITS);
    expect(summary.centsPerEdit).toBe(EDITOR_PAY_RATE_CENTS_V3);
    expect(summary.maxPerTrialCents).toBe(1750);
    // Empty database: zero, not null, and formatted.
    expect(summary.allTime.totalCents).toBe(0);
    expect(summary.allTime.totalCredits).toBe("0.00");
  });

  it("buckets LAST MONTH separately from THIS MONTH — the owner's literal question", async () => {
    await seedTrialCreator(1000);
    const id = await deliverOne(TRIALER);
    // Backdate the accrual into the previous calendar month.
    const now = new Date("2026-08-15T12:00:00.000Z");
    const earning = [...fake.editorEarnings.values()].find(
      (e) => e.editRequestId === id,
    )!;
    earning.recordedAt = new Date("2026-07-20T00:00:00.000Z");

    const summary = await summariseTrialSubsidy(fake.client as never, now);
    expect(summary.lastMonthKey).toBe("2026-07");
    expect(summary.thisMonthKey).toBe("2026-08");
    expect(summary.lastMonth.totalCents).toBe(EDITOR_PAY_RATE_CENTS_V3);
    expect(summary.thisMonth.totalCents).toBe(0);
    expect(summary.allTime.totalCents).toBe(EDITOR_PAY_RATE_CENTS_V3);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("assertTrialEditBudget — the predicate on its own", () => {
  it("a MISSING user row is not trial-funded (and cannot submit anyway)", async () => {
    const v = await assertTrialEditBudget(fake.client as never, "u_ghost", null);
    expect(v).toEqual({ subsidised: false, allowed: true });
  });

  it("reports remaining edits so the page can warn BEFORE the creator uploads", async () => {
    await seedTrialCreator(1000);
    expect(await remainingTrialEdits(TRIALER, fake.client as never)).toBe(5);
    await submit(TRIALER, "One");
    await submit(TRIALER, "Two");
    expect(await remainingTrialEdits(TRIALER, fake.client as never)).toBe(3);
  });
});
