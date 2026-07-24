import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePrisma } from "./fake-prisma";

const fake = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, prop) {
        return (fake.current as Record<string, unknown>)[prop as string];
      },
    },
  ),
}));

import { recordBrandDebtInTx, repayBrandDebtInTx } from "@/lib/escrow/debt";
import { postLedgerEntry } from "@/lib/escrow/ledger";
import { InvalidLedgerEntryError } from "@/lib/escrow/errors";

let fp: ReturnType<typeof createFakePrisma>;

beforeEach(() => {
  fp = createFakePrisma();
  fake.current = fp.client;
});

async function seedFundedAccount(availableCents: number, brandId = "brand_1") {
  const account = await fp.client.escrowAccount.create({ data: { brandId } });
  if (availableCents > 0) {
    await postLedgerEntry({
      escrowAccountId: account.id,
      type: "DEPOSIT",
      amountCents: availableCents,
      idempotencyKey: `seed:${account.id}`,
    });
  }
  return fp.client.escrowAccount.findUnique({ where: { id: account.id } });
}

describe("recordBrandDebt — round 2 (H4)", () => {
  it("fully covers the clawback from availableCents when there's enough — no debt, no freeze", async () => {
    const account = await seedFundedAccount(1_000);
    const { ledgerEntry, debt, account: after } = await recordBrandDebtInTx(fp.tx, {
      escrowAccountId: account!.id,
      totalOwedCents: 600,
      idempotencyKey: "clawback:1",
      createdById: "admin_1",
      reason: "leg bounced",
    });
    expect(ledgerEntry).not.toBeNull();
    expect(ledgerEntry!.amountCents).toBe(-600);
    expect(debt).toBeNull();
    expect(after.availableCents).toBe(400);
    expect(after.status).toBe("ACTIVE"); // not frozen — fully covered
    expect(after.outstandingDebtCents).toBe(0);
  });

  it("debits to zero and records the uncovered remainder as debt, freezing the account", async () => {
    const account = await seedFundedAccount(200);
    const { ledgerEntry, debt, account: after } = await recordBrandDebtInTx(fp.tx, {
      escrowAccountId: account!.id,
      totalOwedCents: 500,
      idempotencyKey: "clawback:2",
      createdById: "admin_1",
      refType: "PAYOUT_TRANSFER",
      refId: "transfer_1",
    });
    expect(ledgerEntry!.amountCents).toBe(-200); // debited whatever WAS there
    expect(debt).not.toBeNull();
    expect(debt!.amountCents).toBe(300); // the uncovered remainder
    expect(debt!.status).toBe("OPEN");
    expect(debt!.brandId).toBe(account!.brandId); // M4: server-derived
    expect(after.availableCents).toBe(0);
    expect(after.status).toBe("FROZEN");
    expect(after.outstandingDebtCents).toBe(300);
  });

  it("an account with zero available creates debt for the FULL amount, no ledger entry", async () => {
    const account = await seedFundedAccount(0);
    const { ledgerEntry, debt, account: after } = await recordBrandDebtInTx(fp.tx, {
      escrowAccountId: account!.id,
      totalOwedCents: 250,
      idempotencyKey: "clawback:3",
      createdById: "admin_1",
    });
    expect(ledgerEntry).toBeNull();
    expect(debt!.amountCents).toBe(250);
    expect(after.status).toBe("FROZEN");
  });

  it("rejects a non-positive totalOwedCents", async () => {
    const account = await seedFundedAccount(100);
    await expect(
      recordBrandDebtInTx(fp.tx, {
        escrowAccountId: account!.id,
        totalOwedCents: 0,
        idempotencyKey: "bad",
        createdById: "admin_1",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
  });
});

describe("repayBrandDebt — round 2 (H4)", () => {
  it("partial repayment reduces outstanding, credits availableCents, stays OPEN", async () => {
    const account = await seedFundedAccount(0);
    const { debt } = await recordBrandDebtInTx(fp.tx, {
      escrowAccountId: account!.id,
      totalOwedCents: 500,
      idempotencyKey: "clawback:1",
      createdById: "admin_1",
    });
    const { debt: after, ledgerEntry, account: acctAfter } = await repayBrandDebtInTx(fp.tx, {
      debtId: debt!.id,
      amountCents: 200,
      idempotencyKey: "repay:1",
      createdById: "brand_treasury",
    });
    // ADJUSTMENT, not DEPOSIT — see debt.ts's doc comment (repayment must
    // work while the account is FROZEN, which recordBrandDebtInTx always
    // leaves it in).
    expect(ledgerEntry.type).toBe("ADJUSTMENT");
    expect(ledgerEntry.amountCents).toBe(200);
    expect(after.amountCents).toBe(300); // 500 - 200
    expect(after.repaidCents).toBe(200);
    expect(after.status).toBe("OPEN");
    expect(acctAfter.availableCents).toBe(200); // repayment credits available
    expect(acctAfter.outstandingDebtCents).toBe(300);
  });

  it("full repayment resolves the debt", async () => {
    const account = await seedFundedAccount(0);
    const { debt } = await recordBrandDebtInTx(fp.tx, {
      escrowAccountId: account!.id,
      totalOwedCents: 300,
      idempotencyKey: "clawback:1",
      createdById: "admin_1",
    });
    const { debt: after, account: acctAfter } = await repayBrandDebtInTx(fp.tx, {
      debtId: debt!.id,
      amountCents: 300,
      idempotencyKey: "repay:full",
      createdById: "brand_treasury",
    });
    expect(after.status).toBe("RESOLVED");
    expect(after.amountCents).toBe(0);
    expect(after.resolvedAt).not.toBeNull();
    expect(acctAfter.outstandingDebtCents).toBe(0);
    // Repayment does NOT auto-unfreeze — a deliberate, separate call.
    expect(acctAfter.status).toBe("FROZEN");
  });

  it("an overpayment applies only the outstanding amount to the debt; the excess still credits available", async () => {
    const account = await seedFundedAccount(0);
    const { debt } = await recordBrandDebtInTx(fp.tx, {
      escrowAccountId: account!.id,
      totalOwedCents: 200,
      idempotencyKey: "clawback:1",
      createdById: "admin_1",
    });
    const { debt: after, account: acctAfter } = await repayBrandDebtInTx(fp.tx, {
      debtId: debt!.id,
      amountCents: 350,
      idempotencyKey: "repay:over",
      createdById: "brand_treasury",
    });
    expect(after.status).toBe("RESOLVED");
    expect(after.amountCents).toBe(0);
    expect(after.repaidCents).toBe(200); // only what was owed
    expect(acctAfter.availableCents).toBe(350); // full repayment credited
    expect(acctAfter.outstandingDebtCents).toBe(0);
  });

  it("rejects repayment against a nonexistent debt", async () => {
    await expect(
      repayBrandDebtInTx(fp.tx, {
        debtId: "nope",
        amountCents: 100,
        idempotencyKey: "x",
        createdById: "admin_1",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
  });

  it("repayment succeeds even while the account is FROZEN (it's the recovery path OUT of the frozen state)", async () => {
    const account = await seedFundedAccount(0);
    const { debt } = await recordBrandDebtInTx(fp.tx, {
      escrowAccountId: account!.id,
      totalOwedCents: 100,
      idempotencyKey: "clawback:1",
      createdById: "admin_1",
    });
    const fresh = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    expect(fresh!.status).toBe("FROZEN");

    const { account: acctAfter } = await repayBrandDebtInTx(fp.tx, {
      debtId: debt!.id,
      amountCents: 50,
      idempotencyKey: "repay:1",
      createdById: "brand_treasury",
    });
    expect(acctAfter.availableCents).toBe(50);
    expect(acctAfter.status).toBe("FROZEN"); // repayment alone doesn't unfreeze
  });
});

// Round 3 (opus re-verifier) — regressions adapted from the verifier's
// probe.test.ts. Each of these reproduced a real blocker before the fix
// below; they now assert the CORRECT idempotent outcome.
describe("round 3 regressions — recordBrandDebt / repayBrandDebt idempotency", () => {
  it("B2/A1: a replayed recordBrandDebt when availableCents was already 0 does NOT double-record debt", async () => {
    const account = await seedFundedAccount(0);
    const input = {
      escrowAccountId: account!.id,
      totalOwedCents: 500,
      idempotencyKey: "cb:1",
      createdById: "admin",
    };
    await recordBrandDebtInTx(fp.tx, input);
    await recordBrandDebtInTx(fp.tx, input); // replay, same key
    const after = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    expect(fp.brandDebts.size).toBe(1);
    expect(after!.outstandingDebtCents).toBe(500);
  });

  it("B2/A2: a replayed recordBrandDebt after a PARTIAL cover does NOT double-record the remainder", async () => {
    const account = await seedFundedAccount(200);
    const input = {
      escrowAccountId: account!.id,
      totalOwedCents: 500,
      idempotencyKey: "cb:1",
      createdById: "admin",
    };
    await recordBrandDebtInTx(fp.tx, input);
    await recordBrandDebtInTx(fp.tx, input); // replay, same key
    const after = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    expect(fp.brandDebts.size).toBe(1);
    expect(after!.outstandingDebtCents).toBe(300); // 500 - 200, not doubled
    // The plain ledger idempotency check alone would have missed this class
    // entirely (outstandingDebtCents isn't part of the invariant) — assert
    // the invariant is ALSO still green as a sanity check, not as the guard.
    const { assertEscrowInvariant } = await import("@/lib/escrow/ledger");
    await expect(assertEscrowInvariant(account!.id, fp.tx)).resolves.toBeDefined();
  });

  it("B2: a replayed recordBrandDebt that was FULLY covered (no debt) does not fabricate a shortfall from the now-lower available balance", async () => {
    const account = await seedFundedAccount(1_000);
    const input = {
      escrowAccountId: account!.id,
      totalOwedCents: 600,
      idempotencyKey: "cb:1",
      createdById: "admin",
    };
    const first = await recordBrandDebtInTx(fp.tx, input);
    expect(first.debt).toBeNull();
    const second = await recordBrandDebtInTx(fp.tx, input); // replay
    expect(second.debt).toBeNull();
    expect(second.ledgerEntry!.id).toBe(first.ledgerEntry!.id);
    const after = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    expect(after!.availableCents).toBe(400); // debited exactly once
    expect(after!.outstandingDebtCents).toBe(0);
    expect(fp.brandDebts.size).toBe(0);
  });

  it("B1: a replayed PARTIAL repayment does not over-apply to the debt (would resolve it without the matching money)", async () => {
    const account = await seedFundedAccount(0);
    const { debt } = await recordBrandDebtInTx(fp.tx, {
      escrowAccountId: account!.id,
      totalOwedCents: 100,
      idempotencyKey: "cb:1",
      createdById: "admin",
    });
    const repayInput = {
      debtId: debt!.id,
      amountCents: 60,
      idempotencyKey: "r:1",
      createdById: "admin",
    };
    await repayBrandDebtInTx(fp.tx, repayInput);
    await repayBrandDebtInTx(fp.tx, repayInput); // replay, same key
    const d = await fp.client.escrowBrandDebt.findUnique({ where: { id: debt!.id } });
    const after = await fp.client.escrowAccount.findUnique({ where: { id: account!.id } });
    // Correct idempotent behavior: 40 still outstanding, 60 repaid, 60 credited.
    expect({ outstanding: d!.amountCents, repaid: d!.repaidCents, available: after!.availableCents }).toEqual(
      { outstanding: 40, repaid: 60, available: 60 },
    );
    expect(d!.status).toBe("OPEN"); // NOT resolved — only 60 of 100 was ever repaid
  });

  it("round 3: a debt idempotencyKey reused for a DIFFERENT account is rejected", async () => {
    const a = await seedFundedAccount(0, "brand_a");
    const b = await seedFundedAccount(0, "brand_b");
    await recordBrandDebtInTx(fp.tx, {
      escrowAccountId: a!.id,
      totalOwedCents: 100,
      idempotencyKey: "shared-key",
      createdById: "admin",
    });
    await expect(
      recordBrandDebtInTx(fp.tx, {
        escrowAccountId: b!.id,
        totalOwedCents: 100,
        idempotencyKey: "shared-key",
        createdById: "admin",
      }),
    ).rejects.toThrow(InvalidLedgerEntryError);
  });
});
