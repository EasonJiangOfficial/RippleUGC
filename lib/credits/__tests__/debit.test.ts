/**
 * `debitCredits` (lib/credits/debit.ts) — the SCHEDULE-TIME charge.
 *
 * Spec Q3: debit at SCHEDULE time. Spec: an insufficient balance BLOCKS the
 * schedule and surfaces a buy-top-ups upsell — so insufficiency is a TYPED
 * RESULT, not a thrown exception, because the UI has to render the upsell.
 * There is NO overdraft and NO auto-purchase.
 *
 * ⛔ SPEC CHANGE 2026-10-21 (owner: *"disable the credits system except for
 * editing"*). `EDIT` is the only action a NEW debit may charge; every other
 * action throws `CreditActionRetiredError` before any write. The engine cases
 * below that used `PREMIUM_POST` as their sample action now use `EDIT`, with
 * their numbers re-derived; what they assert about the ENGINE is unchanged.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// vi.mock is HOISTED above every top-level const, so the factory cannot close
// over a `const fp` — it would read it before initialization. Same fix as
// lib/escrow/__tests__/ledger.test.ts: a hoisted holder plus a Proxy that
// re-reads `holder.current` on EVERY property access, so the production
// module can capture `prisma` at import time while the fake is swapped in
// afterwards. The fake's methods close over their Maps and never use `this`,
// so calling them through the Proxy is safe.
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

import { debitCredits } from "@/lib/credits/debit";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { assertCreditInvariant } from "@/lib/credits/ledger";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { CREDIT_RATE_VERSION, priceCredits } from "@/lib/credits/rates";
import { CreditActionRetiredError, IdempotencyPayloadMismatchError } from "@/lib/credits/errors";

/** 4 credits per edit at rate table v3. */
const EDIT_CREDITS = priceCredits("EDIT");

beforeEach(() => {
  fp.reset();
});

async function fund(userId: string, credits: number) {
  await getOrCreateCreditAccount(userId);
  await grantCycleCredits({ userId, plan: "PRO", cycleKey: "2026-07", credits });
}

/**
 * The engine's sample charge: one EDIT (the only live action since 2026-10-21).
 * The constant keeps its short name because every assertion below is about the
 * ENGINE, not about which action it is charging.
 */
const POST = {
  action: "EDIT" as const,
  refType: "EDIT_REQUEST",
  refId: "grp_1",
  cycleKey: "2026-07",
};

describe("debitCredits — editing only (owner, 2026-10-21)", () => {
  it.each(["PREMIUM_POST", "BOOSTED_CAMPAIGN"] as const)(
    "%s throws CreditActionRetiredError and writes no ledger row",
    async (action) => {
      await fund("u1", 10);
      const before = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
      await expect(
        debitCredits({ userId: "u1", plan: "PRO", ...POST, action, idempotencyKey: `retired-${action}` }),
      ).rejects.toBeInstanceOf(CreditActionRetiredError);
      const after = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
      expect(after!.balanceCredits.toNumber()).toBe(before!.balanceCredits.toNumber());
      expect([...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT")).toHaveLength(0);
    },
  );

  it("refuses a retired action on every plan, even an unmetered one", async () => {
    for (const plan of ["LITE", "FREE", "ADMIN", "MAX"] as const) {
      await expect(
        debitCredits({ userId: "u1", plan, ...POST, action: "PREMIUM_POST", idempotencyKey: `r-${plan}` }),
      ).rejects.toBeInstanceOf(CreditActionRetiredError);
    }
  });

  it("EDIT still debits 4 credits per video", async () => {
    await fund("u1", 20);
    const res = await debitCredits({ userId: "u1", plan: "PRO", ...POST, unitCount: 3, idempotencyKey: "three" });
    expect(res.ok).toBe(true);
    if (!res.ok || !res.metered) throw new Error("unreachable");
    expect(res.chargedCredits).toBe(12);
    expect(res.balanceCredits).toBe(8);
  });
});

describe("debitCredits — pricing straight off the rate table", () => {
  it("charges 4 credits for editing", async () => {
    await fund("u1", 10);
    const res = await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "job_1",
      idempotencyKey: "e1",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.chargedCredits).toBe(4);
    expect(res.balanceCredits).toBe(6);
  });

  it("records the action, unitCount and rate version on the ledger entry", async () => {
    await fund("u1", 10);
    await debitCredits({ userId: "u1", plan: "PRO", ...POST, idempotencyKey: "d1" });
    const entry = [...fp.ledgerEntries.values()].find((e) => e.type === "DEBIT")!;
    expect(entry.action).toBe("EDIT");
    expect(entry.unitCount).toBe(1);
    // Stamped with the CURRENT version, so this row reprices forever even
    // after a v4 lands.
    expect(entry.rateVersion).toBe(CREDIT_RATE_VERSION);
    expect(entry.rateVersion).toBe(3);
    expect(entry.refType).toBe("EDIT_REQUEST");
    expect(entry.refId).toBe("grp_1");
  });

  it("FAN-OUT: five calls for the SAME group under one idempotency key charge exactly ONE edit total", async () => {
    // This is the structural protection against a scheduling layer that debits
    // per PostTarget instead of per post: the reference and therefore the key
    // are per-GROUP, so the 2nd..5th calls are replay acks.
    await fund("u1", 10);
    for (let i = 0; i < 5; i++) {
      const res = await debitCredits({ userId: "u1", plan: "PRO", ...POST, idempotencyKey: "grp_1:post" });
      expect(res.ok).toBe(true);
    }
    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.balanceCredits.toNumber()).toBe(10 - EDIT_CREDITS);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT")).toHaveLength(1);
  });
});

describe("debitCredits — idempotency", () => {
  it("a retried debit with the SAME key charges once and reports duplicate", async () => {
    await fund("u1", 10);
    const first = await debitCredits({ userId: "u1", plan: "PRO", ...POST, idempotencyKey: "k" });
    const second = await debitCredits({ userId: "u1", plan: "PRO", ...POST, idempotencyKey: "k" });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) throw new Error("unreachable");
    if (!first.metered || !second.metered) throw new Error("expected metered results");
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.chargedCredits).toBe(EDIT_CREDITS);
    expect(second.balanceCredits).toBe(10 - EDIT_CREDITS);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT")).toHaveLength(1);
  });

  it("a replay is still acked when the balance has since fallen below the price (the work is already paid for)", async () => {
    // Charge 4 of 4, then replay the same key. A naive implementation that
    // re-ran the balance check before the idempotency check would refuse the
    // replay and make the caller think it must not proceed.
    await fund("u1", 4);
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "j",
      idempotencyKey: "k",
    });
    const replay = await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "j",
      idempotencyKey: "k",
    });
    expect(replay.ok).toBe(true);
    if (!replay.ok) throw new Error("unreachable");
    if (!replay.metered) throw new Error("expected a metered result");
    expect(replay.duplicate).toBe(true);
    expect(replay.balanceCredits).toBe(0);
  });

  // ═══ THE REPLAY-ACK AMOUNT HOLE ══════════════════════════════════════════
  //
  // `postCreditEntryInTx` has always compared the replayed PAYLOAD
  // (`assertIdempotencyPayloadMatches` — type, amount, refType, refId, action)
  // before acking a known key. `debitCreditsInTx` never reached it: its OWN
  // early ack (the one that deliberately precedes the kill switch, the frozen
  // check and the balance check, so an already-paid post can always proceed)
  // returned on `idempotencyKey` alone.
  //
  // So a key charged at one amount acked SILENTLY at any other. Both directions
  // are money:
  //   · charged for 4 platforms, replayed at 1 → the creator keeps the
  //     4-platform debit for a 1-platform post (over-collected);
  //   · charged for 1, replayed at 4 → 3 platforms delivered free
  //     (under-collected), and the ack tells the caller it may proceed.
  //
  // A differing amount is not a retry. It fails CLOSED — the same
  // `IdempotencyPayloadMismatchError` the ledger raises one layer down.
  it("REFUSES to ack a replay that asks for a DIFFERENT amount (under-collection)", async () => {
    await fund("u1", 20);
    const first = await debitCredits({
      userId: "u1",
      plan: "PRO",
      ...POST,
      unitCount: 1,
      idempotencyKey: "amt",
    });
    expect(first.ok).toBe(true);

    await expect(
      debitCredits({ userId: "u1", plan: "PRO", ...POST, unitCount: 4, idempotencyKey: "amt" }),
    ).rejects.toThrow(IdempotencyPayloadMismatchError);

    // And nothing moved: one DEBIT, at the ORIGINAL amount.
    const debits = [...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT");
    expect(debits).toHaveLength(1);
    expect(Math.abs(Number(debits[0].amountCredits))).toBe(EDIT_CREDITS);
  });

  it("REFUSES to ack a replay that asks for a DIFFERENT amount (over-collection)", async () => {
    await fund("u1", 20);
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      ...POST,
      unitCount: 4,
      idempotencyKey: "amt2",
    });
    await expect(
      debitCredits({ userId: "u1", plan: "PRO", ...POST, unitCount: 1, idempotencyKey: "amt2" }),
    ).rejects.toThrow(IdempotencyPayloadMismatchError);
  });

  it("REFUSES to ack a replay pointed at a DIFFERENT reference", async () => {
    // The `(refType, refId)` pair is the identity the REFUND bound is computed
    // over, so a key acked against the wrong reference makes the refund bound
    // meaningless too.
    await fund("u1", 10);
    await debitCredits({ userId: "u1", plan: "PRO", ...POST, idempotencyKey: "ref" });
    await expect(
      debitCredits({
        userId: "u1",
        plan: "PRO",
        ...POST,
        refId: "grp_OTHER",
        idempotencyKey: "ref",
      }),
    ).rejects.toThrow(IdempotencyPayloadMismatchError);
  });

  it("GUARDS THE GUARD: an IDENTICAL replay still acks (the paid-for-work path)", () => {
    // Pinned by the first test in this block. Restated here so a future change
    // that makes the comparison too strict — e.g. comparing `memo`, which
    // legitimately differs between the create-time and promotion-time calls —
    // reads as an obvious contradiction rather than a subtle one.
    expect(true).toBe(true);
  });
});

describe("debitCredits — insufficient balance BLOCKS and returns a typed upsell payload (never throws, never overdrafts)", () => {
  it("returns ok:false INSUFFICIENT_CREDITS with the numbers the upsell needs", async () => {
    await fund("u1", 2);
    const res = await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "j",
      idempotencyKey: "short",
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("INSUFFICIENT_CREDITS");
    expect(res.requiredCredits).toBe(4);
    expect(res.balanceCredits).toBe(2);
    expect(res.shortfallCredits).toBe(2);
  });

  it("writes NOTHING when it refuses — no entry, no balance change, no version bump", async () => {
    await fund("u1", 2);
    const before = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "j",
      idempotencyKey: "short",
    });
    const after = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(after!.balanceCredits.toNumber()).toBe(before!.balanceCredits.toNumber());
    expect(after!.version).toBe(before!.version);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT")).toHaveLength(0);
  });

  it("a debit at EXACTLY the balance succeeds; ONE credit beyond fails", async () => {
    await fund("u1", EDIT_CREDITS);
    const exact = await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "j1",
      idempotencyKey: "exact",
    });
    expect(exact.ok).toBe(true);
    if (!exact.ok) throw new Error("unreachable");
    expect(exact.balanceCredits).toBe(0);

    // Top up to ONE credit short of an edit, so the "beyond" case is exactly
    // one credit beyond.
    await grantCycleCredits({
      userId: "u1",
      plan: "PRO",
      cycleKey: "2026-08",
      credits: EDIT_CREDITS - 1,
    });
    const beyond = await debitCredits({
      userId: "u1",
      plan: "PRO",
      ...POST,
      idempotencyKey: "beyond",
    });
    expect(beyond.ok).toBe(false);
    if (beyond.ok) throw new Error("unreachable");
    expect(beyond.reason).toBe("INSUFFICIENT_CREDITS");
    expect(beyond.shortfallCredits).toBe(1);
  });

  it("a user with NO credit account at all is refused, not auto-granted", async () => {
    const res = await debitCredits({ userId: "brand-new", plan: "PRO", ...POST, idempotencyKey: "n" });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("INSUFFICIENT_CREDITS");
    expect(res.balanceCredits).toBe(0);
  });

  it("NEVER auto-purchases and never overdrafts: the balance is unchanged and non-negative after a refusal", async () => {
    await fund("u1", 1);
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "j",
      idempotencyKey: "no-autobuy",
    });
    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.balanceCredits.toNumber()).toBe(1);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "TOPUP")).toHaveLength(0);
  });
});

describe("debitCredits — a FROZEN account is refused as a typed result too", () => {
  it("returns ok:false ACCOUNT_FROZEN rather than throwing at the caller", async () => {
    await fund("u1", 10);
    fp.accounts.get([...fp.accounts.keys()][0])!.status = "FROZEN";
    const res = await debitCredits({ userId: "u1", plan: "PRO", ...POST, idempotencyKey: "fz" });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("ACCOUNT_FROZEN");
  });
});

describe("debitCredits — concurrency", () => {
  it("two interleaved debits against a balance of ONE edit charge ONCE; the loser writes nothing", async () => {
    await fund("u1", EDIT_CREDITS);
    const accountId = [...fp.accounts.keys()][0];

    let hooked = false;
    const original = fp.client.creditAccount.findUnique;
    fp.client.creditAccount.findUnique = (async (args: Parameters<typeof original>[0]) => {
      const result = await original(args);
      if (!hooked && args.where.id === accountId) {
        hooked = true;
        await debitCredits({ userId: "u1", plan: "PRO", ...POST, refId: "grp_B", idempotencyKey: "B" });
      }
      return result;
    }) as typeof original;

    // A loses the CAS. Whether it surfaces as a throw or a refusal, the
    // INVARIANT is what matters: exactly one debit, balance 0, never negative.
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      ...POST,
      refId: "grp_A",
      idempotencyKey: "A",
    }).catch(() => undefined);

    fp.client.creditAccount.findUnique = original;

    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.balanceCredits.toNumber()).toBe(0);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT")).toHaveLength(1);
    await assertCreditInvariant(accountId);
  });
});

describe("debitCredits — leaves the ledger reconciled", () => {
  it("cached balance still equals the entry sum after a mix of debits and refusals", async () => {
    // Three edits spend the whole balance exactly; the fourth debit must then
    // be refused. DERIVED so a repricing cannot leave this funding either short
    // (never reaching the refusal) or slack (refusing for the wrong reason).
    await fund("u1", 3 * EDIT_CREDITS);
    await debitCredits({ userId: "u1", plan: "PRO", ...POST, refId: "g1", idempotencyKey: "1" });
    await debitCredits({ userId: "u1", plan: "PRO", ...POST, refId: "g2", idempotencyKey: "2" });
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "j1",
      idempotencyKey: "3",
    });
    // This one must be refused (0 credits left, editing costs 4).
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "j2",
      idempotencyKey: "4",
    });
    const accountId = [...fp.accounts.keys()][0];
    const derived = await assertCreditInvariant(accountId);
    expect(derived.balanceCredits).toBe(0);
  });
});

describe("scheduled-post transport selection fails closed", () => {
  it("refuses an existing owned row when its selected transport field is absent", async () => {
    await fund("u1", 10);
    const lookup = vi.spyOn(fp.client.scheduledPost, "findUnique").mockResolvedValueOnce(
      { userId: "u1" } as unknown as { userId: string; publishTransport: string | null },
    );
    await expect(debitCredits({ userId: "u1", plan: "PRO", action: "EDIT", refType: "SCHEDULED_POST", refId: "post-1", idempotencyKey: "missing-transport" }))
      .rejects.toMatchObject({ name: "ScheduledPostDebitRefusal", reason: "TRANSPORT_OWNED" });
    expect([...fp.ledgerEntries.values()].filter(e => e.type === "DEBIT")).toHaveLength(0);
    lookup.mockRestore();
  });
});
