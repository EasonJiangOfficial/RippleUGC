/**
 * cleanupCreatorPoolTasks — the shared org-move / removal pool teardown
 * (round-b S1 a/b + A2). Faithful in-memory emulation of the `where` operators
 * used (creatorUserId + status equality, and brandId as EITHER a concrete id OR
 * `{ not: keepId }`), so a wrong scope (e.g. voiding another org's task, or
 * touching a SUBMITTED row) FAILS the assertions.
 */
import { describe, it, expect, vi } from "vitest";

// Provide the status constants without dragging pool.ts's transitive graph.
vi.mock("@/lib/editor/pool", () => ({
  EDIT_TASK_STATUS: { AVAILABLE: "AVAILABLE", CLAIMED: "CLAIMED", SUBMITTED: "SUBMITTED", DONE: "DONE" },
  NOT_STARTED: "NOT_STARTED",
}));

import { cleanupCreatorPoolTasks } from "@/lib/editor/pool-org-cleanup";

interface Task {
  id: string;
  creatorUserId: string;
  brandId: string | null;
  status: "AVAILABLE" | "CLAIMED" | "SUBMITTED" | "DONE";
  scheduledPostId: string;
}
interface Post {
  id: string;
  editorState: string;
  editStartedAt: Date | null;
  editedByUserId: string | null;
}

function brandMatches(rowBrand: string | null, cond: unknown): boolean {
  if (cond === undefined) return true;
  if (cond !== null && typeof cond === "object" && "not" in (cond as Record<string, unknown>)) {
    const not = (cond as { not: string | null }).not;
    return rowBrand !== not; // Prisma `not` is null-inclusive; string-eq is enough here
  }
  return rowBrand === cond;
}
function taskMatches(t: Task, where: Record<string, unknown>): boolean {
  if (where.creatorUserId !== undefined && t.creatorUserId !== where.creatorUserId) return false;
  if (where.status !== undefined && t.status !== where.status) return false;
  if (!brandMatches(t.brandId, where.brandId)) return false;
  return true;
}

function makeTx(tasks: Task[], posts: Post[]) {
  return {
    tasks,
    posts,
    editTask: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        tasks.filter((t) => taskMatches(t, where)).map((t) => ({ id: t.id, scheduledPostId: t.scheduledPostId })),
      ),
      updateMany: vi.fn(async ({ where, data }: { where: { id: { in: string[] } }; data: Partial<Task> }) => {
        let count = 0;
        for (const t of tasks) {
          if (where.id.in.includes(t.id)) {
            Object.assign(t, data);
            count += 1;
          }
        }
        return { count };
      }),
      deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const before = tasks.length;
        for (let i = tasks.length - 1; i >= 0; i -= 1) {
          if (taskMatches(tasks[i], where)) tasks.splice(i, 1);
        }
        return { count: before - tasks.length };
      }),
    },
    scheduledPost: {
      updateMany: vi.fn(async ({ where, data }: { where: { id: { in: string[] } }; data: Partial<Post> }) => {
        let count = 0;
        for (const p of posts) {
          if (where.id.in.includes(p.id)) {
            Object.assign(p, data);
            count += 1;
          }
        }
        return { count };
      }),
    },
  };
}

const CREATOR = "creator-1";
function post(id: string): Post {
  return { id, editorState: "IN_PROGRESS", editStartedAt: new Date(), editedByUserId: "old-editor" };
}

describe("cleanupCreatorPoolTasks — concrete brandId (removal: only THIS org)", () => {
  it("voids the CLAIMED task (→ DONE) + resets its post, deletes AVAILABLE, leaves SUBMITTED/DONE and OTHER orgs", async () => {
    const tasks: Task[] = [
      { id: "t_avail", creatorUserId: CREATOR, brandId: "org-A", status: "AVAILABLE", scheduledPostId: "p1" },
      { id: "t_claimed", creatorUserId: CREATOR, brandId: "org-A", status: "CLAIMED", scheduledPostId: "p2" },
      { id: "t_submitted", creatorUserId: CREATOR, brandId: "org-A", status: "SUBMITTED", scheduledPostId: "p3" },
      { id: "t_done", creatorUserId: CREATOR, brandId: "org-A", status: "DONE", scheduledPostId: "p4" },
      { id: "t_otherorg", creatorUserId: CREATOR, brandId: "org-B", status: "AVAILABLE", scheduledPostId: "p5" },
    ];
    const posts = [post("p2")];
    const tx = makeTx(tasks, posts);

    const res = await cleanupCreatorPoolTasks(tx as never, { creatorUserId: CREATOR, brandId: "org-A" });

    expect(res).toEqual({ deletedAvailable: 1, voidedClaimed: 1 });
    // CLAIMED voided to DONE (still present as an accountability record).
    expect(tasks.find((t) => t.id === "t_claimed")!.status).toBe("DONE");
    // Its post is reset so a new org can re-enter it.
    expect(posts[0]).toEqual({ id: "p2", editorState: "NOT_STARTED", editStartedAt: null, editedByUserId: null });
    // AVAILABLE org-A deleted; SUBMITTED/DONE/other-org preserved.
    expect(tasks.map((t) => t.id).sort()).toEqual(["t_claimed", "t_done", "t_otherorg", "t_submitted"]);
  });

  it("no CLAIMED tasks → no void updateMany and no post reset (delete still runs)", async () => {
    const tasks: Task[] = [
      { id: "t_avail", creatorUserId: CREATOR, brandId: "org-A", status: "AVAILABLE", scheduledPostId: "p1" },
    ];
    const tx = makeTx(tasks, []);
    const res = await cleanupCreatorPoolTasks(tx as never, { creatorUserId: CREATOR, brandId: "org-A" });
    expect(tx.editTask.updateMany).not.toHaveBeenCalled();
    expect(tx.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(res).toEqual({ deletedAvailable: 1, voidedClaimed: 0 });
    expect(tasks).toHaveLength(0);
  });
});

describe("cleanupCreatorPoolTasks — { not: keepId } (org move: everything but the new org)", () => {
  it("cleans OLD-org + null-brand tasks but KEEPS the new org's task", async () => {
    const tasks: Task[] = [
      { id: "t_old", creatorUserId: CREATOR, brandId: "org-OLD", status: "AVAILABLE", scheduledPostId: "p1" },
      { id: "t_new", creatorUserId: CREATOR, brandId: "org-NEW", status: "AVAILABLE", scheduledPostId: "p2" },
      { id: "t_null", creatorUserId: CREATOR, brandId: null, status: "AVAILABLE", scheduledPostId: "p3" },
    ];
    const tx = makeTx(tasks, []);
    const res = await cleanupCreatorPoolTasks(tx as never, {
      creatorUserId: CREATOR,
      brandId: { not: "org-NEW" },
    });
    // The new org's task survives; the old + null ones are gone.
    expect(tasks.map((t) => t.id)).toEqual(["t_new"]);
    expect(res.deletedAvailable).toBe(2);
  });
});
