/**
 * lib/drive/__tests__/ready-attach.test.ts — Inc 8 ATTACH-ATOMIC suite.
 *
 * Adversarial coverage of `importUltraReadyFile` / `attachReadyVideoToScriptRow`
 * (lib/drive/ready-attach.ts) against a STATEFUL prisma mock:
 *
 *   - the outer prisma client exposes ONLY reads (+$transaction) — any write
 *     issued outside the transaction is a TypeError → test failure;
 *   - $transaction snapshots the in-memory DB and RESTORES it when the
 *     callback throws, modeling a real rollback, so "nothing partially
 *     written" is asserted on actual row state, not on spy call-counts;
 *   - a race hook lets a rival writer fill the row BETWEEN the candidate
 *     read and the CAS, proving the compare-and-set guard.
 *
 * RAIL B9 is asserted in afterEach for EVERY test: the queue mock is never
 * touched and no update payload ever carries scheduledAt / publishJobId.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => {
  interface PostRow {
    id: string;
    userId: string;
    campaignId: string | null;
    videoId: string | null;
    status: string;
    creativePhase: string;
    editorState: string;
    editStartedAt: Date | null;
    editDoneAt: Date | null;
    editNetMs: number;
    editBreakCount: number;
    editRevisionCount: number;
    filledFromDriveAt: Date | null;
    hashtags: string | null;
    description: string | null;
    scheduledAt: Date | null;
    publishJobId: string | null;
    ultraScriptDroppedAt: Date | null;
  }
  interface TargetRow {
    scheduledPostId: string;
    status: string;
    [k: string]: unknown;
  }
  interface TaskRow {
    scheduledPostId: string;
    status: string;
    submittedAt: Date | null;
  }
  interface BreakRow {
    scheduledPostId: string;
    startedAt: Date;
    endedAt: Date | null;
  }
  const state = {
    posts: [] as PostRow[],
    targets: [] as TargetRow[],
    editTasks: [] as TaskRow[],
    breaks: [] as BreakRow[],
  };
  const calls = {
    txCount: 0,
    opLog: [] as string[],
    updateDatas: [] as Array<Record<string, unknown>>,
  };
  const hooks = { afterFindMany: null as null | (() => void) };

  const applyPostUpdateMany = (args: {
    where: {
      id: string;
      videoId?: string | null;
      status?: { in: string[] };
      creativePhase?: string;
      editorState?: string;
      OR?: Array<{ creativePhase?: string; editorState?: string }>;
    };
    data: Record<string, unknown>;
  }) => {
    calls.opLog.push("scheduledPost.updateMany");
    calls.updateDatas.push(args.data);
    const matches = state.posts.filter(
      (p) =>
        p.id === args.where.id &&
        (!("videoId" in args.where) || p.videoId === args.where.videoId) &&
        (!args.where.status || args.where.status.in.includes(p.status)) &&
        (args.where.creativePhase === undefined ||
          p.creativePhase === args.where.creativePhase) &&
        (args.where.editorState === undefined ||
          p.editorState === args.where.editorState) &&
        // Honor the re-gate #2 phase-whitelist OR: the row must match at
        // least one (creativePhase, editorState) branch.
        (!args.where.OR ||
          args.where.OR.some(
            (branch) =>
              (branch.creativePhase === undefined ||
                p.creativePhase === branch.creativePhase) &&
              (branch.editorState === undefined ||
                p.editorState === branch.editorState),
          )),
    );
    for (const p of matches) Object.assign(p, args.data);
    return Promise.resolve({ count: matches.length });
  };

  const txClient = {
    // F1/F3: lockEditPostRow = SELECT … FOR UPDATE ($queryRaw) + a re-read
    // (findUnique). Both are the LOCK/READ layer, NOT mutations — they are
    // deliberately kept OUT of opLog, which tracks the WRITE sequence so the
    // "CAS is the first scheduledPost write" invariant stays assertable.
    $queryRaw: (..._a: unknown[]) => Promise.resolve([] as unknown[]),
    scheduledPost: {
      findUnique: (args: { where: { id: string } }) =>
        Promise.resolve(
          state.posts.find((p) => p.id === args.where.id) ?? null,
        ),
      updateMany: applyPostUpdateMany,
    },
    editBreak: {
      // Read (no opLog): both open + closed breaks in the session window, so
      // summarizeAttachSessionBreaks can treat an open break as closing at now.
      findMany: (args: {
        where: { scheduledPostId: string; startedAt?: { gte: Date } };
      }) => {
        const gte = args.where.startedAt?.gte;
        return Promise.resolve(
          state.breaks.filter(
            (b) =>
              b.scheduledPostId === args.where.scheduledPostId &&
              (gte == null || b.startedAt.getTime() >= gte.getTime()),
          ),
        );
      },
      // Write (opLog): close any open break AFTER the CAS (persist the counted
      // break / repair a legacy orphan on an already-DONE row).
      updateMany: (args: {
        where: { scheduledPostId: string; endedAt: null };
        data: { endedAt: Date };
      }) => {
        calls.opLog.push("editBreak.updateMany");
        const open = state.breaks.filter(
          (b) =>
            b.scheduledPostId === args.where.scheduledPostId &&
            b.endedAt === null,
        );
        for (const b of open) b.endedAt = args.data.endedAt;
        return Promise.resolve({ count: open.length });
      },
    },
    postTarget: {
      count: (args: { where: { scheduledPostId: string } }) => {
        calls.opLog.push("postTarget.count");
        return Promise.resolve(
          state.targets.filter(
            (t) => t.scheduledPostId === args.where.scheduledPostId,
          ).length,
        );
      },
      updateMany: (args: {
        where: { scheduledPostId: string };
        data: Record<string, unknown>;
      }) => {
        calls.opLog.push("postTarget.updateMany");
        calls.updateDatas.push(args.data);
        const matches = state.targets.filter(
          (t) => t.scheduledPostId === args.where.scheduledPostId,
        );
        for (const t of matches) Object.assign(t, args.data);
        return Promise.resolve({ count: matches.length });
      },
      createMany: (args: { data: TargetRow[] }) => {
        calls.opLog.push("postTarget.createMany");
        state.targets.push(...args.data.map((d) => ({ ...d })));
        return Promise.resolve({ count: args.data.length });
      },
    },
    editTask: {
      updateMany: (args: {
        where: { scheduledPostId: string; status: { in: string[] } };
        data: Record<string, unknown>;
      }) => {
        calls.opLog.push("editTask.updateMany");
        calls.updateDatas.push(args.data);
        const matches = state.editTasks.filter(
          (t) =>
            t.scheduledPostId === args.where.scheduledPostId &&
            args.where.status.in.includes(t.status),
        );
        for (const t of matches) Object.assign(t, args.data);
        return Promise.resolve({ count: matches.length });
      },
    },
  };

  // Outer client: reads only. Writes outside $transaction → TypeError.
  const prisma = {
    scheduledPost: {
      findMany: (args: {
        where: {
          userId: string;
          id: { startsWith: string };
          ultraScriptDroppedAt: { not: null };
        };
        take: number;
      }) => {
        const rows = state.posts
          .filter(
            (p) =>
              p.userId === args.where.userId &&
              p.id.startsWith(args.where.id.startsWith) &&
              p.ultraScriptDroppedAt !== null,
          )
          .slice(0, args.take)
          .map((p) => ({
            id: p.id,
            campaignId: p.campaignId,
            videoId: p.videoId,
            status: p.status,
            creativePhase: p.creativePhase,
            editorState: p.editorState,
            hashtags: p.hashtags,
            description: p.description,
          }));
        hooks.afterFindMany?.();
        return Promise.resolve(rows);
      },
    },
    vaAssignment: {
      findUnique: vi.fn(async () => ({ vaUserId: "va-user-1" })),
    },
    $transaction: async (fn: (tx: typeof txClient) => Promise<unknown>) => {
      calls.txCount += 1;
      const snapshot = structuredClone(state);
      try {
        return await fn(txClient);
      } catch (err) {
        state.posts = snapshot.posts; // rollback
        state.targets = snapshot.targets;
        state.editTasks = snapshot.editTasks;
        state.breaks = snapshot.breaks;
        throw err;
      }
    },
  };

  return {
    state,
    calls,
    hooks,
    prisma,
    recordAlert: vi.fn(async (..._a: unknown[]) => {}),
    createNotification: vi.fn(async (..._a: unknown[]) => {}),
    syncReviewLinkForPostSafe: vi.fn(async (..._a: unknown[]) => {}),
    postQueueAdd: vi.fn((..._a: unknown[]) => undefined),
    enqueuePostReminder: vi.fn((..._a: unknown[]) => undefined),
    reset() {
      state.posts = [];
      state.targets = [];
      state.editTasks = [];
      state.breaks = [];
      calls.txCount = 0;
      calls.opLog = [];
      calls.updateDatas = [];
      hooks.afterFindMany = null;
    },
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => h.postQueueAdd(...a) },
  enqueuePostReminder: (...a: unknown[]) => h.enqueuePostReminder(...a),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => h.recordAlert(...a),
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => h.createNotification(...a),
}));
// Auto-mint is exercised on its own against a stateful mock in
// lib/review-link/__tests__/auto-mint.test.ts. Here we only assert the WIRING:
// that a Drive attach reaches it, and that a HOLD does not.
vi.mock("@/lib/review-link/auto-mint", () => ({
  syncReviewLinkForPostSafe: (...a: unknown[]) =>
    h.syncReviewLinkForPostSafe(...a),
}));

import {
  importUltraReadyFile,
  attachReadyVideoToScriptRow,
} from "@/lib/drive/ready-attach";

const NOW = new Date("2026-07-08T14:00:00Z");
const PLANNED_AT = new Date("2026-07-09T17:00:00Z");
const ROW_ID = "ab12cdw9k2xp";

function seedRow(overrides: Partial<(typeof h.state.posts)[number]> = {}) {
  h.state.posts.push({
    id: ROW_ID,
    userId: "creator-1",
    campaignId: "camp-1",
    videoId: null,
    status: "SCHEDULED",
    creativePhase: "EDITING",
    editorState: "IN_PROGRESS",
    editStartedAt: null,
    editDoneAt: null,
    editNetMs: 0,
    editBreakCount: 0,
    editRevisionCount: 0,
    filledFromDriveAt: null,
    hashtags: null,
    description: "script caption — day 3 hook",
    scheduledAt: PLANNED_AT,
    publishJobId: null,
    ultraScriptDroppedAt: new Date("2026-07-07T09:00:00Z"),
    ...overrides,
  });
}

function seedTask(status: string, submittedAt: Date | null = null) {
  h.state.editTasks.push({ scheduledPostId: ROW_ID, status, submittedAt });
}

function seedBreak(startedAt: Date, endedAt: Date | null = null) {
  h.state.breaks.push({ scheduledPostId: ROW_ID, startedAt, endedAt });
}

// A seed smuggling status:"SCHEDULED" — the attach MUST force PENDING_APPROVAL.
const SEEDS = [
  {
    connectedAccountId: "acct-tiktok-1",
    status: "SCHEDULED",
    tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
  },
] as never[];

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    videoId: "vid-new",
    fileName: "RUGC-AB12CD final cut v3.mp4",
    folderId: "folder-1",
    creatorUserId: "creator-1",
    campaignId: "camp-1",
    campaignDefaultHashtags: "#brand #ugc",
    targetSeeds: SEEDS,
    now: NOW,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.reset();
  h.prisma.vaAssignment.findUnique.mockResolvedValue({ vaUserId: "va-user-1" });
});

// RAIL B9 — asserted after EVERY test: no publish job, no scheduling writes.
afterEach(() => {
  expect(h.postQueueAdd).not.toHaveBeenCalled();
  expect(h.enqueuePostReminder).not.toHaveBeenCalled();
  for (const data of h.calls.updateDatas) {
    expect(Object.keys(data)).not.toContain("scheduledAt");
    expect(Object.keys(data)).not.toContain("publishJobId");
  }
});

describe("importUltraReadyFile — happy path", () => {
  it("attaches in ONE tx: videoId + PENDING_APPROVAL + FEEDBACK + DONE, forced targets, EditTask SUBMITTED", async () => {
    seedRow();
    seedTask("CLAIMED");

    const result = await importUltraReadyFile(baseInput());
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });

    const row = h.state.posts[0];
    expect(row.videoId).toBe("vid-new");
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(row.creativePhase).toBe("FEEDBACK");
    expect(row.editorState).toBe("DONE");
    expect(row.editDoneAt).toEqual(NOW);
    expect(row.filledFromDriveAt).toEqual(NOW);
    // hashtags resolved: row null → campaign defaults (REAL resolveFillHashtags)
    expect(row.hashtags).toBe("#brand #ugc");
    // rail B9: planned time untouched, no publish job minted
    expect(row.scheduledAt).toEqual(PLANNED_AT);
    expect(row.publishJobId).toBeNull();

    // targets seeded, status FORCED to PENDING_APPROVAL despite seed saying SCHEDULED
    expect(h.state.targets).toEqual([
      {
        connectedAccountId: "acct-tiktok-1",
        tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
        scheduledPostId: ROW_ID,
        status: "PENDING_APPROVAL",
      },
    ]);

    // EditTask flipped CLAIMED → SUBMITTED at now
    expect(h.state.editTasks).toEqual([
      { scheduledPostId: ROW_ID, status: "SUBMITTED", submittedAt: NOW },
    ]);

    // ONE transaction, CAS is STILL the first write; the F3 break-close follows
    // it (persisting the counted break), then targets + the EditTask flip.
    expect(h.calls.txCount).toBe(1);
    expect(h.calls.opLog).toEqual([
      "scheduledPost.updateMany",
      "editBreak.updateMany",
      "postTarget.count",
      "postTarget.createMany",
      "editTask.updateMany",
    ]);

    // no hold recorded on success
    expect(h.recordAlert).not.toHaveBeenCalled();
    expect(h.createNotification).not.toHaveBeenCalled();
  });

  it("keeps the row's own hashtags when present (campaign default NOT stamped)", async () => {
    seedRow({ hashtags: "#rowtag" });
    seedTask("CLAIMED");
    await importUltraReadyFile(baseInput());
    expect(h.state.posts[0].hashtags).toBe("#rowtag");
  });

  it("EditTask already SUBMITTED / DONE is never re-stamped (idempotent flip)", async () => {
    const earlier = new Date("2026-07-08T10:00:00Z");
    seedRow();
    seedTask("SUBMITTED", earlier);
    const result = await importUltraReadyFile(baseInput());
    expect(result.outcome).toBe("attached");
    // submittedAt preserved — updateMany's status-in guard matched 0 rows
    expect(h.state.editTasks[0]).toEqual({
      scheduledPostId: ROW_ID,
      status: "SUBMITTED",
      submittedAt: earlier,
    });

    // DONE variant
    h.reset();
    seedRow();
    seedTask("DONE", earlier);
    const r2 = await importUltraReadyFile(baseInput({ videoId: "vid-2" }));
    expect(r2.outcome).toBe("attached");
    expect(h.state.editTasks[0].status).toBe("DONE");
  });

  it("SUBMIT-BEFORE-POLL: row already FEEDBACK/DONE (videoless) + EditTask SUBMITTED → attaches, task untouched", async () => {
    // Inc 6b: the editor uploaded to READY then clicked Done BEFORE the 2-min
    // poll — pool-submit drove the row to FEEDBACK/DONE (no video) and flipped
    // the task SUBMITTED. The import must complete the delivery, not hold it.
    const submittedAt = new Date("2026-07-08T13:30:00Z");
    seedRow({ creativePhase: "FEEDBACK", editorState: "DONE" });
    seedTask("SUBMITTED", submittedAt);

    const result = await importUltraReadyFile(baseInput());
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });

    const row = h.state.posts[0];
    expect(row.videoId).toBe("vid-new");
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(row.creativePhase).toBe("FEEDBACK");
    expect(row.editorState).toBe("DONE");
    expect(row.publishJobId).toBeNull(); // rail B9
    // The SUBMITTED task is a no-op for the idempotent flip — not an error,
    // and the editor's original submittedAt survives.
    expect(h.state.editTasks[0]).toEqual({
      scheduledPostId: ROW_ID,
      status: "SUBMITTED",
      submittedAt,
    });
    expect(h.recordAlert).not.toHaveBeenCalled();
  });

  it("a row that already has targets gets them ALIGNED, never duplicated", async () => {
    seedRow();
    seedTask("CLAIMED");
    h.state.targets.push({
      scheduledPostId: ROW_ID,
      status: "SCHEDULED",
      connectedAccountId: "acct-old",
    });
    const result = await importUltraReadyFile(baseInput());
    expect(result.outcome).toBe("attached");
    expect(h.state.targets).toHaveLength(1);
    expect(h.state.targets[0].status).toBe("PENDING_APPROVAL");
    expect(h.calls.opLog).not.toContain("postTarget.createMany");
  });
});

describe("attach-conflict — concurrent fill between candidate read and CAS", () => {
  it("CAS count 0 → held, rival's videoId NOT overwritten, nothing else written", async () => {
    seedRow();
    seedTask("CLAIMED");
    // rival attaches AFTER the candidate read returned a stale videoId:null row
    h.hooks.afterFindMany = () => {
      h.state.posts[0].videoId = "vid-rival";
      h.state.posts[0].status = "PENDING_APPROVAL";
    };

    const result = await importUltraReadyFile(baseInput());
    expect(result).toEqual({ outcome: "held", reason: "attach-conflict" });

    // the rival's attach survives untouched — never double-attach/overwrite
    expect(h.state.posts[0].videoId).toBe("vid-rival");
    expect(h.state.targets).toHaveLength(0);
    expect(h.state.editTasks[0].status).toBe("CLAIMED");
    // tx aborted right after the CAS — no partial writes attempted
    expect(h.calls.opLog).toEqual(["scheduledPost.updateMany"]);

    // hold recorded: WARN SystemAlert on the video + VA notification
    expect(h.recordAlert).toHaveBeenCalledTimes(1);
    expect(h.recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "WARN",
        source: "worker/drive-watch",
        code: "DRIVE_READY_UNMATCHED_IMPORT",
        entityType: "video",
        entityId: "vid-new",
        context: expect.objectContaining({ reason: "attach-conflict" }),
      }),
    );
    expect(h.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "va-user-1",
        dedupeKey: "drive-ready-unmatched:vid-new",
      }),
    );
  });

  // Re-gate #2 REWROTE the round-1 test here: it asserted that a pool-submit
  // drift to FEEDBACK/DONE between match-read and CAS must attach-conflict.
  // That pinned a FALSE hold — FEEDBACK/DONE videoless is a legitimate awaiting
  // state (submit-before-poll) and holding it stranded the delivery (the dedupe
  // marker blocks retries). The OR-form CAS attaches through BENIGN transitions
  // and only holds when the row leaves the whitelist / gains a video.
  it("BENIGN race: pool-submit drives EDITING→FEEDBACK/DONE (videoless) between read and CAS → attach still SUCCEEDS", async () => {
    seedRow(); // matcher observes EDITING/IN_PROGRESS
    seedTask("SUBMITTED", new Date("2026-07-08T13:00:00Z")); // submit also flipped the task
    h.hooks.afterFindMany = () => {
      h.state.posts[0].creativePhase = "FEEDBACK";
      h.state.posts[0].editorState = "DONE";
    };

    const result = await importUltraReadyFile(baseInput());
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });
    expect(h.state.posts[0].videoId).toBe("vid-new");
    expect(h.state.posts[0].status).toBe("PENDING_APPROVAL");
    expect(h.state.posts[0].creativePhase).toBe("FEEDBACK");
    expect(h.state.posts[0].editorState).toBe("DONE");
    // Task already SUBMITTED → the guarded flip no-ops, submittedAt preserved.
    expect(h.state.editTasks[0]).toEqual({
      scheduledPostId: ROW_ID,
      status: "SUBMITTED",
      submittedAt: new Date("2026-07-08T13:00:00Z"),
    });
    expect(h.recordAlert).not.toHaveBeenCalled();
  });

  it("BENIGN race: pool-accept drives NOT_STARTED→EDITING/IN_PROGRESS between read and CAS → attach still SUCCEEDS", async () => {
    seedRow({ creativePhase: "NOT_STARTED", editorState: "NOT_STARTED" });
    seedTask("AVAILABLE");
    h.hooks.afterFindMany = () => {
      h.state.posts[0].creativePhase = "EDITING";
      h.state.posts[0].editorState = "IN_PROGRESS";
    };

    const result = await importUltraReadyFile(baseInput());
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });
    expect(h.state.posts[0].videoId).toBe("vid-new");
    expect(h.state.posts[0].creativePhase).toBe("FEEDBACK");
    expect(h.state.posts[0].editorState).toBe("DONE");
    expect(h.recordAlert).not.toHaveBeenCalled();
  });

  it("MUTATION GUARD (OR-form): drift OUT of the whitelist (planner drag → FILMING, videoless) → attach-conflict, NOT attached", async () => {
    // videoId stays null and status stays SCHEDULED — ONLY the phase-whitelist
    // OR in the CAS where can catch this. Removing the OR-set from
    // attachCasArgs.where makes this wrongly attach (count 1) → test fails.
    seedRow();
    seedTask("CLAIMED");
    h.hooks.afterFindMany = () => {
      h.state.posts[0].creativePhase = "FILMING";
      h.state.posts[0].editorState = "NOT_STARTED";
    };

    const result = await importUltraReadyFile(baseInput());
    expect(result).toEqual({ outcome: "held", reason: "attach-conflict" });
    expect(h.state.posts[0].videoId).toBeNull();
    expect(h.state.posts[0].creativePhase).toBe("FILMING");
    expect(h.state.targets).toHaveLength(0);
    expect(h.state.editTasks[0].status).toBe("CLAIMED");
    expect(h.calls.opLog).toEqual(["scheduledPost.updateMany"]);
    expect(h.recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "WARN", context: expect.objectContaining({ reason: "attach-conflict" }) }),
    );
  });

  it("attachReadyVideoToScriptRow with a stale non-attachable row → conflict, no write", async () => {
    seedRow({ status: "PUBLISHED", videoId: null });
    const result = await attachReadyVideoToScriptRow({
      // stale snapshot claims the row is still attachable
      row: {
        id: ROW_ID,
        campaignId: "camp-1",
        videoId: null,
        status: "SCHEDULED",
        creativePhase: "EDITING",
        editorState: "IN_PROGRESS",
        hashtags: null,
      },
      videoId: "vid-new",
      hashtags: null,
      description: "New video",
      targetSeeds: SEEDS,
      now: NOW,
    });
    expect(result).toEqual({ ok: false, reason: "attach-conflict" });
    expect(h.state.posts[0].status).toBe("PUBLISHED");
    expect(h.state.posts[0].videoId).toBeNull();
    expect(h.state.targets).toHaveLength(0);
  });
});

describe("importUltraReadyFile — folder caption setting", () => {
  it("custom mode writes the saved caption onto the script row", async () => {
    seedRow();
    seedTask("CLAIMED");
    const result = await importUltraReadyFile(
      baseInput({
        captionMode: "custom",
        customCaption: "Same caption for all",
      }),
    );
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });
    expect(h.state.posts[0].description).toBe("Same caption for all");
  });

  it("filename mode keeps the script caption (RUGC filename is not a caption)", async () => {
    seedRow();
    seedTask("CLAIMED");
    const result = await importUltraReadyFile(baseInput());
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });
    expect(h.state.posts[0].description).toBe("script caption — day 3 hook");
  });

  it("filename mode fills an empty script from the helper (never blank)", async () => {
    seedRow({ description: "   " });
    seedTask("CLAIMED");
    const result = await importUltraReadyFile(baseInput());
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });
    const caption = h.state.posts[0].description;
    expect(caption).toBe("RUGC-AB12CD final cut v3");
    expect((caption ?? "").trim().length).toBeGreaterThan(0);
  });
});

describe("no-targets — CAS succeeded, then abort ROLLS EVERYTHING back", () => {
  it("row reverts to videoId null + SCHEDULED, EditTask untouched, ERROR hold", async () => {
    seedRow();
    seedTask("CLAIMED");

    const result = await importUltraReadyFile(baseInput({ targetSeeds: [] }));
    expect(result).toEqual({ outcome: "held", reason: "no-targets" });

    // the transaction rollback must have undone the successful CAS
    const row = h.state.posts[0];
    expect(row.videoId).toBeNull();
    expect(row.status).toBe("SCHEDULED");
    expect(row.creativePhase).toBe("EDITING");
    expect(row.editorState).toBe("IN_PROGRESS");
    expect(row.editDoneAt).toBeNull();
    expect(row.filledFromDriveAt).toBeNull();
    expect(row.hashtags).toBeNull();
    expect(h.state.targets).toHaveLength(0);
    expect(h.state.editTasks[0]).toEqual({
      scheduledPostId: ROW_ID,
      status: "CLAIMED",
      submittedAt: null,
    });

    expect(h.recordAlert).toHaveBeenCalledTimes(1);
    expect(h.recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "ERROR", entityId: "vid-new" }),
    );
  });
});

describe("F3 — net accounting merged (mid-edit) vs preserved (already DONE)", () => {
  const MIN = 60_000;

  it("pre-state EDITING/IN_PROGRESS: attach IS the finish → merges editDoneAt + net/break accounting", async () => {
    // The editor uploaded to READY without clicking Done in-app: the attach
    // completes the edit, so it must stamp editDoneAt=now AND accumulate the
    // net (gross − breaks) onto editNetMs / editBreakCount.
    seedRow({
      creativePhase: "EDITING",
      editorState: "IN_PROGRESS",
      editStartedAt: new Date(NOW.getTime() - 30 * MIN), // 30m gross
      editNetMs: 2 * MIN, // prior accumulated
      editBreakCount: 1,
    });
    seedTask("CLAIMED");
    // one 5m CLOSED break within the session
    seedBreak(new Date(NOW.getTime() - 25 * MIN), new Date(NOW.getTime() - 20 * MIN));

    const result = await importUltraReadyFile(baseInput());
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });

    const row = h.state.posts[0];
    expect(row.videoId).toBe("vid-new");
    expect(row.editorState).toBe("DONE");
    expect(row.creativePhase).toBe("FEEDBACK");
    expect(row.editDoneAt).toEqual(NOW); // finishing act stamps now
    // net this round = 30m − 5m = 25m; total = 2m + 25m = 27m; count 1+1 = 2.
    expect(row.editNetMs).toBe(27 * MIN);
    expect(row.editBreakCount).toBe(2);
  });

  it("pre-state FEEDBACK/DONE (submit-before-poll): attach-ONLY preserves editDoneAt/editNetMs/editBreakCount byte-for-byte", async () => {
    // Pool submit already finished this row (net accounted, editDoneAt stamped).
    // The attach must NOT re-count and must NOT overwrite editDoneAt with attach
    // time (the pre-F3 bug clobbered it).
    const submitDoneAt = new Date(NOW.getTime() - 60 * MIN);
    seedRow({
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      editStartedAt: new Date(NOW.getTime() - 90 * MIN),
      editDoneAt: submitDoneAt,
      editNetMs: 42 * MIN,
      editBreakCount: 3,
    });
    seedTask("SUBMITTED", new Date(NOW.getTime() - 61 * MIN));

    const result = await importUltraReadyFile(baseInput());
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });

    const row = h.state.posts[0];
    expect(row.videoId).toBe("vid-new");
    expect(row.status).toBe("PENDING_APPROVAL");
    // The earlier finish's values survive UNCHANGED — never re-stamped/re-counted.
    expect(row.editDoneAt).toEqual(submitDoneAt);
    expect(row.editNetMs).toBe(42 * MIN);
    expect(row.editBreakCount).toBe(3);
  });

  it("pre-state DONE with a legacy OPEN orphan break: the orphan is CLOSED (UI repair) but accumulators are UNCHANGED", async () => {
    const submitDoneAt = new Date(NOW.getTime() - 60 * MIN);
    seedRow({
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      editStartedAt: new Date(NOW.getTime() - 90 * MIN),
      editDoneAt: submitDoneAt,
      editNetMs: 10 * MIN,
      editBreakCount: 2,
    });
    seedTask("SUBMITTED", new Date(NOW.getTime() - 61 * MIN));
    // A stranded OPEN break on an already-DONE row (would render "paused" forever).
    seedBreak(new Date(NOW.getTime() - 15 * MIN), null);

    const result = await importUltraReadyFile(baseInput());
    expect(result.outcome).toBe("attached");

    const row = h.state.posts[0];
    // Accumulators are PRESERVED — the orphan's time is NOT added.
    expect(row.editNetMs).toBe(10 * MIN);
    expect(row.editBreakCount).toBe(2);
    expect(row.editDoneAt).toEqual(submitDoneAt);
    // But the orphan is closed to now so the UI stops showing the row as paused.
    expect(h.state.breaks[0].endedAt).toEqual(NOW);
  });
});

describe("idempotent re-run", () => {
  it("2nd import of the same code holds already-filled and writes NOTHING new", async () => {
    seedRow();
    seedTask("CLAIMED");
    const first = await importUltraReadyFile(baseInput());
    expect(first.outcome).toBe("attached");
    const targetsAfterFirst = structuredClone(h.state.targets);
    const taskAfterFirst = structuredClone(h.state.editTasks[0]);

    vi.clearAllMocks();
    h.calls.txCount = 0;
    h.calls.opLog = [];

    // duplicate export (new Video row, same RUGC code)
    const second = await importUltraReadyFile(baseInput({ videoId: "vid-dupe" }));
    expect(second).toEqual({ outcome: "held", reason: "already-filled" });

    expect(h.state.posts[0].videoId).toBe("vid-new"); // first video kept
    expect(h.state.targets).toEqual(targetsAfterFirst); // no duplicate targets
    expect(h.state.editTasks[0]).toEqual(taskAfterFirst);
    expect(h.calls.txCount).toBe(0); // held BEFORE any transaction
    expect(h.recordAlert).toHaveBeenCalledTimes(1);
    expect(h.recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "WARN", entityId: "vid-dupe" }),
    );
  });
});

/**
 * THE ATTACH PATH MOST LIKELY TO BE MISSED.
 *
 * The owner's rule is "either they upload it OR it automatically uploads to the
 * Drive" — and the Drive half runs on the Railway worker, not Vercel. A hook
 * wired only into the upload routes would satisfy every hand-test a developer
 * is likely to run and silently mint nothing for the automated path.
 */
describe("review-link auto-mint — the Drive attach is wired", () => {
  it("mints for the row a READY file attaches to", async () => {
    seedRow();
    seedTask("CLAIMED");

    const result = await importUltraReadyFile(baseInput());

    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });
    expect(h.syncReviewLinkForPostSafe).toHaveBeenCalledTimes(1);
    expect(h.syncReviewLinkForPostSafe).toHaveBeenCalledWith(ROW_ID);
  });

  it("mints AFTER the transaction commits, never inside it", async () => {
    // A mint inside the attach transaction would be silently un-written by the
    // AttachAbort rollback, leaving a token nobody can account for. The
    // transaction counter proves ordering: by the time the hook fires, the tx
    // has already closed.
    seedRow();
    seedTask("CLAIMED");
    let txCountAtMint = -1;
    h.syncReviewLinkForPostSafe.mockImplementationOnce(async () => {
      txCountAtMint = h.calls.txCount;
    });

    await importUltraReadyFile(baseInput());

    expect(txCountAtMint).toBe(1);
    expect(h.state.posts[0].videoId).toBe("vid-new");
  });

  it("does NOT mint when the attach is HELD (no video landed on the row)", async () => {
    // A hold writes nothing, so there is no video to review and must be no
    // link. This is the same property `publicReviewLinkAllowed` enforces,
    // asserted at the call site so a future refactor cannot mint optimistically
    // before knowing the attach succeeded.
    seedRow({ videoId: "vid-already-there" });
    seedTask("CLAIMED");

    const result = await importUltraReadyFile(baseInput());

    expect(result.outcome).toBe("held");
    expect(h.syncReviewLinkForPostSafe).not.toHaveBeenCalled();
  });

  it("does NOT mint when the CAS rolls the attach back (no-targets abort)", async () => {
    seedRow();
    seedTask("CLAIMED");

    const result = await importUltraReadyFile(baseInput({ targetSeeds: [] }));

    expect(result).toEqual({ outcome: "held", reason: "no-targets" });
    expect(h.state.posts[0].videoId).toBeNull();
    expect(h.syncReviewLinkForPostSafe).not.toHaveBeenCalled();
  });
});
