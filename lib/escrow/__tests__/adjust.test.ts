/**
 * Tests for lib/escrow/adjust.ts — the AUDITED manual adjustment tool (U6,
 * spec §4.4). Reuses U1's in-memory fake-prisma harness (the same one
 * ledger.test.ts / reservation.test.ts / account.test.ts use) so the
 * ADJUSTMENT entries this module posts are asserted against genuine
 * postLedgerEntry bucket semantics, not a hand-rolled mock.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePrisma } from "./fake-prisma";

const fake = vi.hoisted(() => {
  return { current: null as unknown };
});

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

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
  }),
);

import {
  postManualEscrowAdjustment,
  ManualAdjustmentReasonRequiredError,
  ManualAdjustmentAmountInvalidError,
} from "@/lib/escrow/adjust";
import { InsufficientEscrowError, EscrowAccountFrozenError } from "@/lib/escrow/errors";

let fp: ReturnType<typeof createFakePrisma>;

beforeEach(() => {
  fp = createFakePrisma();
  fake.current = fp.client;
  mockRecordAlert.mockClear();
});

describe("postManualEscrowAdjustment — validation", () => {
  it("rejects an empty reason", async () => {
    await expect(
      postManualEscrowAdjustment({
        brandId: "brand_1",
        amountCents: 500,
        reason: "   ",
        adminUserId: "admin_1",
      }),
    ).rejects.toBeInstanceOf(ManualAdjustmentReasonRequiredError);
  });

  it("rejects a zero amount", async () => {
    await expect(
      postManualEscrowAdjustment({
        brandId: "brand_1",
        amountCents: 0,
        reason: "test",
        adminUserId: "admin_1",
      }),
    ).rejects.toBeInstanceOf(ManualAdjustmentAmountInvalidError);
  });

  it("rejects a non-integer amount", async () => {
    await expect(
      postManualEscrowAdjustment({
        brandId: "brand_1",
        amountCents: 12.5,
        reason: "test",
        adminUserId: "admin_1",
      }),
    ).rejects.toBeInstanceOf(ManualAdjustmentAmountInvalidError);
  });
});

describe("postManualEscrowAdjustment — happy path", () => {
  it("lazily creates the EscrowAccount, posts a credit ADJUSTMENT with createdById + memo", async () => {
    const { entry, account, duplicate } = await postManualEscrowAdjustment({
      brandId: "brand_1",
      amountCents: 2_500,
      reason: "Goodwill credit — ticket #42",
      adminUserId: "admin_9",
    });

    expect(duplicate).toBe(false);
    expect(entry.type).toBe("ADJUSTMENT");
    expect(entry.amountCents).toBe(2_500);
    expect(entry.createdById).toBe("admin_9");
    expect(entry.memo).toBe("Goodwill credit — ticket #42");
    expect(entry.refType).toBe("MANUAL_ADJUSTMENT");
    expect(account.availableCents).toBe(2_500);
    expect(account.brandId).toBe("brand_1");
  });

  it("trims whitespace off the reason before persisting", async () => {
    const { entry } = await postManualEscrowAdjustment({
      brandId: "brand_1",
      amountCents: 100,
      reason: "  padded reason  ",
      adminUserId: "admin_1",
    });
    expect(entry.memo).toBe("padded reason");
  });

  it("supports a negative (debit) adjustment against an existing balance", async () => {
    await postManualEscrowAdjustment({
      brandId: "brand_2",
      amountCents: 10_000,
      reason: "seed",
      adminUserId: "admin_1",
    });
    const { entry, account } = await postManualEscrowAdjustment({
      brandId: "brand_2",
      amountCents: -3_000,
      reason: "correction — overcredited",
      adminUserId: "admin_1",
    });
    expect(entry.amountCents).toBe(-3_000);
    expect(account.availableCents).toBe(7_000);
  });

  it("refuses a debit that would drive availableCents negative", async () => {
    await postManualEscrowAdjustment({
      brandId: "brand_3",
      amountCents: 500,
      reason: "seed",
      adminUserId: "admin_1",
    });
    await expect(
      postManualEscrowAdjustment({
        brandId: "brand_3",
        amountCents: -600,
        reason: "too much",
        adminUserId: "admin_1",
      }),
    ).rejects.toBeInstanceOf(InsufficientEscrowError);
  });

  it("reuses the SAME EscrowAccount across two adjustments for the same brand (no duplicate account)", async () => {
    const first = await postManualEscrowAdjustment({
      brandId: "brand_4",
      amountCents: 100,
      reason: "one",
      adminUserId: "admin_1",
    });
    const second = await postManualEscrowAdjustment({
      brandId: "brand_4",
      amountCents: 200,
      reason: "two",
      adminUserId: "admin_1",
    });
    expect(second.account.id).toBe(first.account.id);
    expect(second.account.availableCents).toBe(300);
  });

  it("mints a distinct idempotencyKey per call (two adjustments never collide)", async () => {
    const first = await postManualEscrowAdjustment({
      brandId: "brand_5",
      amountCents: 100,
      reason: "one",
      adminUserId: "admin_1",
    });
    const second = await postManualEscrowAdjustment({
      brandId: "brand_5",
      amountCents: 100,
      reason: "two",
      adminUserId: "admin_1",
    });
    expect(first.entry.id).not.toBe(second.entry.id);
    expect(first.entry.idempotencyKey).not.toBe(second.entry.idempotencyKey);
  });

  it("still posts an ADJUSTMENT against a FROZEN account (the one allowed type)", async () => {
    const account = await fp.client.escrowAccount.create({ data: { brandId: "brand_6" } });
    await fp.client.escrowAccount.updateMany({
      where: { id: account.id, version: account.version },
      data: { status: "FROZEN", version: { increment: 1 } },
    });
    const { entry } = await postManualEscrowAdjustment({
      brandId: "brand_6",
      amountCents: 1_000,
      reason: "unfreeze correction",
      adminUserId: "admin_1",
    });
    expect(entry.type).toBe("ADJUSTMENT");
  });
});

describe("postManualEscrowAdjustment — alerting", () => {
  it("records a WARN alert with actor/amount/reason context on success", async () => {
    const { entry, account } = await postManualEscrowAdjustment({
      brandId: "brand_7",
      amountCents: 1_234,
      reason: "test reason",
      adminUserId: "admin_42",
    });

    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    const call = mockRecordAlert.mock.calls[0][0] as {
      severity: string;
      code: string;
      context: Record<string, unknown>;
      entityId: string;
    };
    expect(call.severity).toBe("WARN");
    expect(call.code).toBe("ESCROW_MANUAL_ADJUSTMENT");
    expect(call.context.adminUserId).toBe("admin_42");
    expect(call.context.brandId).toBe("brand_7");
    expect(call.context.amountCents).toBe(1_234);
    expect(call.context.reason).toBe("test reason");
    expect(call.context.ledgerEntryId).toBe(entry.id);
    expect(call.entityId).toBe(account.id);
  });

  it("does NOT call recordAlert when validation fails before any write", async () => {
    await expect(
      postManualEscrowAdjustment({
        brandId: "brand_8",
        amountCents: 0,
        reason: "x",
        adminUserId: "admin_1",
      }),
    ).rejects.toThrow();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });
});
