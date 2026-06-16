import { beforeEach, describe, expect, it, vi } from "vitest";

const mockLedgerCreate = vi.fn();
const mockLedgerUpdate = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    stripeEventLedger: {
      create: (...args: unknown[]) => mockLedgerCreate(...args),
      update: (...args: unknown[]) => mockLedgerUpdate(...args),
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

  it("detects a replay insert and returns gracefully", async () => {
    mockLedgerCreate.mockRejectedValue(
      Object.assign(new Error("duplicate"), { code: "P2002" }),
    );

    await expect(insertStripeEventLedger(event)).resolves.toEqual({
      inserted: false,
      duplicate: true,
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
