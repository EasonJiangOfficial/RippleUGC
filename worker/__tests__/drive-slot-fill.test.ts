/**
 * "Drive fills your plan" — worker-flow tests for the slot-fill ingest path
 * (worker/index.ts fillPlannedSlot + dispatchDriveImportedPost wiring).
 *
 * Mirrors the worker's fill flow against an in-memory DB (the established
 * drive-watch test pattern), driving the REAL decision functions:
 *   - lib/drive/slot-fill.ts (claim orchestration + caption/hashtags/schedule)
 *   - lib/drive/schedule-time.ts (getNextScheduleTime for moved slots)
 *
 * Covers: caption/targets precedence, approval-path parity with the new-row
 * ingest, the just-passed-time move, the released claim when nothing is
 * publishable, and the no-slot → new-row fallback.
 */
import { describe, it, expect } from "vitest";
import {
  claimEarliestOpenSlot,
  resolveFillCaption,
  resolveFillHashtags,
  resolveFillSchedule,
  type SlotFillStore,
  type OpenSlotQueryArgs,
  type ClaimSlotArgs,
} from "@/lib/drive/slot-fill";
import { getNextScheduleTime, slotKey } from "@/lib/drive/schedule-time";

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
}

interface DbTarget {
  id: string;
  scheduledPostId: string;
  connectedAccountId: string;
  status: string;
}

interface Db {
  posts: DbPost[];
  targets: DbTarget[];
}

function makeDb(): Db {
  return { posts: [], targets: [] };
}

function addPlannedRow(db: Db, overrides: Partial<DbPost> = {}): DbPost {
  const post: DbPost = {
    id: `post-${db.posts.length + 1}`,
    campaignId: "camp-1",
    userId: "user-1",
    videoId: null,
    status: "SCHEDULED",
    description: "",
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
            p.scheduledAt.getTime() >= where.scheduledAt.gte.getTime(),
        )
        .sort(
          (a, b) =>
            a.scheduledAt.getTime() - b.scheduledAt.getTime() ||
            a.createdAt.getTime() - b.createdAt.getTime(),
        )
        .slice(0, args.take)
        .map((p) => ({
          id: p.id,
          description: p.description,
          hashtags: p.hashtags,
          scheduledAt: p.scheduledAt,
          targets: db.targets
            .filter((t) => t.scheduledPostId === p.id)
            .map((t) => ({ id: t.id })),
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
  campaign: { dailyVideos: number; defaultHashtags: string | null };
}

interface TargetSeed {
  connectedAccountId: string;
  status: "PENDING_APPROVAL" | "SCHEDULED";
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
    ctx.remindersEnqueued.push(post.id);
  }
}

/** Mirror of worker/index.ts fillPlannedSlot (same op order + decisions). */
async function fillPlannedSlot(
  ctx: FillContext,
  videoId: string,
  filenameCaption: string,
): Promise<{ postId: string; scheduledAt: Date; moved: boolean } | null> {
  const store = storeFor(ctx.db);
  const status = ctx.needsApproval ? "PENDING_APPROVAL" : "SCHEDULED";

  const claimed = await claimEarliestOpenSlot(store, {
    campaignId: ctx.folder.campaignId,
    userId: ctx.folder.userId,
    videoId,
    now: NOW,
  });
  if (!claimed) return null;

  const hasOwnTargets = claimed.targets.length > 0;
  if (!hasOwnTargets && ctx.targetSeeds.length === 0) {
    // Release the claim so the new-row path handles cleanup.
    const row = ctx.db.posts.find((p) => p.id === claimed.id)!;
    if (row.videoId === videoId) {
      row.videoId = null;
      row.filledFromDriveAt = null;
    }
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

  const row = ctx.db.posts.find((p) => p.id === claimed.id)!;
  row.description = resolveFillCaption(claimed.description, filenameCaption);
  row.hashtags = resolveFillHashtags(
    claimed.hashtags,
    ctx.folder.campaign.defaultHashtags,
  );
  row.status = status;
  if (moved) row.scheduledAt = scheduledAt;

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

  await dispatch(ctx, row, scheduledAt);
  return { postId: claimed.id, scheduledAt, moved };
}

/** Mirror of the new-row fallback (relevant fields only). */
async function createNewRow(
  ctx: FillContext,
  videoId: string,
  filenameCaption: string,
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
    description: filenameCaption,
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
  return post;
}

/** Full per-file ingest mirror: fill first, else new row. */
async function ingestFile(
  ctx: FillContext,
  videoId: string,
  filenameCaption: string,
): Promise<{ kind: "filled" | "new-row"; postId: string }> {
  const filled = await fillPlannedSlot(ctx, videoId, filenameCaption);
  if (filled) return { kind: "filled", postId: filled.postId };
  const post = await createNewRow(ctx, videoId, filenameCaption);
  return { kind: "new-row", postId: post.id };
}

// ─── Caption / hashtags precedence ───────────────────────────────────────────

describe("fill precedence — caption and hashtags", () => {
  it("keeps the planned row's caption; Drive filename is ignored", async () => {
    const ctx = makeContext();
    const row = addPlannedRow(ctx.db, { description: "Planned hook line" });
    const result = await fillPlannedSlot(ctx, "vid-1", "drive-filename");
    expect(result?.postId).toBe(row.id);
    expect(row.description).toBe("Planned hook line");
  });

  it("uses the Drive filename caption only when the row has none", async () => {
    const ctx = makeContext();
    const row = addPlannedRow(ctx.db, { description: "" });
    await fillPlannedSlot(ctx, "vid-1", "drive-filename");
    expect(row.description).toBe("drive-filename");
  });

  it("keeps row hashtags; falls back to campaign defaults when empty", async () => {
    const ctx = makeContext();
    const withTags = addPlannedRow(ctx.db, {
      hashtags: "#mine",
      scheduledAt: new Date(NOW.getTime() + 1 * HOUR),
    });
    const withoutTags = addPlannedRow(ctx.db, {
      hashtags: null,
      scheduledAt: new Date(NOW.getTime() + 2 * HOUR),
    });
    await fillPlannedSlot(ctx, "vid-1", "f1");
    await fillPlannedSlot(ctx, "vid-2", "f2");
    expect(withTags.hashtags).toBe("#mine");
    expect(withoutTags.hashtags).toBe("#default");
  });
});

// ─── Targets precedence ──────────────────────────────────────────────────────

describe("fill precedence — targets", () => {
  it("keeps the row's own targets (status aligned), folder accounts ignored", async () => {
    const ctx = makeContext();
    const row = addPlannedRow(ctx.db);
    ctx.db.targets.push({
      id: "t-own",
      scheduledPostId: row.id,
      connectedAccountId: "acc-row",
      status: "SCHEDULED",
    });
    await fillPlannedSlot(ctx, "vid-1", "f");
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
    const row = addPlannedRow(ctx.db);
    await fillPlannedSlot(ctx, "vid-1", "f");
    const targets = ctx.db.targets.filter((t) => t.scheduledPostId === row.id);
    expect(targets.map((t) => t.connectedAccountId).sort()).toEqual([
      "acc-f1",
      "acc-f2",
    ]);
  });

  it("releases the claim when neither row nor folder yields a target (new-row cleanup path)", async () => {
    const ctx = makeContext({ targetSeeds: [] });
    const row = addPlannedRow(ctx.db);
    const result = await fillPlannedSlot(ctx, "vid-1", "f");
    expect(result).toBeNull();
    // Claim fully reverted: the planned row is untouched and still open.
    expect(row.videoId).toBeNull();
    expect(row.filledFromDriveAt).toBeNull();
    expect(row.status).toBe("SCHEDULED");
    expect(row.description).toBe("");
  });
});

// ─── Approval-path parity ────────────────────────────────────────────────────

describe("approval path parity with the new-row ingest", () => {
  it("auto-approve: filled row goes SCHEDULED, publish job + reminder enqueued", async () => {
    const ctx = makeContext({ needsApproval: false });
    const row = addPlannedRow(ctx.db);
    await fillPlannedSlot(ctx, "vid-1", "f");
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
    const row = addPlannedRow(ctx.db);
    await fillPlannedSlot(ctx, "vid-1", "f");
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(row.publishJobId).toBeNull();
    expect(ctx.publishEnqueued).toHaveLength(0);
    expect(ctx.remindersEnqueued).toHaveLength(0);
    expect(ctx.approvalNotified).toEqual([row.id]);
  });

  it("held: the row's targets are aligned to PENDING_APPROVAL too", async () => {
    const ctx = makeContext({ needsApproval: true });
    const row = addPlannedRow(ctx.db);
    ctx.db.targets.push({
      id: "t-own",
      scheduledPostId: row.id,
      connectedAccountId: "acc-row",
      status: "SCHEDULED",
    });
    await fillPlannedSlot(ctx, "vid-1", "f");
    expect(ctx.db.targets[0].status).toBe("PENDING_APPROVAL");
  });

  it("held + ON_SITE mode: no bot notify (surfaces in the on-site queue), still held", async () => {
    const ctx = makeContext({ needsApproval: true, approvalMode: "ON_SITE" });
    const row = addPlannedRow(ctx.db);
    await fillPlannedSlot(ctx, "vid-1", "f");
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(ctx.approvalNotified).toHaveLength(0);
    expect(ctx.publishEnqueued).toHaveLength(0);
  });

  it("new-row fallback behaves identically (parity pin): held row gets no publish job", async () => {
    const ctx = makeContext({ needsApproval: true });
    const result = await ingestFile(ctx, "vid-1", "f");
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
    const row = addPlannedRow(ctx.db, { scheduledAt: at });
    const result = await fillPlannedSlot(ctx, "vid-1", "f");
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
      scheduledAt: new Date(NOW.getTime() - 2 * HOUR), // passed, inside grace
    });
    const result = await fillPlannedSlot(ctx, "vid-1", "f");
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
      scheduledAt: new Date(NOW.getTime() - 1 * HOUR),
    });
    const result = await fillPlannedSlot(ctx, "vid-1", "f");
    expect(result?.moved).toBe(true);
    expect(row.scheduledAt.toISOString()).toBe("2026-06-14T18:00:00.000Z");
  });
});

// ─── No-slot fallback + batch behavior ───────────────────────────────────────

describe("no open slot → new row (existing behavior preserved)", () => {
  it("creates a new row with filename caption + folder targets + campaign hashtags", async () => {
    const ctx = makeContext();
    const result = await ingestFile(ctx, "vid-1", "my-drive-video");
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

  it("a batch fills open slots first, then overflows into new rows", async () => {
    const ctx = makeContext();
    const slot1 = addPlannedRow(ctx.db, {
      scheduledAt: new Date(NOW.getTime() + 1 * HOUR),
    });
    const slot2 = addPlannedRow(ctx.db, {
      scheduledAt: new Date(NOW.getTime() + 2 * HOUR),
    });

    const r1 = await ingestFile(ctx, "vid-1", "f1");
    const r2 = await ingestFile(ctx, "vid-2", "f2");
    const r3 = await ingestFile(ctx, "vid-3", "f3");

    expect(r1).toEqual({ kind: "filled", postId: slot1.id });
    expect(r2).toEqual({ kind: "filled", postId: slot2.id });
    expect(r3.kind).toBe("new-row");
    expect(slot1.videoId).toBe("vid-1");
    expect(slot2.videoId).toBe("vid-2");
    // Every dispatched post got exactly one publish job.
    expect(ctx.publishEnqueued.map((p) => p.postId).sort()).toEqual(
      [slot1.id, slot2.id, r3.postId].sort(),
    );
  });

  it("campaigns without planned rows are untouched: fill is a no-op, new row created", async () => {
    const ctx = makeContext();
    // A planned row in ANOTHER campaign must not be touched.
    const foreign = addPlannedRow(ctx.db, { campaignId: "camp-other" });
    const result = await ingestFile(ctx, "vid-1", "f");
    expect(result.kind).toBe("new-row");
    expect(foreign.videoId).toBeNull();
    expect(foreign.status).toBe("SCHEDULED");
  });

  it("filled rows carry the filledFromDriveAt provenance marker", async () => {
    const ctx = makeContext();
    const row = addPlannedRow(ctx.db);
    await ingestFile(ctx, "vid-1", "f");
    expect(row.filledFromDriveAt).toEqual(NOW);
  });
});
