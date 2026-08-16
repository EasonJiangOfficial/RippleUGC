/**
 * getEditorEarningsTotalSince — the windowed aggregation backing the
 * dashboard's "Earned (30d)" tile. One aggregation, reused rather than a
 * second hand-rolled sum over EditorEarning that could disagree with it.
 */
import { describe, it, expect, vi } from "vitest";
import { getEditorEarningsTotalSince } from "@/lib/editor/earnings";

describe("getEditorEarningsTotalSince", () => {
  it("sums amountCents for the editor's rows recorded since the given date", async () => {
    const aggregate = vi.fn(async () => ({ _sum: { amountCents: 3150 } }));
    const client = { editorEarning: { aggregate } } as unknown as Parameters<
      typeof getEditorEarningsTotalSince
    >[2];

    const since = new Date("2026-07-15T00:00:00.000Z");
    const total = await getEditorEarningsTotalSince("editor-1", since, client);

    expect(total).toBe(3150);
    expect(aggregate).toHaveBeenCalledWith({
      where: {
        editorUserId: "editor-1",
        recordedAt: { gte: since },
        // ⚠️ FORFEITED EXCLUDED (2026-08-15). A forfeited accrual is money the
        // editor no longer has — `getEditorWithdrawalSummary` refuses to pay it
        // — so a total that counted it would promise an amount the payout page
        // then declines. `not` rather than `equals: "RECORDED"`, because a PAID
        // job is still the editor's money and must stay in their lifetime total.
        status: { not: "FORFEITED" },
      },
      _sum: { amountCents: true },
    });
  });

  it("returns 0 rather than null/undefined when the editor has no rows in the window", async () => {
    const client = {
      editorEarning: { aggregate: vi.fn(async () => ({ _sum: { amountCents: null } })) },
    } as unknown as Parameters<typeof getEditorEarningsTotalSince>[2];

    const total = await getEditorEarningsTotalSince("editor-1", new Date(), client);
    expect(total).toBe(0);
  });
});
