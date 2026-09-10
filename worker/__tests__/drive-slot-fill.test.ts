/**
 * "Drive fills your plan" — worker-flow tests for the slot-fill ingest path
 * (worker/index.ts fillPlannedSlot + dispatchDriveImportedPost wiring).
 *
 * Mirrors the worker's fill flow against an in-memory DB (the established
 * drive-watch test pattern), driving the REAL decision functions:
 *   - lib/drive/slot-fill.ts (TITLE-to-CAPTION matching + atomic claim +
 *     caption/hashtags/schedule decisions)
 *   - lib/drive/schedule-time.ts (getNextScheduleTime for moved slots)
 *
 * Covers: the matching matrix at the flow level (exact, single prefix,
 * ambiguity → new row, no match → new row), caption/targets precedence,
 * approval-path parity with the new-row ingest, the just-passed-time move,
 * the released claim when nothing is publishable, the no-slot → new-row
 * fallback, and the post-claim failure ROLLBACK (row restored to claimable,
 * import marker cleared so the file retries, concurrent mutations never
 * clobbered).
 */
import { describe, it, expect } from "vitest";
import {
  claimMatchingOpenSlot,
  rollbackSlotClaimArgs,
  resolveFillHashtags,
  resolveFillSchedule,
  type SlotCandidate,
  type SlotFillStore,
  type OpenSlotQueryArgs,
  type ClaimSlotArgs,
} from "@/lib/drive/slot-fill";
import {
  getNextScheduleTime,
  slotKey,
  startOfDayInstant,
} from "@/lib/drive/schedule-time";
import {
  DRIVE_CAPTION_EMPTY_FALLBACK,
  DRIVE_CAPTION_MODE_CUSTOM,
  resolveDriveIngestCaption,
} from "@/lib/drive/auto-caption";

// ─── In-memory DB ────────────────────────────────────────────────────────────

const NOW = new Date("2026-06-14T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

interface DbPost {
  id: string;
  campaignId: string | null;
  userId: string;
  videoId: string | null;
  status: string;
  description: string;
  hashtags: string | null;
  scheduledAt: Date;
  createdAt: Date;
  filledFromDriveAt: Date | null;
  publishJobId: string | null;
  /** The creator's own pre-publish hold; absent behaves as "no hold". */
  creatorRequireApproval?: boolean | null;
}

interface DbTarget {
  id: string;
  scheduledPostId: string;
  connectedAccountId: string;
  status: string;
}

interface DbVideo {
  id: string;
  driveFileId: string;
  storagePath: string;
}

interface Db {
  posts: DbPost[];
  targets: DbTarget[];
  /** Video rows — `driveFileId` is the per-file import/dedup marker. */
  videos: DbVideo[];
  /** Uploaded storage objects (freed again when a rollback deletes a video). */
  storageObjects: Set<string>;
}

function makeDb(): Db {
  return { posts: [], targets: [], videos: [], storageObjects: new Set() };
}

function addPlannedRow(db: Db, overrides: Partial<DbPost> = {}): DbPost {
  const post: DbPost = {
    id: `post-${db.posts.length + 1}`,
    campaignId: "camp-1",
    userId: "user-1",
    videoId: null,
    status: "SCHEDULED",
    description: "Planned post",
    hashtags: null,
    scheduledAt: new Date(NOW.getTime() + 2 * HOUR),
    createdAt: new Date(NOW.getTime() - 24 * HOUR),
    filledFromDriveAt: null,
    publishJobId: null,
    ...overrides,
  };
  db.posts.push(post);
  return post;
}

function storeFor(db: Db): SlotFillStore {
  return {
    async findOpenSlots(args: OpenSlotQueryArgs) {
      const { where } = args;
      return db.posts
        .filter(
          (p) =>
            p.campaignId === where.campaignId &&
            p.userId === where.userId &&
            p.videoId === where.videoId &&
            (where.status.in as readonly string[]).includes(p.status) &&
            // Time floor is optional — caption match is time-agnostic by default.
            (where.scheduledAt === undefined ||
              p.scheduledAt.getTime() >= where.scheduledAt.gte.getTime()),
        )
        .sort(
          (a, b) =>
            a.scheduledAt.getTime() - b.scheduledAt.getTime() ||
            a.createdAt.getTime() - b.createdAt.getTime(),
        )
        .slice(args.skip, args.skip + args.take)
        .map((p) => ({
          id: p.id,
          description: p.description,
          hashtags: p.hashtags,
          scheduledAt: p.scheduledAt,
          creatorRequireApproval: p.creatorRequireApproval ?? null,
          targets: db.targets
            .filter((t) => t.scheduledPostId === p.id)
            .map((t) => ({ id: t.id, swelloUseAccountDefaults: null, igFacebookCrosspost: null, tiktokSoundUrl: null })),
        }));
    },
    async claimSlot(args: ClaimSlotArgs) {
      const row = db.posts.find((p) => p.id === args.where.id);
      if (!row) return { count: 0 };
      if (row.videoId !== args.where.videoId) return { count: 0 };
      if (!(args.where.status.in as readonly string[]).includes(row.status)) {
        return { count: 0 };
      }
      row.videoId = args.data.videoId;
      row.filledFromDriveAt = args.data.filledFromDriveAt;
      return { count: 1 };
    },
  };
}

// ─── Worker-flow mirror ──────────────────────────────────────────────────────

interface FolderConfig {
  campaignId: string;
  userId: string;
  customTimes: string | null;
  scheduleInterval: number | null;
  scheduleStartTime: string | null;
  timezone: string | null;
  captionMode?: string | null;
  customCaption?: string | null;
  campaign: { dailyVideos: number; defaultHashtags: string | null };
}

interface TargetSeed {
  connectedAccountId: string;
  status: "PENDING_APPROVAL" | "SCHEDULED";
}

/**
 * Fault injection for the rollback tests: each hook runs just BEFORE its
 * step in the fill flow (mirroring "this step threw" in the worker). A hook
 * may also mutate the db first to simulate a concurrent writer.
 */
interface FillFaults {
  /** Before the no-publishable-targets claim RELEASE (abandon path). */
  release?: (ctx: FillContext) => void;
  /** Before the planned-row update (caption/status/schedule write). */
  rowUpdate?: (ctx: FillContext) => void;
  /** Before the target align/create step. */
  targets?: (ctx: FillContext) => void;
  /** Before the dispatch (approval notify / publish enqueue). */
  dispatch?: (ctx: FillContext) => void;
  /** Inside dispatch, AFTER the publish job is enqueued (reminder step). */
  reminder?: (ctx: FillContext) => void;
}

interface FillContext {
  db: Db;
  folder: FolderConfig;
  needsApproval: boolean;
  targetSeeds: TargetSeed[];
  lastScheduledAt: Date;
  scheduledTodayCount: number;
  occupiedSlotKeys: Set<number>;
  publishEnqueued: Array<{ postId: string; delayMs: number }>;
  remindersEnqueued: string[];
  approvalNotified: string[];
  approvalMode: "DISCORD" | "SLACK" | "ON_SITE";
  faults: FillFaults;
}

function makeContext(over: Partial<FillContext> = {}): FillContext {
  return {
    db: makeDb(),
    folder: {
      campaignId: "camp-1",
      userId: "user-1",
      customTimes: null,
      scheduleInterval: 60,
      scheduleStartTime: "09:00",
      timezone: null,
      campaign: { dailyVideos: 3, defaultHashtags: "#default" },
    },
    needsApproval: false,
    targetSeeds: [{ connectedAccountId: "acc-folder", status: "SCHEDULED" }],
    lastScheduledAt: NOW,
    scheduledTodayCount: 0,
    occupiedSlotKeys: new Set<number>(),
    publishEnqueued: [],
    remindersEnqueued: [],
    approvalNotified: [],
    approvalMode: "DISCORD",
    faults: {},
    ...over,
  };
}

/** Mirror of worker/index.ts dispatchDriveImportedPost. */
async function dispatch(
  ctx: FillContext,
  post: DbPost,
  scheduleTime: Date,
): Promise<void> {
  if (ctx.needsApproval) {
    if (ctx.approvalMode === "DISCORD" || ctx.approvalMode === "SLACK") {
      ctx.approvalNotified.push(post.id);
    }
  } else {
    const jobId = `post-${post.id}-${NOW.getTime()}`;
    post.publishJobId = jobId;
    ctx.publishEnqueued.push({
      postId: post.id,
      delayMs: Math.max(0, scheduleTime.getTime() - NOW.getTime()),
    });
    ctx.faults.reminder?.(ctx); // enqueuePostReminder can throw (Redis)
    ctx.remindersEnqueued.push(post.id);
  }
}

/**
 * Mirror of worker/index.ts rollbackDriveSlotFill, applying the REAL
 * rollbackSlotClaimArgs with prisma updateMany semantics (the where guard
 * decides count 1 vs 0; count 0 → leave EVERYTHING alone).
 */
function rollbackFill(
  ctx: FillContext,
  claimed: SlotCandidate,
  videoId: string,
  hasOwnTargets: boolean,
): void {
  const args = rollbackSlotClaimArgs({ slot: claimed, videoId });
  const row = ctx.db.posts.find((p) => p.id === args.where.id);
  const count =
    row &&
    row.videoId === args.where.videoId &&
    (args.where.status.in as readonly string[]).includes(row.status)
      ? 1
      : 0;
  if (count !== 1) return; // concurrent mutation / user cancel — never clobber

  row!.videoId = args.data.videoId;
  row!.filledFromDriveAt = args.data.filledFromDriveAt;
  row!.description = args.data.description;
  row!.hashtags = args.data.hashtags;
  row!.status = args.data.status;
  row!.scheduledAt = args.data.scheduledAt;
  row!.publishJobId = args.data.publishJobId;

  if (hasOwnTargets) {
    for (const t of ctx.db.targets) {
      if (t.scheduledPostId === claimed.id) t.status = "SCHEDULED";
    }
  } else {
    ctx.db.targets = ctx.db.targets.filter(
      (t) => t.scheduledPostId !== claimed.id,
    );
  }

  // Clear the import marker (storage object + Video row) so the next sweep
  // retries the Drive file. Runs only after the row release succeeded.
  const video = ctx.db.videos.find((v) => v.id === videoId);
  if (video) ctx.db.storageObjects.delete(video.storagePath);
  ctx.db.videos = ctx.db.videos.filter((v) => v.id !== videoId);
}

/** Mirror of worker/index.ts fillPlannedSlot (same op order + decisions). */
async function fillPlannedSlot(
  ctx: FillContext,
  videoId: string,
  fileName: string,
): Promise<{ postId: string; scheduledAt: Date; moved: boolean } | null> {
  const store = storeFor(ctx.db);
  const status = ctx.needsApproval ? "PENDING_APPROVAL" : "SCHEDULED";
  const claimed = await claimMatchingOpenSlot(store, {
    campaignId: ctx.folder.campaignId,
    userId: ctx.folder.userId,
    videoId,
    fileName,
    now: NOW,
  });
  if (!claimed) return null;

  const hasOwnTargets = claimed.targets.length > 0;
  try {
    if (!hasOwnTargets && ctx.targetSeeds.length === 0) {
      // Release the claim so the new-row path handles cleanup.
      ctx.faults.release?.(ctx);
      const row = ctx.db.posts.find((p) => p.id === claimed.id)!;
      if (row.videoId !== videoId) {
        // Mirror worker/index.ts: a zero-count release means the row no
        // longer holds our video — the new-row fallback (whose empty-target
        // cleanup deletes the Video, cascading onto whichever row now
        // references it) must NOT run. Throw → rollback no-ops on the same
        // guard → the per-file catch skips the file (Bugbot, PR #338).
        throw new Error(
          "release matched no row — skipping the new-row fallback",
        );
      }
      row.videoId = null;
      row.filledFromDriveAt = null;
      return null;
    }

    let scheduledAt = claimed.scheduledAt;
    let moved = false;
    if (resolveFillSchedule(claimed.scheduledAt, NOW) === "move") {
      const next = getNextScheduleTime(
        ctx.folder.customTimes,
        ctx.folder.scheduleInterval,
        ctx.folder.scheduleStartTime,
        ctx.lastScheduledAt,
        ctx.folder.campaign.dailyVideos,
        ctx.scheduledTodayCount,
        ctx.folder.timezone,
        NOW,
        ctx.occupiedSlotKeys,
      );
      if (next) {
        scheduledAt = next;
        moved = true;
      }
    }

    ctx.faults.rowUpdate?.(ctx);
    // Mirror worker/index.ts: the row write is guarded on (id, videoId,
    // SCHEDULED) — a creator cancel between claim and write must abort the
    // fill, never resurrect the cancelled row (Bugbot, PR #338 round 4).
    const row = ctx.db.posts.find((p) => p.id === claimed.id)!;
    if (row.videoId !== videoId || row.status !== "SCHEDULED") {
      throw new Error(
        `planned row ${claimed.id} changed under the fill (cancelled or re-pointed) — aborting before dispatch`,
      );
    }
    row.description = resolveDriveIngestCaption({
      mode: ctx.folder.captionMode,
      customCaption: ctx.folder.customCaption,
      fileName,
      existingCaption: claimed.description,
    });
    row.hashtags = resolveFillHashtags(
      claimed.hashtags,
      ctx.folder.campaign.defaultHashtags,
    );
    row.status = status;
    if (moved) row.scheduledAt = scheduledAt;

    ctx.faults.targets?.(ctx);
    if (hasOwnTargets) {
      for (const t of ctx.db.targets) {
        if (t.scheduledPostId === claimed.id) t.status = status;
      }
    } else {
      for (const seed of ctx.targetSeeds) {
        ctx.db.targets.push({
          id: `t-${ctx.db.targets.length + 1}`,
          scheduledPostId: claimed.id,
          connectedAccountId: seed.connectedAccountId,
          status,
        });
      }
    }

    ctx.faults.dispatch?.(ctx);
    await dispatch(ctx, row, scheduledAt);
    return { postId: claimed.id, scheduledAt, moved };
  } catch (err) {
    // Compensating rollback, then rethrow — the per-file catch in the sweep
    // logs and moves on (the video row is gone, so falling through to the
    // new-row path would point a post at a deleted video).
    rollbackFill(ctx, claimed, videoId, hasOwnTargets);
    throw err;
  }
}

/** Mirror of the new-row fallback (relevant fields only). */
async function createNewRow(
  ctx: FillContext,
  videoId: string,
  fileName: string,
): Promise<DbPost> {
  const status = ctx.needsApproval ? "PENDING_APPROVAL" : "SCHEDULED";
  const scheduleTime = getNextScheduleTime(
    ctx.folder.customTimes,
    ctx.folder.scheduleInterval,
    ctx.folder.scheduleStartTime,
    ctx.lastScheduledAt,
    ctx.folder.campaign.dailyVideos,
    ctx.scheduledTodayCount,
    ctx.folder.timezone,
    NOW,
    ctx.occupiedSlotKeys,
  )!;
  const post: DbPost = {
    id: `new-${ctx.db.posts.length + 1}`,
    campaignId: ctx.folder.campaignId,
    userId: ctx.folder.userId,
    videoId,
    status,
    description: resolveDriveIngestCaption({
      mode: ctx.folder.captionMode,
      customCaption: ctx.folder.customCaption,
      fileName,
    }),
    hashtags: ctx.folder.campaign.defaultHashtags,
    scheduledAt: scheduleTime,
    createdAt: NOW,
    filledFromDriveAt: null,
    publishJobId: null,
  };
  ctx.db.posts.push(post);
  for (const seed of ctx.targetSeeds) {
    ctx.db.targets.push({
      id: `t-${ctx.db.targets.length + 1}`,
      scheduledPostId: post.id,
      connectedAccountId: seed.connectedAccountId,
      status,
    });
  }
  await dispatch(ctx, post, scheduleTime);
  // Mirror the worker's new-row batch bookkeeping.
  ctx.lastScheduledAt = scheduleTime;
  ctx.occupiedSlotKeys.add(slotKey(scheduleTime));
  return post;
}

/** Full per-file ingest mirror: fill first, else new row. */
async function ingestFile(
  ctx: FillContext,
  videoId: string,
  fileName: string,
): Promise<{ kind: "filled" | "new-row"; postId: string }> {
  const filled = await fillPlannedSlot(ctx, videoId, fileName);
  if (filled) {
    // Mirror worker/index.ts fill bookkeeping (Bugbot, PR #338 round 3):
    // monotonically advance the interval chain past the filled slot and
    // mark its slot key occupied so a later file in this tick can never
    // allocate the same time.
    if (filled.scheduledAt.getTime() > ctx.lastScheduledAt.getTime()) {
      ctx.lastScheduledAt = filled.scheduledAt;
    }
    ctx.occupiedSlotKeys.add(slotKey(filled.scheduledAt));
    return { kind: "filled", postId: filled.postId };
  }
  const post = await createNewRow(ctx, videoId, fileName);
  return { kind: "new-row", postId: post.id };
}

/**
 * Mirror of one Drive file passing through a full sweep: the driveFileId
 * dedup check, the upload + Video-row create (the import marker), then the
 * fill/new-row branch inside the per-file try/catch (a throw is logged and
 * the sweep continues — here surfaced as "failed").
 */
async function sweepFile(
  ctx: FillContext,
  driveFileId: string,
  fileName: string,
): Promise<{ kind: "deduped" | "filled" | "new-row" | "failed"; postId?: string }> {
  if (ctx.db.videos.some((v) => v.driveFileId === driveFileId)) {
    return { kind: "deduped" };
  }
  const video: DbVideo = {
    id: `vid-${ctx.db.videos.length + 1}-${driveFileId}`,
    driveFileId,
    storagePath: `user-1/${fileName}`,
  };
  ctx.db.storageObjects.add(video.storagePath);
  ctx.db.videos.push(video);
  try {
    return await ingestFile(ctx, video.id, fileName);
  } catch {
    return { kind: "failed" }; // per-file catch: log + continue
  }
}

// ─── Matching matrix at the flow level ───────────────────────────────────────

describe("title-to-caption matching drives the fill", () => {
  it("a file fills the slot whose caption it matches, not the earliest slot", async () => {
    const ctx = makeContext();
    const earlier = addPlannedRow(ctx.db, {
      description: "Different post",
      scheduledAt: new Date(NOW.getTime() + 1 * HOUR),
    });
    const matching = addPlannedRow(ctx.db, {
      description: "Launch day vibes",
      scheduledAt: new Date(NOW.getTime() + 6 * HOUR),
    });
    const result = await ingestFile(ctx, "vid-1", "Launch day vibes.mp4");
    expect(result).toEqual({ kind: "filled", postId: matching.id });
    expect(matching.videoId).toBe("vid-1");
    expect(earlier.videoId).toBeNull();
  });

  it("matching is extension/case/whitespace insensitive", async () => {
    const ctx = makeContext();
    const row = addPlannedRow(ctx.db, { description: "  Launch   DAY vibes " });
    const result = await ingestFile(ctx, "vid-1", "launch day VIBES.MOV");
    expect(result).toEqual({ kind: "filled", postId: row.id });
  });

  it("a single prefix match fills (caption carries hashtags)", async () => {
    const ctx = makeContext();
    const row = addPlannedRow(ctx.db, {
      description: "Launch day vibes #fyp #ugc #ad",
    });
    const result = await ingestFile(ctx, "vid-1", "Launch day vibes.mp4");
    expect(result).toEqual({ kind: "filled", postId: row.id });
  });

  it("ambiguous prefix candidates: NO fill, a new row is created, slots untouched", async () => {
    const ctx = makeContext();
    const a = addPlannedRow(ctx.db, { description: "Launch day vibes #fyp" });
    const b = addPlannedRow(ctx.db, {
      description: "Launch day vibes part two",
      scheduledAt: new Date(NOW.getTime() + 3 * HOUR),
    });
    const result = await ingestFile(ctx, "vid-1", "Launch day vibes.mp4");
    expect(result.kind).toBe("new-row");
    expect(a.videoId).toBeNull();
    expect(b.videoId).toBeNull();
    expect(a.status).toBe("SCHEDULED");
    expect(b.status).toBe("SCHEDULED");
  });

  it("no caption matches: new row exactly as today", async () => {
    const ctx = makeContext();
    const open = addPlannedRow(ctx.db, { description: "Unrelated caption" });
    const result = await ingestFile(ctx, "vid-1", "Launch day vibes.mp4");
    expect(result.kind).toBe("new-row");
    expect(open.videoId).toBeNull();
  });

  it("an empty-caption planned row is never filled (no match target)", async () => {
    const ctx = makeContext();
    const empty = addPlannedRow(ctx.db, { description: "" });
    const result = await ingestFile(ctx, "vid-1", "Launch day vibes.mp4");
    expect(result.kind).toBe("new-row");
    expect(empty.videoId).toBeNull();
    expect(empty.description).toBe("");
  });
});

// ─── Caption / hashtags precedence ───────────────────────────────────────────

describe("fill precedence — caption and hashtags", () => {
  it("keeps the planned row's caption VERBATIM (original casing/spacing)", async () => {
    const ctx = makeContext();
    const row = addPlannedRow(ctx.db, { description: "Planned Hook Line" });
    const result = await fillPlannedSlot(ctx, "vid-1", "planned hook line.mp4");
    expect(result?.postId).toBe(row.id);
    expect(row.description).toBe("Planned Hook Line");
  });

  it("keeps a long caption with hashtags verbatim on a prefix fill", async () => {
    const ctx = makeContext();
    const row = addPlannedRow(ctx.db, {
      description: "Planned hook line #fyp #ugc",
    });
    await fillPlannedSlot(ctx, "vid-1", "Planned hook line.mp4");
    expect(row.description).toBe("Planned hook line #fyp #ugc");
  });

  it("custom mode overwrites the planned caption with the saved folder caption", async () => {
    const ctx = makeContext();
    ctx.folder.captionMode = DRIVE_CAPTION_MODE_CUSTOM;
    ctx.folder.customCaption = "Same caption for all";
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    const result = await fillPlannedSlot(ctx, "vid-1", "Video A.mp4");
    expect(result?.postId).toBe(row.id);
    expect(row.description).toBe("Same caption for all");
  });

  it("never posts a blank caption when the file is .mp4 and no slot matches", async () => {
    const ctx = makeContext();
    const result = await ingestFile(ctx, "vid-1", ".mp4");
    expect(result.kind).toBe("new-row");
    const post = ctx.db.posts.find((p) => p.id === result.postId)!;
    expect(post.description).toBe(DRIVE_CAPTION_EMPTY_FALLBACK);
    expect(post.description.trim().length).toBeGreaterThan(0);
  });

  it("never posts a blank caption for a whitespace-only file name on a new row", async () => {
    const ctx = makeContext();
    const result = await ingestFile(ctx, "vid-1", "   .mp4");
    expect(result.kind).toBe("new-row");
    expect(ctx.db.posts.find((p) => p.id === result.postId)!.description).toBe(
      DRIVE_CAPTION_EMPTY_FALLBACK,
    );
  });

  it("keeps row hashtags; falls back to campaign defaults when empty", async () => {
    const ctx = makeContext();
    const withTags = addPlannedRow(ctx.db, {
      description: "Video A",
      hashtags: "#mine",
      scheduledAt: new Date(NOW.getTime() + 1 * HOUR),
    });
    const withoutTags = addPlannedRow(ctx.db, {
      description: "Video B",
      hashtags: null,
      scheduledAt: new Date(NOW.getTime() + 2 * HOUR),
    });
    await fillPlannedSlot(ctx, "vid-1", "Video A.mp4");
    await fillPlannedSlot(ctx, "vid-2", "Video B.mp4");
    expect(withTags.hashtags).toBe("#mine");
    expect(withoutTags.hashtags).toBe("#default");
  });
});

// ─── Targets precedence ──────────────────────────────────────────────────────

describe("fill precedence — targets", () => {
  it("keeps the row's own targets (status aligned), folder accounts ignored", async () => {
    const ctx = makeContext();
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    ctx.db.targets.push({
      id: "t-own",
      scheduledPostId: row.id,
      connectedAccountId: "acc-row",
      status: "SCHEDULED",
    });
    await fillPlannedSlot(ctx, "vid-1", "Video A.mp4");
    const targets = ctx.db.targets.filter((t) => t.scheduledPostId === row.id);
    expect(targets).toHaveLength(1);
    expect(targets[0].connectedAccountId).toBe("acc-row");
  });

  it("creates targets from the folder's accounts when the row has none", async () => {
    const ctx = makeContext({
      targetSeeds: [
        { connectedAccountId: "acc-f1", status: "SCHEDULED" },
        { connectedAccountId: "acc-f2", status: "SCHEDULED" },
      ],
    });
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    await fillPlannedSlot(ctx, "vid-1", "Video A.mp4");
    const targets = ctx.db.targets.filter((t) => t.scheduledPostId === row.id);
    expect(targets.map((t) => t.connectedAccountId).sort()).toEqual([
      "acc-f1",
      "acc-f2",
    ]);
  });

  it("releases the claim when neither row nor folder yields a target (new-row cleanup path)", async () => {
    const ctx = makeContext({ targetSeeds: [] });
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    const result = await fillPlannedSlot(ctx, "vid-1", "Video A.mp4");
    expect(result).toBeNull();
    // Claim fully reverted: the planned row is untouched and still open.
    expect(row.videoId).toBeNull();
    expect(row.filledFromDriveAt).toBeNull();
    expect(row.status).toBe("SCHEDULED");
    expect(row.description).toBe("Video A");
  });
});

// ─── Approval-path parity ────────────────────────────────────────────────────

describe("approval path parity with the new-row ingest", () => {
  it("auto-approve: filled row goes SCHEDULED, publish job + reminder enqueued", async () => {
    const ctx = makeContext({ needsApproval: false });
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    await fillPlannedSlot(ctx, "vid-1", "Video A.mp4");
    expect(row.status).toBe("SCHEDULED");
    expect(row.publishJobId).not.toBeNull();
    expect(ctx.publishEnqueued).toHaveLength(1);
    expect(ctx.publishEnqueued[0]).toEqual({
      postId: row.id,
      delayMs: 2 * HOUR, // kept the row's own future time
    });
    expect(ctx.remindersEnqueued).toEqual([row.id]);
    expect(ctx.approvalNotified).toHaveLength(0);
  });

  it("held: filled row goes PENDING_APPROVAL, NO publish job, brand notified", async () => {
    const ctx = makeContext({ needsApproval: true });
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    await fillPlannedSlot(ctx, "vid-1", "Video A.mp4");
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(row.publishJobId).toBeNull();
    expect(ctx.publishEnqueued).toHaveLength(0);
    expect(ctx.remindersEnqueued).toHaveLength(0);
    expect(ctx.approvalNotified).toEqual([row.id]);
  });

  it("held: the row's targets are aligned to PENDING_APPROVAL too", async () => {
    const ctx = makeContext({ needsApproval: true });
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    ctx.db.targets.push({
      id: "t-own",
      scheduledPostId: row.id,
      connectedAccountId: "acc-row",
      status: "SCHEDULED",
    });
    await fillPlannedSlot(ctx, "vid-1", "Video A.mp4");
    expect(ctx.db.targets[0].status).toBe("PENDING_APPROVAL");
  });

  it("held + ON_SITE mode: no bot notify (surfaces in the on-site queue), still held", async () => {
    const ctx = makeContext({ needsApproval: true, approvalMode: "ON_SITE" });
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    await fillPlannedSlot(ctx, "vid-1", "Video A.mp4");
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(ctx.approvalNotified).toHaveLength(0);
    expect(ctx.publishEnqueued).toHaveLength(0);
  });

  it("new-row fallback behaves identically (parity pin): held row gets no publish job", async () => {
    const ctx = makeContext({ needsApproval: true });
    const result = await ingestFile(ctx, "vid-1", "f.mp4");
    expect(result.kind).toBe("new-row");
    const post = ctx.db.posts.find((p) => p.id === result.postId)!;
    expect(post.status).toBe("PENDING_APPROVAL");
    expect(post.publishJobId).toBeNull();
    expect(ctx.approvalNotified).toEqual([post.id]);
  });
});

// ─── Schedule keep/move ──────────────────────────────────────────────────────

describe("scheduledFor keep/move", () => {
  it("keeps the row's future time (publish delay matches it)", async () => {
    const ctx = makeContext();
    const at = new Date(NOW.getTime() + 3 * HOUR);
    const row = addPlannedRow(ctx.db, { description: "Video A", scheduledAt: at });
    const result = await fillPlannedSlot(ctx, "vid-1", "Video A.mp4");
    expect(result?.moved).toBe(false);
    expect(row.scheduledAt).toEqual(at);
    expect(ctx.publishEnqueued[0].delayMs).toBe(3 * HOUR);
  });

  it("moves a just-passed time to the Drive scheduler's next slot (custom times)", async () => {
    // Custom slots at 14:00 and 18:00 UTC (timezone null → worker-local; the
    // test fixes NOW at 12:00Z so both slots are later today).
    const ctx = makeContext({
      folder: {
        campaignId: "camp-1",
        userId: "user-1",
        customTimes: JSON.stringify(["14:00", "18:00"]),
        scheduleInterval: null,
        scheduleStartTime: null,
        timezone: "UTC",
        campaign: { dailyVideos: 2, defaultHashtags: null },
      },
    });
    const row = addPlannedRow(ctx.db, {
      description: "Video A",
      scheduledAt: new Date(NOW.getTime() - 2 * HOUR), // passed, inside grace
    });
    const result = await fillPlannedSlot(ctx, "vid-1", "Video A.mp4");
    expect(result?.moved).toBe(true);
    expect(row.scheduledAt.toISOString()).toBe("2026-06-14T14:00:00.000Z");
    expect(result?.scheduledAt.toISOString()).toBe("2026-06-14T14:00:00.000Z");
  });

  it("a moved slot skips custom slots already occupied this tick", async () => {
    const occupied = new Set<number>([
      slotKey(new Date("2026-06-14T14:00:00.000Z")),
    ]);
    const ctx = makeContext({
      occupiedSlotKeys: occupied,
      folder: {
        campaignId: "camp-1",
        userId: "user-1",
        customTimes: JSON.stringify(["14:00", "18:00"]),
        scheduleInterval: null,
        scheduleStartTime: null,
        timezone: "UTC",
        campaign: { dailyVideos: 2, defaultHashtags: null },
      },
    });
    const row = addPlannedRow(ctx.db, {
      description: "Video A",
      scheduledAt: new Date(NOW.getTime() - 1 * HOUR),
    });
    const result = await fillPlannedSlot(ctx, "vid-1", "Video A.mp4");
    expect(result?.moved).toBe(true);
    expect(row.scheduledAt.toISOString()).toBe("2026-06-14T18:00:00.000Z");
  });
});

// ─── No-match fallback + batch behavior ──────────────────────────────────────

describe("no matching slot → new row (existing behavior preserved)", () => {
  it("creates a new row with filename caption + folder targets + campaign hashtags", async () => {
    const ctx = makeContext();
    const result = await ingestFile(ctx, "vid-1", "my-drive-video.mp4");
    expect(result.kind).toBe("new-row");
    const post = ctx.db.posts.find((p) => p.id === result.postId)!;
    expect(post.description).toBe("my-drive-video");
    expect(post.hashtags).toBe("#default");
    expect(post.videoId).toBe("vid-1");
    expect(post.filledFromDriveAt).toBeNull(); // provenance only on fills
    const targets = ctx.db.targets.filter((t) => t.scheduledPostId === post.id);
    expect(targets).toHaveLength(1);
    expect(ctx.publishEnqueued).toHaveLength(1);
  });

  it("uses the folder custom caption for every new-row video", async () => {
    const ctx = makeContext();
    ctx.folder.captionMode = DRIVE_CAPTION_MODE_CUSTOM;
    ctx.folder.customCaption = "Same caption for all";
    const a = await ingestFile(ctx, "vid-1", "take-1.mp4");
    const b = await ingestFile(ctx, "vid-2", "take-2.mp4");
    expect(a.kind).toBe("new-row");
    expect(b.kind).toBe("new-row");
    expect(ctx.db.posts.find((p) => p.id === a.postId)!.description).toBe(
      "Same caption for all",
    );
    expect(ctx.db.posts.find((p) => p.id === b.postId)!.description).toBe(
      "Same caption for all",
    );
  });

  it("does not post a blank caption when custom mode is empty", async () => {
    const ctx = makeContext();
    ctx.folder.captionMode = DRIVE_CAPTION_MODE_CUSTOM;
    ctx.folder.customCaption = "   ";
    const result = await ingestFile(ctx, "vid-1", "keep-the-name.mp4");
    expect(result.kind).toBe("new-row");
    expect(ctx.db.posts.find((p) => p.id === result.postId)!.description).toBe(
      "keep-the-name",
    );
  });

  it("treats a folder with no captionMode field as filename", async () => {
    const ctx = makeContext();
    delete ctx.folder.captionMode;
    delete ctx.folder.customCaption;
    const result = await ingestFile(ctx, "vid-1", "legacy-file.mp4");
    expect(ctx.db.posts.find((p) => p.id === result.postId)!.description).toBe(
      "legacy-file",
    );
  });

  it("a batch fills matched slots and overflows unmatched files into new rows", async () => {
    const ctx = makeContext();
    const slotA = addPlannedRow(ctx.db, {
      description: "Video A",
      scheduledAt: new Date(NOW.getTime() + 1 * HOUR),
    });
    const slotB = addPlannedRow(ctx.db, {
      description: "Video B",
      scheduledAt: new Date(NOW.getTime() + 2 * HOUR),
    });

    const r1 = await ingestFile(ctx, "vid-1", "Video B.mp4"); // matches slotB
    const r2 = await ingestFile(ctx, "vid-2", "Video A.mp4"); // matches slotA
    const r3 = await ingestFile(ctx, "vid-3", "Video C.mp4"); // matches nothing

    expect(r1).toEqual({ kind: "filled", postId: slotB.id });
    expect(r2).toEqual({ kind: "filled", postId: slotA.id });
    expect(r3.kind).toBe("new-row");
    expect(slotB.videoId).toBe("vid-1");
    expect(slotA.videoId).toBe("vid-2");
    // Every dispatched post got exactly one publish job.
    expect(ctx.publishEnqueued.map((p) => p.postId).sort()).toEqual(
      [slotA.id, slotB.id, r3.postId].sort(),
    );
  });

  it("duplicate planned captions: same-named files fill them chronologically", async () => {
    const ctx = makeContext();
    const late = addPlannedRow(ctx.db, {
      description: "Video A",
      scheduledAt: new Date(NOW.getTime() + 4 * HOUR),
    });
    const early = addPlannedRow(ctx.db, {
      description: "Video A",
      scheduledAt: new Date(NOW.getTime() + 1 * HOUR),
    });
    const r1 = await ingestFile(ctx, "vid-1", "Video A.mp4");
    const r2 = await ingestFile(ctx, "vid-2", "Video A.mp4");
    expect(r1).toEqual({ kind: "filled", postId: early.id });
    expect(r2).toEqual({ kind: "filled", postId: late.id });
  });

  it("campaigns without planned rows are untouched: fill is a no-op, new row created", async () => {
    const ctx = makeContext();
    // A matching planned row in ANOTHER campaign must not be touched.
    const foreign = addPlannedRow(ctx.db, {
      campaignId: "camp-other",
      description: "Video A",
    });
    const result = await ingestFile(ctx, "vid-1", "Video A.mp4");
    expect(result.kind).toBe("new-row");
    expect(foreign.videoId).toBeNull();
    expect(foreign.status).toBe("SCHEDULED");
  });

  it("filled rows carry the filledFromDriveAt provenance marker", async () => {
    const ctx = makeContext();
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    await ingestFile(ctx, "vid-1", "Video A.mp4");
    expect(row.filledFromDriveAt).toEqual(NOW);
  });
});

// ─── Post-claim failure rollback ─────────────────────────────────────────────

describe("post-claim failure rolls the fill back (row claimable, file retried)", () => {
  it("dispatch failure: the row returns to its pre-claim snapshot and the import marker clears", async () => {
    const ctx = makeContext({
      faults: {
        dispatch: () => {
          throw new Error("redis down");
        },
      },
    });
    const row = addPlannedRow(ctx.db, {
      description: "Video A",
      hashtags: null, // fill writes "#default" — rollback must restore null
    });
    const result = await sweepFile(ctx, "drive-X", "Video A.mp4");
    expect(result.kind).toBe("failed"); // sweep stays fail-soft per file

    // The row is fully claimable again — the exact pre-claim snapshot.
    expect(row.videoId).toBeNull();
    expect(row.filledFromDriveAt).toBeNull();
    expect(row.status).toBe("SCHEDULED");
    expect(row.description).toBe("Video A");
    expect(row.hashtags).toBeNull();
    expect(row.publishJobId).toBeNull();
    // Seed-created targets were removed (the row had none pre-claim).
    expect(ctx.db.targets).toHaveLength(0);
    // Import marker cleared: video row AND storage object are gone.
    expect(ctx.db.videos).toHaveLength(0);
    expect(ctx.db.storageObjects.size).toBe(0);
  });

  it("the failed file is RETRIED next sweep and fills the row", async () => {
    const ctx = makeContext({
      faults: {
        dispatch: () => {
          throw new Error("transient");
        },
      },
    });
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    expect((await sweepFile(ctx, "drive-X", "Video A.mp4")).kind).toBe("failed");

    ctx.faults = {}; // the outage clears before the next 2-min sweep
    const retry = await sweepFile(ctx, "drive-X", "Video A.mp4");
    expect(retry).toEqual({ kind: "filled", postId: row.id });
    expect(row.videoId).not.toBeNull();
    expect(ctx.db.videos).toHaveLength(1);
    expect(ctx.publishEnqueued).toHaveLength(1);
  });

  it("WITHOUT a rollback the file would dedupe forever — pin that rollback prevents it", async () => {
    const ctx = makeContext({
      faults: {
        dispatch: () => {
          throw new Error("boom");
        },
      },
    });
    addPlannedRow(ctx.db, { description: "Video A" });
    await sweepFile(ctx, "drive-X", "Video A.mp4");
    // The marker is gone, so the next sweep does NOT short-circuit to
    // "deduped" (which was the HIGH-severity bug: imported-but-broken).
    ctx.faults = {};
    expect((await sweepFile(ctx, "drive-X", "Video A.mp4")).kind).not.toBe(
      "deduped",
    );
  });

  it("row-update failure (earliest compensated step) also rolls back cleanly", async () => {
    const ctx = makeContext({
      faults: {
        rowUpdate: () => {
          throw new Error("db hiccup");
        },
      },
    });
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    expect((await sweepFile(ctx, "drive-X", "Video A.mp4")).kind).toBe("failed");
    expect(row.videoId).toBeNull();
    expect(row.status).toBe("SCHEDULED");
    expect(ctx.db.videos).toHaveLength(0);
  });

  it("target-create failure: no seed targets are left behind", async () => {
    const ctx = makeContext({
      targetSeeds: [
        { connectedAccountId: "acc-f1", status: "SCHEDULED" },
        { connectedAccountId: "acc-f2", status: "SCHEDULED" },
      ],
      faults: {
        targets: () => {
          throw new Error("createMany failed");
        },
      },
    });
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    expect((await sweepFile(ctx, "drive-X", "Video A.mp4")).kind).toBe("failed");
    expect(ctx.db.targets).toHaveLength(0);
    expect(row.videoId).toBeNull();
  });

  it("a row with OWN targets gets them restored to SCHEDULED (not deleted)", async () => {
    const ctx = makeContext({
      needsApproval: true, // fill moves row + targets to PENDING_APPROVAL
      faults: {
        dispatch: () => {
          throw new Error("notify exploded");
        },
      },
    });
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    ctx.db.targets.push({
      id: "t-own",
      scheduledPostId: row.id,
      connectedAccountId: "acc-row",
      status: "SCHEDULED",
    });
    expect((await sweepFile(ctx, "drive-X", "Video A.mp4")).kind).toBe("failed");
    expect(row.status).toBe("SCHEDULED");
    expect(ctx.db.targets).toHaveLength(1); // own target survives…
    expect(ctx.db.targets[0].status).toBe("SCHEDULED"); // …and is re-opened
  });

  it("a moved scheduledFor is restored to the row's own planned time", async () => {
    const plannedAt = new Date(NOW.getTime() - 2 * HOUR); // passed, in grace
    const ctx = makeContext({
      folder: {
        campaignId: "camp-1",
        userId: "user-1",
        customTimes: JSON.stringify(["14:00", "18:00"]),
        scheduleInterval: null,
        scheduleStartTime: null,
        timezone: "UTC",
        campaign: { dailyVideos: 2, defaultHashtags: null },
      },
      faults: {
        dispatch: () => {
          throw new Error("boom");
        },
      },
    });
    const row = addPlannedRow(ctx.db, {
      description: "Video A",
      scheduledAt: plannedAt,
    });
    expect((await sweepFile(ctx, "drive-X", "Video A.mp4")).kind).toBe("failed");
    expect(row.scheduledAt).toEqual(plannedAt); // the 14:00 move was reverted
    expect(row.videoId).toBeNull();
  });

  it("a publish job enqueued before the failure goes stale: publishJobId is nulled", async () => {
    const ctx = makeContext({
      faults: {
        reminder: () => {
          throw new Error("reminder enqueue failed");
        },
      },
    });
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    expect((await sweepFile(ctx, "drive-X", "Video A.mp4")).kind).toBe("failed");
    // The job reached the queue, but the rolled-back row no longer claims it
    // — the publish worker's stale-job guard (publishJobId mismatch) makes
    // the orphaned job a no-op when it fires.
    expect(ctx.publishEnqueued).toHaveLength(1);
    expect(row.publishJobId).toBeNull();
    expect(row.videoId).toBeNull();
  });

  it("NEVER clobbers a concurrent mutation: count-0 rollback leaves everything alone", async () => {
    const ctx = makeContext({
      needsApproval: true, // fill status PENDING_APPROVAL ≠ restored SCHEDULED
      faults: {
        dispatch: (c) => {
          // Simulate an external writer swapping the row's video between the
          // fill's update and the failure (the ownership guard's worst case).
          const row = c.db.posts[0];
          row.videoId = "vid-external";
          row.filledFromDriveAt = new Date(NOW.getTime() + 1);
          throw new Error("boom");
        },
      },
    });
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    expect((await sweepFile(ctx, "drive-X", "Video A.mp4")).kind).toBe("failed");

    // The rollback matched nothing (row no longer holds OUR video) and must
    // not touch the row, its targets, or the import marker.
    expect(row.videoId).toBe("vid-external");
    expect(row.status).toBe("PENDING_APPROVAL"); // fill's write NOT reverted
    expect(ctx.db.targets).toHaveLength(1); // seed target left in place
    expect(ctx.db.videos).toHaveLength(1); // marker kept — no blind retry
    expect((await sweepFile(ctx, "drive-X", "Video A.mp4")).kind).toBe(
      "deduped",
    );
  });

  it("one failing file never kills the sweep: later files still process", async () => {
    let failures = 0;
    const ctx = makeContext({
      faults: {
        dispatch: () => {
          if (failures++ === 0) throw new Error("only the first file fails");
        },
      },
    });
    const rowA = addPlannedRow(ctx.db, {
      description: "Video A",
      scheduledAt: new Date(NOW.getTime() + 1 * HOUR),
    });
    const rowB = addPlannedRow(ctx.db, {
      description: "Video B",
      scheduledAt: new Date(NOW.getTime() + 2 * HOUR),
    });
    expect((await sweepFile(ctx, "drive-A", "Video A.mp4")).kind).toBe("failed");
    expect((await sweepFile(ctx, "drive-B", "Video B.mp4")).kind).toBe("filled");
    expect(rowA.videoId).toBeNull();
    expect(rowB.videoId).not.toBeNull();
  });
});

// ─── Zero-count release on the abandon path (Bugbot, PR #338 round 2) ───────

describe("abandon-path release is count-guarded", () => {
  it("a zero-count release throws instead of falling through to the new-row fallback", async () => {
    const ctx = makeContext({ targetSeeds: [] });
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    ctx.db.videos.push({
      id: "vid-1",
      driveFileId: "drive-file-1",
      storagePath: "videos/vid-1.mp4",
    });
    ctx.db.storageObjects.add("videos/vid-1.mp4");
    // External writer re-points the row's video between our claim and the
    // release — the release's count-0 must abort the flow, because the
    // new-row fallback's empty-target cleanup would delete the Video and
    // cascade onto whichever planned row now references it.
    ctx.faults.release = (c) => {
      const r = c.db.posts.find((p) => p.id === row.id)!;
      r.videoId = "vid-external";
    };

    await expect(
      fillPlannedSlot(ctx, "vid-1", "Video A.mp4"),
    ).rejects.toThrow(/release matched no row/);

    // The video + import marker + storage survive for the next sweep, the
    // planned row still exists, and the external state was never clobbered.
    expect(ctx.db.videos.some((v) => v.id === "vid-1")).toBe(true);
    expect(ctx.db.storageObjects.has("videos/vid-1.mp4")).toBe(true);
    expect(ctx.db.posts.some((p) => p.id === row.id)).toBe(true);
    expect(row.videoId).toBe("vid-external");
  });

  it("a clean release (count 1) still returns null for the new-row fallback", async () => {
    const ctx = makeContext({ targetSeeds: [] });
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    const result = await fillPlannedSlot(ctx, "vid-1", "Video A.mp4");
    expect(result).toBeNull();
    expect(row.videoId).toBeNull();
    expect(row.filledFromDriveAt).toBeNull();
  });
});

// ─── Same-tick schedule collisions after a fill (Bugbot, PR #338 round 3) ────

describe("fill advances the interval chain for later files in the same tick", () => {
  function intervalCtx() {
    return makeContext({
      folder: {
        campaignId: "camp-1",
        userId: "user-1",
        customTimes: null,
        scheduleInterval: 60, // interval mode: chain off lastScheduledAt
        scheduleStartTime: "09:00",
        timezone: "UTC",
        campaign: { dailyVideos: 10, defaultHashtags: null },
      },
    });
  }

  it("a KEPT fill advances lastScheduledAt so the next new row never collides", async () => {
    const ctx = intervalCtx();
    // Tick-start state consistent with the worker's queries: the planned row
    // (today, +2h) is included in scheduledTodayCount.
    ctx.scheduledTodayCount = 1;
    const keptTime = new Date(NOW.getTime() + 2 * HOUR);
    addPlannedRow(ctx.db, { description: "Video A", scheduledAt: keptTime });

    const r1 = await ingestFile(ctx, "vid-1", "Video A.mp4"); // fills, keeps time
    const r2 = await ingestFile(ctx, "vid-2", "Unmatched.mp4"); // new row

    expect(r1.kind).toBe("filled");
    // The fill advanced the chain to the kept slot...
    expect(ctx.lastScheduledAt.getTime()).toBeGreaterThanOrEqual(
      keptTime.getTime(),
    );
    expect(r2.kind).toBe("new-row");
    const newRow = ctx.db.posts.find((p) => p.id === r2.postId)!;
    // ...so the new row chains AFTER it, never onto the same time.
    expect(newRow.scheduledAt.getTime()).toBeGreaterThan(keptTime.getTime());
  });

  it("a MOVED fill never rewinds the chain below later-allocated slots (custom mode)", async () => {
    // The interval first-of-day re-anchor that used to compute a moved time
    // from NOW (ignoring the chain) is now monotonic (owner fix 2026-07-16) —
    // interval moved times are always >= lastScheduledAt. A below-chain moved
    // time therefore only arises in CUSTOM mode, whose allocator fills the
    // earliest OPEN slot regardless of lastScheduledAt. This still exercises
    // the trackDriveScheduledTime monotonic guard the same way.
    const ctx = makeContext({
      folder: {
        campaignId: "camp-1",
        userId: "user-1",
        customTimes: JSON.stringify(["09:00", "13:00", "18:00"]),
        scheduleInterval: null,
        scheduleStartTime: null,
        timezone: "UTC",
        campaign: { dailyVideos: 3, defaultHashtags: null },
      },
    });
    // Chain already advanced to NOW+5h (17:00Z) by earlier files this tick.
    ctx.lastScheduledAt = new Date(NOW.getTime() + 5 * HOUR);
    ctx.scheduledTodayCount = 0;
    // A planned row whose time already passed → the fill re-slots it. The
    // earliest open custom slot after NOW+5m (12:05Z) is 13:00Z — BELOW the
    // chain.
    addPlannedRow(ctx.db, {
      description: "Video A",
      scheduledAt: new Date(NOW.getTime() - 1 * HOUR),
    });

    const r1 = await ingestFile(ctx, "vid-1", "Video A.mp4");
    expect(r1.kind).toBe("filled");
    const moved = ctx.db.posts.find((p) => p.id === r1.postId)!;
    // The moved row landed BEFORE the chain (custom earliest-open slot)...
    expect(moved.scheduledAt.getTime()).toBeLessThan(NOW.getTime() + 5 * HOUR);
    expect(moved.scheduledAt.toISOString()).toBe("2026-06-14T13:00:00.000Z");
    // ...but the chain never rewound (the old code set it to the moved time,
    // re-issuing already-allocated slots to later files this tick).
    expect(ctx.lastScheduledAt.getTime()).toBe(NOW.getTime() + 5 * HOUR);
    // And the moved slot is marked occupied for the allocator.
    expect(ctx.occupiedSlotKeys.has(slotKey(moved.scheduledAt))).toBe(true);
  });

  it("a KEPT fill marks its slot key occupied (custom-times mode)", async () => {
    const ctx = makeContext({
      folder: {
        campaignId: "camp-1",
        userId: "user-1",
        customTimes: JSON.stringify(["14:00", "18:00"]),
        scheduleInterval: null,
        scheduleStartTime: null,
        timezone: "UTC",
        campaign: { dailyVideos: 2, defaultHashtags: null },
      },
    });
    const keptTime = new Date("2026-06-14T14:00:00.000Z");
    addPlannedRow(ctx.db, { description: "Video A", scheduledAt: keptTime });

    const r1 = await ingestFile(ctx, "vid-1", "Video A.mp4");
    expect(r1.kind).toBe("filled");
    expect(ctx.occupiedSlotKeys.has(slotKey(keptTime))).toBe(true);

    // The next new row must take the OTHER custom slot.
    const r2 = await ingestFile(ctx, "vid-2", "Unmatched.mp4");
    const newRow = ctx.db.posts.find((p) => p.id === r2.postId)!;
    expect(newRow.scheduledAt.toISOString()).toBe("2026-06-14T18:00:00.000Z");
  });
});

// ─── User cancel between claim and write (Bugbot, PR #338 round 4) ──────────

describe("a creator cancel mid-fill is never resurrected", () => {
  it("aborts before dispatch and leaves the cancelled row CANCELLED", async () => {
    const ctx = makeContext();
    const row = addPlannedRow(ctx.db, { description: "Video A" });
    ctx.db.videos.push({
      id: "vid-1",
      driveFileId: "drive-file-1",
      storagePath: "videos/vid-1.mp4",
    });
    ctx.db.storageObjects.add("videos/vid-1.mp4");
    // The creator cancels AFTER the atomic claim, BEFORE the row write.
    ctx.faults.rowUpdate = (c) => {
      const r = c.db.posts.find((p) => p.id === row.id)!;
      r.status = "CANCELLED";
    };

    await expect(
      fillPlannedSlot(ctx, "vid-1", "Video A.mp4"),
    ).rejects.toThrow(/cancelled or re-pointed/);

    // The cancel sticks: the rollback's status guard refuses to restore the
    // row to SCHEDULED, leaves the video + import marker alone (so the
    // cascade can never delete the cancelled row), and nothing dispatched.
    expect(row.status).toBe("CANCELLED");
    expect(ctx.db.videos.some((v) => v.id === "vid-1")).toBe(true);
    expect(ctx.db.posts.some((p) => p.id === row.id)).toBe(true);
    expect(ctx.publishEnqueued).toHaveLength(0);
  });

  it("a moved fill keeps the vacated minute occupied (another post may share it)", async () => {
    // Seeded occupied set: the planned row's minute is ALSO held by another
    // post. After the fill moves the row, the key must remain occupied.
    const sharedTime = new Date(NOW.getTime() - 1 * HOUR);
    const ctx = makeContext({
      occupiedSlotKeys: new Set<number>([slotKey(sharedTime)]),
      folder: {
        campaignId: "camp-1",
        userId: "user-1",
        customTimes: JSON.stringify(["14:00", "18:00"]),
        scheduleInterval: null,
        scheduleStartTime: null,
        timezone: "UTC",
        campaign: { dailyVideos: 2, defaultHashtags: null },
      },
    });
    addPlannedRow(ctx.db, { description: "Video A", scheduledAt: sharedTime });

    const r1 = await ingestFile(ctx, "vid-1", "Video A.mp4");
    expect(r1.kind).toBe("filled");
    // The vacated minute is NOT released — another post may still hold it.
    expect(ctx.occupiedSlotKeys.has(slotKey(sharedTime))).toBe(true);
  });
});

// ─── Interval mode: worker-flow multi-day + cross-poll (decoupled) ──────────

describe("interval mode — worker-flow multi-day + cross-poll (decoupled from dailyVideos)", () => {
  function intervalFolderCtx(): FillContext {
    return makeContext({
      folder: {
        campaignId: "camp-1",
        userId: "user-1",
        customTimes: null,
        scheduleInterval: 240, // 4h
        scheduleStartTime: "09:00",
        timezone: "UTC",
        // The default-1 trap: the old code collapsed this to 09:00/day.
        campaign: { dailyVideos: 1, defaultHashtags: null },
      },
    });
  }

  it("a multi-day batch spaces EVERY day (day 2+ gets the full in-day sequence, not 09:00 singles)", async () => {
    const ctx = intervalFolderCtx();
    ctx.lastScheduledAt = NOW; // fresh campaign (worker's `lastPost ?? now`)
    ctx.scheduledTodayCount = 0;

    const placed: string[] = [];
    for (let i = 1; i <= 8; i++) {
      const r = await ingestFile(ctx, `vid-${i}`, `Unmatched-${i}.mp4`);
      expect(r.kind).toBe("new-row");
      const row = ctx.db.posts.find((p) => p.id === r.postId)!;
      placed.push(row.scheduledAt.toISOString());
    }
    // NOW=2026-06-14T12:00Z, so today's 09:00 is past → day 0 fills 13/17/21;
    // day 1 gets the FULL 09/13/17/21 (aggravator-(i) fix); day 2 starts 09:00.
    expect(placed).toEqual([
      "2026-06-14T13:00:00.000Z",
      "2026-06-14T17:00:00.000Z",
      "2026-06-14T21:00:00.000Z",
      "2026-06-15T09:00:00.000Z",
      "2026-06-15T13:00:00.000Z",
      "2026-06-15T17:00:00.000Z",
      "2026-06-15T21:00:00.000Z",
      "2026-06-16T09:00:00.000Z",
    ]);
    expect(new Set(placed).size).toBe(placed.length); // no duplicate scheduledAt
  });

  it("cross-poll continuation re-reads today's rows and continues without collision", async () => {
    const todayStart = startOfDayInstant(NOW, "UTC");

    // ── Poll 1: two files land on 13:00 and 17:00. ──
    const ctx1 = intervalFolderCtx();
    ctx1.lastScheduledAt = NOW;
    await ingestFile(ctx1, "vid-1", "A.mp4");
    await ingestFile(ctx1, "vid-2", "B.mp4");
    expect(ctx1.db.posts.map((p) => p.scheduledAt.toISOString())).toEqual([
      "2026-06-14T13:00:00.000Z",
      "2026-06-14T17:00:00.000Z",
    ]);

    // ── Poll 2: a NEW worker invocation re-derives state from the DB exactly
    // like processDriveWatchFolder — occupied = campaign rows from todayStart,
    // lastScheduledAt = MAX scheduledAt. Carry poll-1's rows forward. ──
    const ctx2 = intervalFolderCtx();
    ctx2.db.posts = ctx1.db.posts.map((p) => ({ ...p }));
    const reserving = ctx2.db.posts.filter(
      (p) => p.scheduledAt.getTime() >= todayStart.getTime(),
    );
    ctx2.occupiedSlotKeys = new Set(
      reserving.map((p) => slotKey(p.scheduledAt)),
    );
    ctx2.lastScheduledAt = new Date(
      Math.max(...ctx2.db.posts.map((p) => p.scheduledAt.getTime())),
    );

    const r3 = await ingestFile(ctx2, "vid-3", "C.mp4");
    const r4 = await ingestFile(ctx2, "vid-4", "D.mp4");
    const row3 = ctx2.db.posts.find((p) => p.id === r3.postId)!;
    const row4 = ctx2.db.posts.find((p) => p.id === r4.postId)!;
    // Continues the sequence: 21:00 today, then next-day 09:00 — no collision
    // with poll 1's 13:00 / 17:00.
    expect(row3.scheduledAt.toISOString()).toBe("2026-06-14T21:00:00.000Z");
    expect(row4.scheduledAt.toISOString()).toBe("2026-06-15T09:00:00.000Z");
    const all = ctx2.db.posts.map((p) => p.scheduledAt.toISOString());
    expect(new Set(all).size).toBe(all.length); // no duplicate scheduledAt
  });
});
