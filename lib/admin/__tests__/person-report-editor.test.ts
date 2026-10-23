import { describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (fn: (tx: unknown) => unknown) => fn(mock.tx) } }));
import { readEditorPersonReport } from "../person-reports";

const date = (day: number) => new Date(`2026-09-${String(day).padStart(2, "0")}T12:00:00Z`);

describe("editor person report", () => {
  it("separates Ripple accrual from org and legacy work, and pages history", async () => {
    const history = [
      { id: "request-1", source: "marketplace", status: "DELIVERED", title: "Cut", creatorUserId: "creator-1",
        orgId: null, at: date(20), earningCents: 350, earningStatus: "RECORDED" },
      { id: "org-1", source: "org", status: "DONE", title: "Org cut", creatorUserId: "creator-2",
        orgId: null, at: date(19), earningCents: null, earningStatus: null },
      { id: "legacy-1", source: "legacy", status: "DONE", title: null, creatorUserId: "creator-3",
        orgId: "org-1", at: date(17), earningCents: null, earningStatus: null },
      { id: "org-progress", source: "org", status: "IN_PROGRESS", title: "Working", creatorUserId: "creator-4",
        orgId: null, at: date(15), earningCents: null, earningStatus: null },
      { id: "released", source: "marketplace", status: "RELEASED", title: "Released cut", creatorUserId: "creator-1",
        orgId: null, at: date(14), earningCents: 350, earningStatus: "FORFEITED" },
      { id: "unknown", source: "legacy", status: "DONE", title: null, creatorUserId: null,
        orgId: null, at: date(13), earningCents: null, earningStatus: null },
    ];
    mock.tx = {
      user: { findUnique: vi.fn().mockResolvedValue({ id: "editor-1", name: "Editor", email: "editor@test.local" }),
        findMany: vi.fn().mockResolvedValue([{ id: "creator-1", name: "Ada Creator" }, { id: "creator-2", name: "   " }, { id: "creator-3", name: "Lin Maker" }]) },
      editorEarning: {
        groupBy: vi.fn().mockResolvedValue([
          { status: "RECORDED", _sum: { amountCents: 350 } },
          { status: "FAILED", _sum: { amountCents: 100 } },
          { status: "FORFEITED", _sum: { amountCents: 350 } },
        ]),
      },
      editorWithdrawalRequest: {
        findMany: vi.fn().mockResolvedValue([{ id: "withdraw-1", status: "REQUESTED", amountCents: 200,
          requestedAt: date(21), settledAt: null, cancelledAt: null, payoutMethod: "PAYPAL", paypalEmailMasked: "e***@test.local" }]),
        count: vi.fn().mockResolvedValue(1),
        groupBy: vi.fn().mockResolvedValue([
          { status: "REQUESTED", _sum: { amountCents: 200 } },
          { status: "SETTLED", _sum: { amountCents: 100 } },
        ]),
      },
      scheduledPost: {
        count: vi.fn().mockResolvedValue(2),
      },
      editTask: {
        count: vi.fn().mockResolvedValue(1),
      },
      $queryRaw: vi.fn().mockResolvedValueOnce(history).mockResolvedValueOnce([{ count: BigInt(1) }]),
    };
    const report = await readEditorPersonReport("editor-1", 1, 1);
    expect(report?.totals).toMatchObject({ jobsAll: 4, marketplaceJobs: 1, orgVideos: 2, legacyJobs: 1,
      earnedCents: 450, recordedCents: 350, failedSendCents: 100, forfeitedCents: 350,
      outstandingCents: 250, reservedCents: 200, availableCents: 50 });
    expect(report?.jobs.rows.map(r => [r.source, r.status])).toEqual([
      ["marketplace", "DELIVERED"], ["org", "DONE"], ["legacy", "DONE"], ["org", "IN_PROGRESS"],
      ["marketplace", "RELEASED"], ["legacy", "DONE"],
    ]);
    expect(report?.jobs.rows.map(r => r.creatorName)).toEqual(["Ada Creator", null, "Lin Maker", null, "Ada Creator", null]);
    expect((mock.tx as any).user.findMany).toHaveBeenCalledWith({ where: { id: { in: ["creator-1", "creator-2", "creator-3", "creator-4"] } }, select: { id: true, name: true } });
    expect(report?.withdrawals.rows[0]).not.toHaveProperty("paypalEmailEncrypted");
    expect((mock.tx as any).scheduledPost.count).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ plannedEditRequests: { none: {} }, editTask: { is: null },
        editorState: { in: ["IN_PROGRESS", "DONE"] } }),
    }));
    const historySql = (mock.tx as any).$queryRaw.mock.calls[0][0].join(" ");
    const countSql = (mock.tx as any).$queryRaw.mock.calls[1][0].join(" ");
    expect(historySql).toContain('DISTINCT ON ("editRequestId")');
    expect(historySql).toContain("'IN_PROGRESS', 'DONE'");
    expect(countSql).toContain('COUNT(DISTINCT "editRequestId")');
    const tx = mock.tx as any;
    tx.$queryRaw = vi.fn().mockResolvedValueOnce([{ id: "older", source: "legacy", status: "DONE",
      title: null, creatorUserId: "creator-4", orgId: null, at: date(1),
      earningCents: null, earningStatus: null }]).mockResolvedValueOnce([{ count: BigInt(26) }]);
    tx.scheduledPost.count.mockResolvedValue(0);
    tx.editTask.count.mockResolvedValue(0);
    const secondPage = await readEditorPersonReport("editor-1", 2, 1);
    expect(secondPage?.jobs).toMatchObject({ page: 2, pageSize: 25, total: 26, hasMore: false });
    expect(secondPage?.jobs.rows.map(r => r.id)).toEqual(["older"]);
    const queryValues = tx.$queryRaw.mock.calls[0].slice(1);
    expect(queryValues.slice(-2)).toEqual([25, 25]);
  });
});
