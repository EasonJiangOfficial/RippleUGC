import { describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (fn: (tx: unknown) => unknown) => fn(mock.tx) } }));
import { readCreatorPersonReport } from "../person-reports";

describe("creator person report rails", () => {
  it("counts only partner handles on boosted deals and keeps normal deal accounts", async () => {
    mock.tx = {
      user: { findUnique: vi.fn().mockResolvedValue({ id: "u1", name: "Creator", email: "c@test.local" }) },
      creditAccount: { findUnique: vi.fn().mockResolvedValue(null) },
      creditLedgerEntry: {
        findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0),
        aggregate: vi.fn().mockResolvedValue({ _sum: { amountCredits: null } }),
      },
      campaign: {
        findMany: vi.fn().mockResolvedValue([
          { id: "boost", name: "Boosted", fulfilment: "BOOSTED", archivedAt: null, boostedAt: new Date() },
          { id: "normal", name: "Normal", fulfilment: "NORMAL", archivedAt: null, boostedAt: null },
        ]),
        count: vi.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(1),
      },
      connectedAccount: {
        count: vi.fn().mockResolvedValue(1),
        groupBy: vi.fn().mockResolvedValueOnce([
          { campaignId: "boost", _count: { _all: 2 } },
          { campaignId: "normal", _count: { _all: 2 } },
        ]).mockResolvedValueOnce([{ campaignId: "boost", _count: { _all: 1 } }]),
      },
      $queryRaw: vi.fn().mockResolvedValue([]),
    };
    const report = await readCreatorPersonReport("u1", 1, 1);
    expect(report?.boosted).toEqual({ dealCount: 1, activeAccountCount: 1 });
    expect(report?.deals.rows.map(d => [d.id, d.activeAccountCount])).toEqual([
      ["boost", 1], ["normal", 2],
    ]);
    const tx = mock.tx as any;
    expect(tx.connectedAccount.count).toHaveBeenCalledWith({ where: expect.objectContaining({
      provider: "PARTNER", accessToken: "", disconnectedAt: null,
    }) });
    expect(tx.connectedAccount.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ provider: "PARTNER", accessToken: "" }),
    }));
  });
});
