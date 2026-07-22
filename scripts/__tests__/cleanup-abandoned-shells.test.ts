/**
 * scripts/cleanup-abandoned-shells.ts — predicate + action unit tests.
 *
 * Mocked prisma only (never a live DB). Asserts:
 *  - the WHERE clause matches lib/posts/recover-scheduled.ts's abandoned
 *    predicate exactly, PLUS a >= minAgeMs floor the cron's own alert
 *    bucket intentionally omits;
 *  - cancelAbandonedShell is a CAS update (only claims a row still
 *    SCHEDULED) that writes an audit PostLog and never deletes the row;
 *  - importing the module never triggers a live run (the main() guard).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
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
      OR: [{ videoId: null }, { targets: { none: {} } }],
      campaignId: null,
      ultraScriptDroppedAt: null,
      script: null,
      referenceVideoId: null,
    });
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
  beforeEach(() => vi.clearAllMocks());

  const row: AbandonedShellCandidate = {
    id: "post-1",
    userId: "user-1",
    scheduledAt: new Date("2026-07-01T00:00:00Z"),
    createdAt: new Date("2026-06-30T00:00:00Z"),
  };

  it("CAS-updates status -> CANCELLED, scoped to id + still-SCHEDULED, and logs an audit PostLog", async () => {
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });

    const won = await cancelAbandonedShell(row);

    expect(won).toBe(true);
    expect(mocks.prisma.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: { id: "post-1", status: "SCHEDULED" },
      data: { status: "CANCELLED" },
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

  it("never deletes the row (delete/deleteMany are never called)", async () => {
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
    await cancelAbandonedShell(row);
    expect(
      (mocks.prisma.scheduledPost as Record<string, unknown>).delete,
    ).toBeUndefined();
    expect(
      (mocks.prisma.scheduledPost as Record<string, unknown>).deleteMany,
    ).toBeUndefined();
  });

  it("returns false and skips the audit log when the CAS loses the claim (row no longer SCHEDULED)", async () => {
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    const won = await cancelAbandonedShell(row);

    expect(won).toBe(false);
    expect(mocks.prisma.postLog.create).not.toHaveBeenCalled();
  });

  it("is idempotent: re-cancelling an already-CANCELLED row loses the CAS and is a no-op", async () => {
    // First call succeeds...
    mocks.prisma.scheduledPost.updateMany.mockResolvedValueOnce({ count: 1 });
    expect(await cancelAbandonedShell(row)).toBe(true);

    // ...a second call against the same row (now CANCELLED, not SCHEDULED)
    // loses the CAS, matching real Prisma semantics for `where: { status: "SCHEDULED" }`.
    mocks.prisma.scheduledPost.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await cancelAbandonedShell(row)).toBe(false);
  });
});
