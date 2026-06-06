/**
 * Tests for four hardening fixes in worker/index.ts. The worker module itself
 * constructs BullMQ Workers and runs startup IIFEs on import, so — following
 * the existing worker-guards.test.ts convention — we mirror each fix's logic in
 * isolated pure functions / mocked-Prisma assertions rather than importing the
 * module. Prisma and Redis are never touched live.
 *
 * Fixes covered:
 *  1. [HIGH]  Drive dedup query scoped to the importing user/folder.
 *  2. [HIGH]  Boot-time stale-session cleanup must not force-fail in-flight
 *             sessions owned by another replica/service.
 *  3. [MEDIUM] Terminal post statuses become an idempotent early-return instead
 *             of throwing a precondition.
 *  4. [MEDIUM] Post-post warmup block is wrapped in try/catch so a transient
 *             throw never fails an already-finalized publish job.
 */
import { describe, it, expect, vi } from "vitest";

// ─── Fix 1: Drive dedup scoped to the folder's user ─────────────────────────
//
// Mirrors the where-clause the worker now builds for the dedup read. The bug
// was a GLOBAL query (no userId) that let one user's import permanently mask a
// shared Drive file for every other user.

function buildDedupWhere(driveFileIds: string[], folderUserId: string) {
  return { driveFileId: { in: driveFileIds }, userId: folderUserId };
}

describe("Drive dedup query — scoped to importing user", () => {
  it("includes the folder's userId in the where clause", () => {
    const where = buildDedupWhere(["fileA", "fileB"], "user-1");
    expect(where.userId).toBe("user-1");
    expect(where.driveFileId.in).toEqual(["fileA", "fileB"]);
  });

  it("user B is NOT blocked by user A's import of the same shared file", () => {
    // Simulate the Video table: user A already imported fileX.
    const videoRows = [
      { driveFileId: "fileX", userId: "user-A" },
    ];

    // The query the worker runs for user B's folder poll.
    const whereForB = buildDedupWhere(["fileX"], "user-B");
    const matchedForB = videoRows.filter(
      (v) =>
        whereForB.driveFileId.in.includes(v.driveFileId) &&
        v.userId === whereForB.userId,
    );

    const importedSetForB = new Set(matchedForB.map((v) => v.driveFileId));
    // fileX must NOT be in B's imported set — B has never imported it.
    expect(importedSetForB.has("fileX")).toBe(false);
  });

  it("a GLOBAL query (the old bug) WOULD have blocked user B — regression guard", () => {
    const videoRows = [{ driveFileId: "fileX", userId: "user-A" }];
    // Old, buggy query: no userId filter.
    const matchedGlobal = videoRows.filter((v) =>
      ["fileX"].includes(v.driveFileId),
    );
    const importedSetGlobal = new Set(matchedGlobal.map((v) => v.driveFileId));
    // Proves the old behavior was wrong (would have skipped fileX for B).
    expect(importedSetGlobal.has("fileX")).toBe(true);
  });

  it("the same user is still deduped (re-poll does not re-import)", () => {
    const videoRows = [{ driveFileId: "fileX", userId: "user-A" }];
    const whereForA = buildDedupWhere(["fileX"], "user-A");
    const matched = videoRows.filter(
      (v) =>
        whereForA.driveFileId.in.includes(v.driveFileId) &&
        v.userId === whereForA.userId,
    );
    const importedSet = new Set(matched.map((v) => v.driveFileId));
    expect(importedSet.has("fileX")).toBe(true);
  });
});

// ─── Fix 2: Boot-time stale-session sweep scoped by updatedAt ────────────────
//
// The sweep must only reap RUNNING/PENDING sessions whose updatedAt is older
// than the max plausible session runtime (15 min). A session touched seconds
// ago may be actively running on the SEPARATE warmup service / the publish
// worker's await loop and must be left alone.

const STALE_SESSION_MAX_RUNTIME_MS = 15 * 60 * 1000;

function buildStaleSweepWhere(now: number) {
  return {
    status: { in: ["RUNNING", "PENDING"] as const },
    updatedAt: { lt: new Date(now - STALE_SESSION_MAX_RUNTIME_MS) },
  };
}

function sessionMatchesSweep(
  session: { status: string; updatedAt: Date },
  where: ReturnType<typeof buildStaleSweepWhere>,
): boolean {
  return (
    (where.status.in as readonly string[]).includes(session.status) &&
    session.updatedAt.getTime() < where.updatedAt.lt.getTime()
  );
}

describe("Boot-time stale-session sweep — does not touch in-flight sessions", () => {
  const NOW = new Date("2026-06-05T12:00:00.000Z").getTime();
  const where = buildStaleSweepWhere(NOW);

  it("a session updated 1 minute ago is NOT swept (likely in-flight on another service)", () => {
    const fresh = { status: "RUNNING", updatedAt: new Date(NOW - 60 * 1000) };
    expect(sessionMatchesSweep(fresh, where)).toBe(false);
  });

  it("a PENDING session created seconds ago by the publish worker is NOT swept", () => {
    const justCreated = {
      status: "PENDING",
      updatedAt: new Date(NOW - 5 * 1000),
    };
    expect(sessionMatchesSweep(justCreated, where)).toBe(false);
  });

  it("a session not touched for 20 minutes IS swept (genuinely stale)", () => {
    const stale = {
      status: "RUNNING",
      updatedAt: new Date(NOW - 20 * 60 * 1000),
    };
    expect(sessionMatchesSweep(stale, where)).toBe(true);
  });

  it("a COMPLETED session is never swept regardless of age", () => {
    const old = {
      status: "COMPLETED",
      updatedAt: new Date(NOW - 60 * 60 * 1000),
    };
    expect(sessionMatchesSweep(old, where)).toBe(false);
  });

  it("the where clause always carries an updatedAt upper bound (regression guard)", () => {
    // The old bug had NO updatedAt filter — every RUNNING/PENDING row matched.
    expect(where.updatedAt).toBeDefined();
    expect(where.updatedAt.lt.getTime()).toBe(
      NOW - STALE_SESSION_MAX_RUNTIME_MS,
    );
  });
});

// ─── Fix 3: Terminal-status idempotent early-return ─────────────────────────
//
// Mirrors the new guard that runs AFTER the stale-job check (publishJobId ===
// job.id is already established) and BEFORE the precondition. Terminal statuses
// short-circuit cleanly instead of throwing.

type PostStatus =
  | "SCHEDULED"
  | "PUBLISHING"
  | "CANCELLED"
  | "REJECTED"
  | "PUBLISHED"
  | "PARTIALLY_PUBLISHED"
  | "FAILED";

function isTerminalEarlyReturn(status: PostStatus): boolean {
  return (
    status === "PUBLISHED" ||
    status === "PARTIALLY_PUBLISHED" ||
    status === "FAILED"
  );
}

describe("Terminal-status idempotent early-return", () => {
  it("PUBLISHED short-circuits (no throw) on stalled re-delivery", () => {
    expect(isTerminalEarlyReturn("PUBLISHED")).toBe(true);
  });

  it("PARTIALLY_PUBLISHED short-circuits", () => {
    expect(isTerminalEarlyReturn("PARTIALLY_PUBLISHED")).toBe(true);
  });

  it("FAILED short-circuits", () => {
    expect(isTerminalEarlyReturn("FAILED")).toBe(true);
  });

  it("SCHEDULED proceeds to the normal publish flow", () => {
    expect(isTerminalEarlyReturn("SCHEDULED")).toBe(false);
  });

  it("PUBLISHING proceeds (in-progress / re-claim)", () => {
    expect(isTerminalEarlyReturn("PUBLISHING")).toBe(false);
  });

  it("CANCELLED / REJECTED are NOT early-returned here (handled by their own guards)", () => {
    expect(isTerminalEarlyReturn("CANCELLED")).toBe(false);
    expect(isTerminalEarlyReturn("REJECTED")).toBe(false);
  });

  it("terminal statuses no longer reach the precondition that would throw", () => {
    // The precondition only accepts these four; the terminal statuses below
    // would have thrown PreconditionError before the fix.
    const preconditionAccepts = (s: PostStatus) =>
      s === "SCHEDULED" ||
      s === "PUBLISHING" ||
      s === "CANCELLED" ||
      s === "REJECTED";
    for (const terminal of [
      "PUBLISHED",
      "PARTIALLY_PUBLISHED",
      "FAILED",
    ] as const) {
      // Confirms each terminal status would have failed the precondition...
      expect(preconditionAccepts(terminal)).toBe(false);
      // ...and is now intercepted by the early-return first.
      expect(isTerminalEarlyReturn(terminal)).toBe(true);
    }
  });
});

// ─── Fix 4: Post-post warmup wrapped in try/catch ────────────────────────────
//
// Models the new try/catch: a transient throw inside the warmup-enqueue block
// must be swallowed (logged) so the already-finalized publish job is NOT failed
// and never triggers a BullMQ retry / false PUBLISH_FAILED alert.

async function runPostPostWarmup(
  enqueue: () => Promise<void>,
  logError: (e: unknown) => void,
): Promise<"ok" | "swallowed"> {
  try {
    await enqueue();
    return "ok";
  } catch (e) {
    // Best-effort: never let a warmup-enqueue failure fail an already
    // published post.
    logError(e);
    return "swallowed";
  }
}

describe("Post-post warmup is best-effort (try/catch)", () => {
  it("a transient enqueue error is swallowed, not propagated", async () => {
    const logError = vi.fn();
    const result = await runPostPostWarmup(async () => {
      throw new Error("transient DB error in engagementSession.create");
    }, logError);
    expect(result).toBe("swallowed");
    expect(logError).toHaveBeenCalledOnce();
  });

  it("does not reject — the publish job result is never poisoned", async () => {
    const logError = vi.fn();
    // If the throw escaped, this await would reject and fail the test.
    await expect(
      runPostPostWarmup(async () => {
        throw new Error("Redis unavailable");
      }, logError),
    ).resolves.toBe("swallowed");
  });

  it("a successful enqueue returns ok and logs nothing", async () => {
    const logError = vi.fn();
    const result = await runPostPostWarmup(async () => {
      /* enqueue succeeds */
    }, logError);
    expect(result).toBe("ok");
    expect(logError).not.toHaveBeenCalled();
  });
});
