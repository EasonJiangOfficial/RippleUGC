/**
 * lib/editor/task-detach.ts — editor-departure recovery unit tests (G4 + G5).
 *
 * Driven against a hand-built tx (the same escape used by warmup-transfer.test)
 * so the exact accumulator math + lock order are observable:
 *   - G4: the departing editor's partial round (net editing time + closed-break
 *     count) is CREDITED into editNetMs / editBreakCount BEFORE the stamps clear,
 *     never silently discarded.
 *   - G5: the EditTask lock (CLAIMED→AVAILABLE reopen) is taken BEFORE the
 *     ScheduledPost FOR UPDATE, matching pool-submit's order so the two paths
 *     cannot deadlock on the same (task, post) pair.
 */
import { describe, it, expect, vi } from "vitest";
import { detachEditorFromOrg } from "@/lib/editor/task-detach";

interface PostSnapshot {
  id: string;
  editorState: string;
  creativePhase: string;
  editStartedAt: Date | null;
  editDoneAt: Date | null;
  editNetMs: number;
  editBreakCount: number;
  editRevisionCount: number;
  editedByUserId: string | null;
}
interface ClosedBreakRow {
  startedAt: Date;
  endedAt: Date | null;
}

/** The shape of the reset write's `data` (the only fields the tests read). */
interface ResetArgs {
  where: Record<string, unknown>;
  data: {
    creativePhase?: string;
    editorState?: string;
    editStartedAt?: Date | null;
    editedByUserId?: string | null;
    editNetMs?: number;
    editBreakCount?: number;
  };
}
interface BreakCloseArgs {
  where: { scheduledPostId: string; endedAt: null };
  data: { endedAt: Date };
}
interface WriteArgs {
  where: Record<string, unknown>;
  data: Record<string, unknown>;
}

/**
 * A faithful-enough tx: editTask.findMany yields the CLAIMED tasks;
 * lockEditPostRow's `$queryRaw` + scheduledPost.findUnique return the locked
 * snapshot; closeAndSummarizeSessionBreaks' editBreak.updateMany closes the open
 * break and editBreak.findMany returns the CLOSED in-session breaks.
 */
function makeTx(opts: {
  claimed: { id: string; scheduledPostId: string }[];
  post: PostSnapshot;
  closedBreaks: ClosedBreakRow[];
}) {
  const editTaskFindMany = vi.fn(async () => opts.claimed);
  const editTaskUpdateMany = vi.fn(async (_args: WriteArgs) => ({ count: 1 }));
  const scheduledPostFindUnique = vi.fn(async () => opts.post);
  const scheduledPostUpdateMany = vi.fn(async (_args: ResetArgs) => ({ count: 1 }));
  const editBreakUpdateMany = vi.fn(async (_args: BreakCloseArgs) => ({
    count: opts.closedBreaks.length,
  }));
  const editBreakFindMany = vi.fn(async () => opts.closedBreaks);
  const queryRaw = vi.fn(async () => []);
  const tx = {
    editTask: { findMany: editTaskFindMany, updateMany: editTaskUpdateMany },
    scheduledPost: {
      findUnique: scheduledPostFindUnique,
      updateMany: scheduledPostUpdateMany,
    },
    editBreak: { updateMany: editBreakUpdateMany, findMany: editBreakFindMany },
    $queryRaw: queryRaw,
  };
  return {
    tx,
    editTaskUpdateMany,
    scheduledPostUpdateMany,
    editBreakUpdateMany,
    queryRaw,
  };
}

const IN_PROGRESS_POST = (over: Partial<PostSnapshot> = {}): PostSnapshot => ({
  id: "post-A",
  editorState: "IN_PROGRESS",
  creativePhase: "EDITING",
  editStartedAt: new Date("2026-07-01T10:00:00.000Z"),
  editDoneAt: null,
  editNetMs: 0,
  editBreakCount: 0,
  editRevisionCount: 0,
  editedByUserId: "editor-A",
  ...over,
});

const REMOVED_AT = new Date("2026-07-01T10:30:00.000Z"); // 30 min after start
const ONE_BREAK: ClosedBreakRow[] = [
  {
    startedAt: new Date("2026-07-01T10:10:00.000Z"),
    endedAt: new Date("2026-07-01T10:15:00.000Z"), // 5 min
  },
];

describe("detachEditorFromOrg — G4 session accumulation", () => {
  it("credits the departing editor's 30m edit − 5m break = 25m net + 1 break BEFORE clearing the stamps", async () => {
    const { tx, scheduledPostUpdateMany } = makeTx({
      claimed: [{ id: "et-A", scheduledPostId: "post-A" }],
      post: IN_PROGRESS_POST({ editNetMs: 0, editBreakCount: 0 }),
      closedBreaks: ONE_BREAK,
    });

    const summary = await detachEditorFromOrg(
      tx as never,
      "editor-A",
      "org-1",
      REMOVED_AT,
    );

    expect(summary).toEqual({ reopenedTasks: 1, resetPosts: 1, closedBreaks: 1 });

    const reset = scheduledPostUpdateMany.mock.calls[0]![0];
    // 30 min gross − 5 min break = 25 min net, accumulated onto the prior 0.
    expect(reset.data.editNetMs).toBe(25 * 60_000);
    expect(reset.data.editBreakCount).toBe(1);
    // Accumulate, THEN clear — the stamps are nulled in the SAME update.
    expect(reset.data.editStartedAt).toBeNull();
    expect(reset.data.editedByUserId).toBeNull();
    expect(reset.data.editorState).toBe("NOT_STARTED");
    expect(reset.data.creativePhase).toBe("EDITING");
  });

  it("folds ON TOP of prior accumulators — A's 25m is neither lost NOR double-counted", async () => {
    const { tx, scheduledPostUpdateMany } = makeTx({
      claimed: [{ id: "et-A", scheduledPostId: "post-A" }],
      // A prior round already banked 20m + 2 breaks.
      post: IN_PROGRESS_POST({ editNetMs: 20 * 60_000, editBreakCount: 2 }),
      closedBreaks: ONE_BREAK,
    });

    await detachEditorFromOrg(tx as never, "editor-A", "org-1", REMOVED_AT);

    const reset = scheduledPostUpdateMany.mock.calls[0]![0];
    // 20m prior + 25m this session = 45m; 2 prior + 1 = 3. Exactly once each.
    expect(reset.data.editNetMs).toBe(45 * 60_000);
    expect(reset.data.editBreakCount).toBe(3);
  });

  it("a detach with NO active session (editStartedAt null, NOT_STARTED) moves NO accumulator", async () => {
    const { tx, scheduledPostUpdateMany, editTaskUpdateMany } = makeTx({
      claimed: [{ id: "et-A", scheduledPostId: "post-A" }],
      post: IN_PROGRESS_POST({
        editorState: "NOT_STARTED",
        editStartedAt: null,
        editedByUserId: null,
        editNetMs: 7_000,
        editBreakCount: 3,
      }),
      closedBreaks: [],
    });

    const summary = await detachEditorFromOrg(
      tx as never,
      "editor-A",
      "org-1",
      REMOVED_AT,
    );

    // The task is still reopened, but with no owned live session there is nothing
    // to reset and no accumulator to move.
    expect(editTaskUpdateMany).toHaveBeenCalledTimes(1);
    expect(scheduledPostUpdateMany).not.toHaveBeenCalled();
    expect(summary.resetPosts).toBe(0);
  });

  it("a session owned by a DIFFERENT editor is left untouched (no cross-editor accumulation)", async () => {
    const { tx, scheduledPostUpdateMany } = makeTx({
      claimed: [{ id: "et-A", scheduledPostId: "post-A" }],
      // Post is IN_PROGRESS but under editor-B, while we detach editor-A.
      post: IN_PROGRESS_POST({ editedByUserId: "editor-B" }),
      closedBreaks: ONE_BREAK,
    });

    await detachEditorFromOrg(tx as never, "editor-A", "org-1", REMOVED_AT);

    expect(scheduledPostUpdateMany).not.toHaveBeenCalled();
  });

  it("mid-break detach closes the open break and counts it EXACTLY once", async () => {
    const { tx, editBreakUpdateMany, scheduledPostUpdateMany } = makeTx({
      claimed: [{ id: "et-A", scheduledPostId: "post-A" }],
      post: IN_PROGRESS_POST({ editNetMs: 0, editBreakCount: 0 }),
      closedBreaks: ONE_BREAK,
    });

    await detachEditorFromOrg(tx as never, "editor-A", "org-1", REMOVED_AT);

    // The open break is closed to the removal time, exactly once.
    expect(editBreakUpdateMany).toHaveBeenCalledTimes(1);
    const brk = editBreakUpdateMany.mock.calls[0]![0];
    expect(brk.where).toEqual({ scheduledPostId: "post-A", endedAt: null });
    expect(brk.data).toEqual({ endedAt: REMOVED_AT });
    // …and counted a single time into editBreakCount (0 prior + 1).
    expect(scheduledPostUpdateMany.mock.calls[0]![0].data.editBreakCount).toBe(1);
  });

  it("an editor holding NO claimed tasks is a clean no-op (no locks taken)", async () => {
    const { tx, editTaskUpdateMany, queryRaw, scheduledPostUpdateMany } = makeTx({
      claimed: [],
      post: IN_PROGRESS_POST(),
      closedBreaks: [],
    });

    const summary = await detachEditorFromOrg(
      tx as never,
      "editor-idle",
      "org-1",
      REMOVED_AT,
    );

    expect(summary).toEqual({ reopenedTasks: 0, resetPosts: 0, closedBreaks: 0 });
    expect(editTaskUpdateMany).not.toHaveBeenCalled();
    expect(queryRaw).not.toHaveBeenCalled();
    expect(scheduledPostUpdateMany).not.toHaveBeenCalled();
  });
});

describe("detachEditorFromOrg — G5 lock order", () => {
  it("locks EditTask BEFORE ScheduledPost (matches pool-submit's EditTask→ScheduledPost order)", async () => {
    const { tx, editTaskUpdateMany, queryRaw } = makeTx({
      claimed: [{ id: "et-A", scheduledPostId: "post-A" }],
      post: IN_PROGRESS_POST(),
      closedBreaks: ONE_BREAK,
    });

    await detachEditorFromOrg(tx as never, "editor-A", "org-1", REMOVED_AT);

    expect(editTaskUpdateMany).toHaveBeenCalled();
    expect(queryRaw).toHaveBeenCalled();
    // The EditTask reopen (row lock) is acquired BEFORE the ScheduledPost FOR
    // UPDATE — the inverted ScheduledPost→EditTask order that could deadlock
    // against pool-submit is eliminated.
    expect(editTaskUpdateMany.mock.invocationCallOrder[0]!).toBeLessThan(
      queryRaw.mock.invocationCallOrder[0]!,
    );
  });
});
