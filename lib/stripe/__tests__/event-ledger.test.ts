import { beforeEach, describe, expect, it, vi } from "vitest";

const mockLedgerCreate = vi.fn();
const mockLedgerUpdate = vi.fn();
const mockLedgerFindUnique = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    stripeEventLedger: {
      create: (...args: unknown[]) => mockLedgerCreate(...args),
      update: (...args: unknown[]) => mockLedgerUpdate(...args),
      findUnique: (...args: unknown[]) => mockLedgerFindUnique(...args),
    },
  },
}));

import {
  insertStripeEventLedger,
  markStripeEventLedgerProcessed,
} from "@/lib/stripe/event-ledger";

const event = {
  id: "evt_ledger_1",
  type: "account.updated",
  livemode: false,
  data: { object: { id: "acct_1" } },
} as never;

describe("StripeEventLedger helper", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("inserts the first event delivery", async () => {
    mockLedgerCreate.mockResolvedValue({ stripeEventId: "evt_ledger_1" });

    await expect(insertStripeEventLedger(event)).resolves.toEqual({
      inserted: true,
    });
    expect(mockLedgerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          stripeEventId: "evt_ledger_1",
          type: "account.updated",
        }),
      }),
    );
  });

  it("detects a replay of an ALREADY-PROCESSED event (succeeded → short-circuit)", async () => {
    const processedAt = new Date("2026-06-16T00:00:00.000Z");
    mockLedgerCreate.mockRejectedValue(
      Object.assign(new Error("duplicate"), { code: "P2002" }),
    );
    mockLedgerFindUnique.mockResolvedValue({ processedAt });

    await expect(insertStripeEventLedger(event)).resolves.toEqual({
      inserted: false,
      duplicate: true,
      processedAt,
      succeeded: true,
    });
    expect(mockLedgerFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripeEventId: "evt_ledger_1" },
        select: { processedAt: true },
      }),
    );
  });

  it("detects a replay of an UNPROCESSED event (transient failure → re-dispatch)", async () => {
    // A row exists but processedAt is null: the prior attempt failed before
    // marking processed, so the caller must re-run the handler, not skip it.
    mockLedgerCreate.mockRejectedValue(
      Object.assign(new Error("duplicate"), { code: "P2002" }),
    );
    mockLedgerFindUnique.mockResolvedValue({ processedAt: null });

    await expect(insertStripeEventLedger(event)).resolves.toEqual({
      inserted: false,
      duplicate: true,
      processedAt: null,
      succeeded: false,
    });
  });

  it("marks a ledger row processed after successful handling", async () => {
    mockLedgerUpdate.mockResolvedValue({});

    await markStripeEventLedgerProcessed("evt_ledger_1");

    expect(mockLedgerUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripeEventId: "evt_ledger_1" },
        data: { processedAt: expect.any(Date) },
      }),
    );
  });
});
