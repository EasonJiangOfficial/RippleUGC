/**
 * `debitCredits` must refuse with a TYPED RESULT even when it loses a race.
 *
 * `debitCreditsInTx` reads the CreditAccount as the first statement of its
 * transaction — BEFORE `postCreditEntryInTx` takes `pg_advisory_xact_lock`
 * (lib/credits/tx.ts). So two paid actions racing on one account both read the
 * same pre-lock balance, both pass the typed balance check, and the loser is
 * refused by the ledger's authoritative under-lock check, which THROWS
 * `InsufficientCreditsError` (lib/credits/ledger.ts).
 *
 * MEASURED before the fix: 20 parallel `debitCredits` of PREMIUM_POST against a
 * balance of exactly 5 → ok=10, refused=0, THREW=10. The money was always
 * right (final balance 0, Σ ledger == cached balance, no StaleCreditVersionError
 * escaped); the refusal SHAPE was not. `lib/credits/tx.ts`'s contract says a
 * refusal is a typed result and an exception means "nothing was written, retry
 * the WHOLE operation" — so one reason arriving as either shape depending only
 * on timing breaks every caller that branches on
 * `reason === "INSUFFICIENT_CREDITS"`.
 *
 * The race itself cannot be driven through the in-memory fake (it takes no
 * advisory lock and runs one caller at a time), so these cases inject the
 * ledger throw directly — which is exactly the state a lost race produces at
 * this seam, and it is deterministic.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

// `lib/credits/debit.ts` imports exactly ONE symbol from the ledger
// (`postCreditEntryInTx`), so spying on it swaps the ledger's verdict without
// disturbing anything else in the module graph.
vi.mock("@/lib/credits/ledger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/credits/ledger")>();
  return { ...actual, postCreditEntryInTx: vi.fn(actual.postCreditEntryInTx) };
});

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
holder.current = fp.client;

import { postCreditEntryInTx } from "@/lib/credits/ledger";
import { debitCredits } from "@/lib/credits/debit";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import {
  InsufficientCreditsError,
  StaleCreditVersionError,
} from "@/lib/credits/errors";

const postSpy = vi.mocked(postCreditEntryInTx);

beforeEach(() => {
  fp.reset();
  postSpy.mockClear();
});

/** 10 credits held, so the UNLOCKED pre-check in `debitCreditsInTx` passes. */
async function fund() {
  await getOrCreateCreditAccount("u1");
  await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 10 });
}

const EDIT = {
  userId: "u1",
  plan: "PRO" as const,
  action: "EDIT" as const,
  refType: "EDIT_JOB",
  refId: "job_1",
  idempotencyKey: "charge-1",
};

describe("debitCredits — losing the race is a typed refusal, not an exception", () => {
  it("returns INSUFFICIENT_CREDITS when the ledger's LOCKED read refuses the charge", async () => {
    await fund();
    // The winner drained the account between our unlocked read and the lock.
    postSpy.mockRejectedValueOnce(new InsufficientCreditsError(0, 4));

    const res = await debitCredits(EDIT);

    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res).toMatchObject({
      metered: true,
      reason: "INSUFFICIENT_CREDITS",
      requiredCredits: 4,
      // The balance the LOCK saw, not the stale 10 this call read.
      balanceCredits: 0,
      shortfallCredits: 4,
    });
  });

  it("reports the shortfall against the LOCKED balance, not the stale one", async () => {
    await fund();
    postSpy.mockRejectedValueOnce(new InsufficientCreditsError(1.5, 4));

    const res = await debitCredits(EDIT);

    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res).toMatchObject({ balanceCredits: 1.5, shortfallCredits: 2.5 });
    expect(res.message).toContain("1.5 available");
  });

  it("⛔ still THROWS every other ledger error — only the balance one is converted", async () => {
    await fund();
    // "Nothing was written, retry the WHOLE operation" is a different contract
    // and must not be flattened into a refusal the caller shows the creator.
    postSpy.mockRejectedValueOnce(new StaleCreditVersionError("acct_1"));

    await expect(debitCredits(EDIT)).rejects.toBeInstanceOf(StaleCreditVersionError);
  });

  it("does not touch the happy path — a charge that wins still posts and returns ok", async () => {
    await fund();

    const res = await debitCredits(EDIT);

    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res).toMatchObject({ metered: true, chargedCredits: 4, balanceCredits: 6 });
  });
});
