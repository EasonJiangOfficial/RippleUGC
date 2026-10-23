/**
 * scripts/cleanup-abandoned-shells.ts — predicate + action unit tests.
 *
 * Mocked prisma only (never a live DB). Asserts:
 *  - the WHERE clause matches lib/posts/recover-scheduled.ts's abandoned
 *    predicate exactly, PLUS a >= minAgeMs floor the cron's own alert
 *    bucket intentionally omits;
 *  - cancelAbandonedShell's CAS re-checks the FULL abandoned predicate at
 *    write time (id + status + videoless/targetless + no production marker
 *    + age floor), not just status — a row that changed between the scan
 *    and the write (e.g. gained a video, or a campaign/script/reference
 *    marker) must lose the claim, not get cancelled anyway;
 *  - it writes an audit PostLog and never deletes the row;
 *  - importing the module never triggers a live run (the main() guard).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    scheduledPost: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    postLog: {
      create: vi.fn(async () => ({})),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  buildAbandonedShellWhere,
  findAbandonedShells,
  cancelAbandonedShell,
  CLEANUP_MIN_AGE_MS,
  type AbandonedShellCandidate,
} from "@/scripts/cleanup-abandoned-shells";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

describe("cleanup-abandoned-shells: importing the module never runs main()", () => {
  it("does not call findMany just from the import (main() is guarded)", () => {
    // If main() ran unconditionally on import, this would already be > 0
    // by the time the describe block above finished importing the module.
    expect(mocks.prisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });
});

describe("buildAbandonedShellWhere", () => {
  it("mirrors recover-scheduled.ts's abandoned predicate exactly, plus an age floor", () => {
    const now = 1_700_000_000_000;
    const where = buildAbandonedShellWhere(now, SEVEN_DAYS_MS);

    expect(where).toEqual({
      status: "SCHEDULED",
      scheduledAt: { lte: new Date(now - SEVEN_DAYS_MS) },
      videoId: null,
      campaignId: null,
      ultraScriptDroppedAt: null,
      script: null,
      referenceVideoId: null,
      creativePhase: "NOT_STARTED",
      editAssets: { none: {} },
      editDeliveries: { none: {} },
      revisionEvents: { none: {} },
      editBreaks: { none: {} },
      editorState: "NOT_STARTED",
      editedVideoId: null,
      editedByUserId: null,
      editStartedAt: null,
      editClaimDueAt: null,
      editDeliveryDueAt: null,
      batchEditRequestId: null,
      plannedEditRequests: { none: {} },
      editTask: { is: null },
    });
  });

  it("refuses to claim a row whose creator moved it out of NOT_STARTED", () => {
    // This predicate is the CAS guard on a write that flips rows to CANCELLED,
    // so a missing clause here CANCELS live work rather than merely over-alerting.
    // In production on 2026-07-26, 5 of the 7 rows the cron's matching alert was
    // firing on sat in creativePhase FILMING or FEEDBACK — a column only a human
    // writes. See ACTIVE_PRODUCTION_MARKERS in lib/posts/recover-scheduled.ts.
    const where = buildAbandonedShellWhere(1_700_000_000_000, SEVEN_DAYS_MS);
    expect(where.creativePhase).toBe("NOT_STARTED");
  });

  it("defaults CLEANUP_MIN_AGE_MS to 7 days when the env override is unset", () => {
    expect(CLEANUP_MIN_AGE_MS).toBe(SEVEN_DAYS_MS);
  });
});

describe("findAbandonedShells", () => {
  beforeEach(() => vi.clearAllMocks());

  it("queries with the floor-narrowed predicate, oldest first", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
    const now = 1_700_000_000_000;

    await findAbandonedShells(now, SEVEN_DAYS_MS);

    expect(mocks.prisma.scheduledPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: buildAbandonedShellWhere(now, SEVEN_DAYS_MS),
        orderBy: { scheduledAt: "asc" },
      }),
    );
  });
});

describe("cancelAbandonedShell", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.$queryRaw.mockResolvedValue([{ id: "post-1" }]);
    mocks.prisma.$transaction.mockImplementation((fn: (tx: typeof mocks.prisma) => unknown) => fn(mocks.prisma));
  });

  const row: AbandonedShellCandidate = {
    id: "post-1",
    userId: "user-1",
    scheduledAt: new Date("2026-07-01T00:00:00Z"),
    createdAt: new Date("2026-06-30T00:00:00Z"),
  };
  const now = 1_700_000_000_000;

  it("CAS-updates status -> CANCELLED, scoped to id + the FULL abandoned predicate (not just status), and logs an audit PostLog", async () => {
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });

    const won = await cancelAbandonedShell(row, now, SEVEN_DAYS_MS);

    expect(won).toBe(true);
    expect(mocks.prisma.$queryRaw).toHaveBeenCalledOnce();
    expect(mocks.prisma.$transaction).toHaveBeenCalledOnce();
    expect(mocks.prisma.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: {
        id: "post-1",
        ...buildAbandonedShellWhere(now, SEVEN_DAYS_MS),
      },
      data: { status: "CANCELLED" },
    });
    // The write-time where-clause must re-check every field the scan-time
    // predicate does — not merely `status` — closing the TOCTOU gap where a
    // row could gain a video/targets or a production marker between the
    // scan and the write while remaining SCHEDULED.
    const casWhere = mocks.prisma.scheduledPost.updateMany.mock.calls[0][0].where;
    expect(casWhere).toMatchObject({
      videoId: null,
      editAssets: { none: {} },
      editDeliveries: { none: {} },
      revisionEvents: { none: {} },
      editBreaks: { none: {} },
      plannedEditRequests: { none: {} },
      batchEditRequestId: null,
      editTask: { is: null },
      editClaimDueAt: null,
      editDeliveryDueAt: null,
      campaignId: null,
      ultraScriptDroppedAt: null,
      script: null,
      referenceVideoId: null,
    });
    expect(mocks.prisma.postLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scheduledPostId: "post-1",
          level: "WARN",
        }),
      }),
    );
  });

  it("does not update when the post vanished before the row lock", async () => {
    mocks.prisma.$queryRaw.mockResolvedValueOnce([]);
    expect(await cancelAbandonedShell(row, now, SEVEN_DAYS_MS)).toBe(false);
    expect(mocks.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("never deletes the row (delete/deleteMany are never called)", async () => {
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
    await cancelAbandonedShell(row, now, SEVEN_DAYS_MS);
    expect(
      (mocks.prisma.scheduledPost as Record<string, unknown>).delete,
    ).toBeUndefined();
    expect(
      (mocks.prisma.scheduledPost as Record<string, unknown>).deleteMany,
    ).toBeUndefined();
  });

  it("returns false and skips the audit log when the CAS loses the claim (row no longer SCHEDULED)", async () => {
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    const won = await cancelAbandonedShell(row, now, SEVEN_DAYS_MS);

    expect(won).toBe(false);
    expect(mocks.prisma.postLog.create).not.toHaveBeenCalled();
  });

  it("returns false and skips the audit log when the row no longer matches the abandoned predicate (e.g. a video/marker was added since the scan), even though status is still SCHEDULED", async () => {
    // A real DB's updateMany filters the row out server-side because the
    // strengthened where-clause now re-checks videoId/targets/markers, not
    // just status — simulate that outcome directly: count 0.
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    const won = await cancelAbandonedShell(row, now, SEVEN_DAYS_MS);

    expect(won).toBe(false);
    expect(mocks.prisma.postLog.create).not.toHaveBeenCalled();
  });

  it("is idempotent: re-cancelling an already-CANCELLED row loses the CAS and is a no-op", async () => {
    // First call succeeds...
    mocks.prisma.scheduledPost.updateMany.mockResolvedValueOnce({ count: 1 });
    expect(await cancelAbandonedShell(row, now, SEVEN_DAYS_MS)).toBe(true);

    // ...a second call against the same row (now CANCELLED, not SCHEDULED)
    // loses the CAS, matching real Prisma semantics for a where-clause that
    // requires `status: "SCHEDULED"`.
    mocks.prisma.scheduledPost.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await cancelAbandonedShell(row, now, SEVEN_DAYS_MS)).toBe(false);
  });
});
