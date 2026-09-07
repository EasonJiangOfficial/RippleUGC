/**
 * PERMANENT SENTINEL — A TRIALING CREATOR IS CHARGED, AND IS REFUSED AT ZERO.
 *
 * ⚠️ THIS FILE WAS `trial-debit-not-metered.test.ts` UNTIL 2026-09-01 and
 * asserted the exact opposite of its first half. Renamed and rewritten, never
 * deleted: the second half ("IT DOES NOT LEAK") is a money guard that still
 * holds unchanged, and the inverted half is the record of which way the rule
 * went.
 *
 * ═══ THE RULING ════════════════════════════════════════════════════════════
 * Owner, 2026-08-31: *"trial is run out of time"* / *"but still issue
 * credits"*, and on the funding: *"I'm subsidizing the trial credits"* /
 * *"Credit running out during the trial is not a worry for me. That's fine."*
 * This supersedes 2026-08-13's *"honestly just dont even do credits for the
 * trial"*, which is what the old version of this file pinned.
 *
 * So `debitCreditsInTx` charges a trialing creator for real. The old check (0b)
 * — a read of the trial columns that returned NOT_CREDIT_METERED before any
 * write — is gone, and lib/credits/debit.ts carries a tombstone comment in its
 * place saying why it must not come back.
 *
 * ═══ ⛔ WHAT BEING REFUSED DOES *NOT* MEAN ═════════════════════════════════
 * A trialing creator at zero credits is refused INSUFFICIENT_CREDITS for the
 * PAID actions — editing and boosted posting — and that is ALL it means. It
 * does not end their trial (only the seven-day clock does, `isTrialOver`), and
 * it does not stop them posting: normal API posting is free on every plan and
 * never reaches this function at all.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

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

import { debitCredits, quoteCredits } from "@/lib/credits/debit";
import {
  TRIAL_CREDIT_GRANT,
  TRIAL_GRANT_EDITS,
  TRIAL_GRANT_PLATFORMS_PER_VIDEO,
  TRIAL_GRANT_VIDEOS,
} from "@/lib/credits/trial-grant";

beforeEach(() => {
  fp.reset();
});

const FUTURE = new Date(Date.now() + 5 * 86_400_000);
const PAST = new Date(Date.now() - 5 * 86_400_000);

const POST = {
  action: "PREMIUM_POST" as const,
  refType: "SCHEDULED_POST_GROUP",
  refId: "g1",
};

/** A freshly-registered trialing creator: MAX, no subscription, no credits. */
function seedTrialer(id = "u_trial") {
  fp.seedUser({
    id,
    plan: "MAX",
    trialEndsAt: FUTURE,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
  });
  return id;
}

describe("the trial SPENDS — a real balance, really debited", () => {
  /**
   * Fund a trialer the way `grantTrialCredits` does: one GRANT of the derived
   * {@link TRIAL_CREDIT_GRANT} (30 at rate table v3, after the owner's
   * 2026-09-06 *"5 boosted posts across 4 platforms"*). ⛔ Not a literal — a
   * re-typed 30 rots the same way the 27.5 that used to sit here did.
   */
  async function fund(id: string, credits: number = TRIAL_CREDIT_GRANT) {
    await fp.client.creditAccount.create({
      data: { userId: id, balanceCredits: credits, status: "ACTIVE" },
    });
  }

  it("charges a funded trial for a boosted post and moves the balance", async () => {
    // ⚠️ THE INVERSION. This used to assert `{ metered: false, chargedCredits: 0 }`
    // — the trial's first post was a no-op SUCCESS. It is a real charge now.
    const id = seedTrialer();
    await fund(id);

    const res = await debitCredits({
      userId: id,
      plan: "MAX",
      ...POST,
      unitCount: 3, // three platforms
      idempotencyKey: "k1",
    });

    expect(res).toMatchObject({
      ok: true,
      metered: true,
      chargedCredits: 1.5, // 3 platforms x PREMIUM_POST(0.5)
      balanceCredits: TRIAL_CREDIT_GRANT - 1.5, // 28.5
    });
    expect([...fp.ledgerEntries.values()]).toHaveLength(1);
  });

  it("charges a funded trial for an EDIT — 4 credits, the rate table's price", async () => {
    const id = seedTrialer();
    await fund(id);

    const res = await debitCredits({
      userId: id,
      plan: "MAX",
      action: "EDIT",
      refType: "EDIT_REQUEST",
      refId: "e1",
      idempotencyKey: "ke1",
    });

    expect(res).toMatchObject({
      ok: true,
      metered: true,
      chargedCredits: 4,
      balanceCredits: TRIAL_CREDIT_GRANT - 4, // 26
    });
  });

  it("spends the whole 30 across the shape it was sized for, then stops", async () => {
    // TRIAL_CREDIT_GRANT is DERIVED as 5 x EDIT(4) + 20 x PREMIUM_POST(0.5),
    // per the owner on 2026-09-06: "5 boosted posts across 4 platforms".
    // Spending exactly that shape must land on zero with no refusal, and the
    // NEXT paid action must be refused. Both halves matter: the first proves
    // the grant is the right size, the second proves the meter is real.
    const id = seedTrialer();
    await fund(id);

    for (let i = 0; i < TRIAL_GRANT_EDITS; i += 1) {
      const res = await debitCredits({
        userId: id,
        plan: "MAX",
        action: "EDIT",
        refType: "EDIT_REQUEST",
        refId: `e${i}`,
        idempotencyKey: `ke${i}`,
      });
      expect(res.ok, `edit ${i}`).toBe(true);
    }
    for (let i = 0; i < TRIAL_GRANT_VIDEOS; i += 1) {
      const res = await debitCredits({
        userId: id,
        plan: "MAX",
        ...POST,
        unitCount: TRIAL_GRANT_PLATFORMS_PER_VIDEO,
        refId: `g${i}`,
        idempotencyKey: `k${i}`,
      });
      expect(res.ok, `post ${i}`).toBe(true);
    }

    expect([...fp.accounts.values()][0].balanceCredits).toBe(0);

    const overdraft = await debitCredits({
      userId: id,
      plan: "MAX",
      ...POST,
      unitCount: 1,
      refId: "g_over",
      idempotencyKey: "k_over",
    });
    expect(overdraft).toMatchObject({ ok: false, metered: true, reason: "INSUFFICIENT_CREDITS" });
  });

  it("⛔ refusing a SPENT trial is a refusal, not an ending", async () => {
    // Owner: *"Credit running out during the trial is not a worry for me."*
    // A refusal is the whole effect. `debitCredits` holds no power to write
    // `trialEndsAt`, `trialDecisionMade` or `plan` — asserted here rather than
    // reasoned about, because "out of credits" quietly becoming "trial over" is
    // the exact regression the owner has now ruled against twice.
    const id = seedTrialer("u_spent");
    await fp.client.creditAccount.create({
      data: { userId: id, balanceCredits: 0, status: "ACTIVE" },
    });

    const res = await debitCredits({
      userId: id,
      plan: "MAX",
      ...POST,
      idempotencyKey: "k_spent",
    });
    expect(res).toMatchObject({ ok: false, reason: "INSUFFICIENT_CREDITS" });

    const row = (await fp.client.user.findUnique({ where: { id } }))!;
    expect(row.trialEndsAt).toEqual(FUTURE);
    expect(row.trialDecisionMade).toBe(false);
    expect(row.plan).toBe("MAX");
  });

  it("quoteCredits agrees with the debit, so Schedule shows the REAL cost", async () => {
    // A read that disagreed with the debit would block (or falsely permit) the
    // trial by PRESENTATION. `PremiumPostCostSuffix` renders off this path, and
    // it rendering the cost on the Schedule button is the whole visible point
    // of the change.
    const id = seedTrialer();
    await fund(id);

    const q = await quoteCredits(id, "MAX", "PREMIUM_POST", 3);

    expect(q).toMatchObject({
      metered: true,
      requiredCredits: 1.5,
      balanceCredits: TRIAL_CREDIT_GRANT, // 30
      affordable: true,
      shortfallCredits: 0,
    });
  });

  it("quoteCredits reports the real shortfall once the trial is spent", async () => {
    const id = seedTrialer();
    await fund(id, 0.5);

    const q = await quoteCredits(id, "MAX", "EDIT", 1);

    expect(q).toMatchObject({
      metered: true,
      requiredCredits: 4,
      balanceCredits: 0.5,
      affordable: false,
      shortfallCredits: 3.5,
    });
  });

  it("an UNGRANTED trial fails CLOSED — no account means refused, never free", async () => {
    // The grant is best-effort at every call site, so a trialing row with no
    // CreditAccount is reachable when a grant write failed. It must refuse the
    // paid action rather than hand out free editor work.
    const id = seedTrialer("u_ungranted");

    const res = await debitCredits({
      userId: id,
      plan: "MAX",
      ...POST,
      idempotencyKey: "kx",
    });

    expect(res).toMatchObject({ ok: false, metered: true, reason: "INSUFFICIENT_CREDITS" });
    expect([...fp.accounts.values()]).toHaveLength(0);
  });
});

describe("⚠️ IT DOES NOT LEAK — LITE stays out, and everyone else stays in", () => {
  it("STILL CHARGES a paying MAX subscriber", async () => {
    // Unchanged from the 2026-08-13 version of this file. It was the
    // non-vacuity check against the trial branch swallowing the credit system;
    // with that branch gone it is the plain statement that paying users pay.
    fp.seedUser({
      id: "u_paid",
      plan: "MAX",
      trialEndsAt: PAST,
      stripeSubscriptionId: "sub_live",
      trialDecisionMade: true,
    });
    await fp.client.creditAccount.create({
      data: { userId: "u_paid", balanceCredits: 100, status: "ACTIVE" },
    });

    const res = await debitCredits({
      userId: "u_paid",
      plan: "MAX",
      ...POST,
      idempotencyKey: "kp",
    });

    expect(res).toMatchObject({ ok: true, metered: true });
    expect([...fp.ledgerEntries.values()].length).toBeGreaterThan(0);
  });

  it("STILL CHARGES a paying subscriber whose trialEndsAt is still in the future", async () => {
    // Converting mid-trial does not clear `trialEndsAt`. A naive
    // `trialEndsAt > now` exemption would hand this account free posting.
    fp.seedUser({
      id: "u_conv",
      plan: "MAX",
      trialEndsAt: FUTURE,
      stripeSubscriptionId: "sub_live",
      trialDecisionMade: true,
    });
    await fp.client.creditAccount.create({
      data: { userId: "u_conv", balanceCredits: 100, status: "ACTIVE" },
    });

    const res = await debitCredits({
      userId: "u_conv",
      plan: "MAX",
      ...POST,
      idempotencyKey: "kc",
    });

    expect(res).toMatchObject({ ok: true, metered: true });
  });

  it("FAILS CLOSED for a user row that does not exist", async () => {
    // A missing user is a bug or a race, never a free tier. With no row we fall
    // through to the metered path, where the absent CreditAccount refuses.
    const res = await debitCredits({
      userId: "u_ghost",
      plan: "MAX",
      ...POST,
      idempotencyKey: "kg",
    });

    expect(res.ok).toBe(false);
    expect(res).toMatchObject({ metered: true, reason: "INSUFFICIENT_CREDITS" });
  });
});

describe("⛔ LITE IS UNTOUCHED — it never reaches the credit account at all", () => {
  it("returns NOT_CREDIT_METERED and writes nothing, exactly as before", async () => {
    // The deleted trial branch sat AFTER the `isCreditMeteredPlan` check, so
    // removing it could not reach LITE — asserted rather than reasoned about,
    // because "LITE has 0 credits" and "LITE is outside the credit system" look
    // identical in a table and behave in opposite ways.
    fp.seedUser({
      id: "u_lite",
      plan: "LITE",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_lite",
      trialDecisionMade: true,
    });

    const res = await debitCredits({
      userId: "u_lite",
      plan: "LITE",
      ...POST,
      idempotencyKey: "kl",
    });

    expect(res).toMatchObject({
      ok: true,
      metered: false,
      reason: "NOT_CREDIT_METERED",
      chargedCredits: 0,
    });
    expect([...fp.accounts.values()]).toHaveLength(0);
    expect([...fp.ledgerEntries.values()]).toHaveLength(0);

    const q = await quoteCredits("u_lite", "LITE", "PREMIUM_POST", 4);
    expect(q).toMatchObject({ metered: false, affordable: true, requiredCredits: 0 });
  });

  it("ADMIN is unmetered too — never charged, so never refused", async () => {
    fp.seedUser({
      id: "u_admin",
      plan: "ADMIN",
      trialEndsAt: null,
      stripeSubscriptionId: "admin-override",
      trialDecisionMade: true,
    });

    const res = await debitCredits({
      userId: "u_admin",
      plan: "ADMIN",
      ...POST,
      idempotencyKey: "ka",
    });

    expect(res).toMatchObject({ ok: true, metered: false, chargedCredits: 0 });
    expect([...fp.accounts.values()]).toHaveLength(0);
  });
});
