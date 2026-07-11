/**
 * Ultra Inc 8 — dedupe migration + P2002 no-op + the editor→VA seam.
 *
 * Test-author area: dedupe-migration. Three adversarial layers:
 *
 *  1. MIGRATION (file-based): 20260708140000_ultra_inc8_video_drive_dedupe is
 *     additive-only, sorts AFTER every other migration, and its CREATE UNIQUE
 *     INDEX is derived from (and therefore consistent with) the schema's
 *     `@@unique([userId, driveFileId])` on Video — Prisma's default index name
 *     and column order. If either side drifts, `migrate deploy` and the
 *     generated client disagree and P2002 dedupe silently dies.
 *
 *  2. P2002 → already-imported NO-OP (real route, mocked deps): a re-import of
 *     the same (userId, driveFileId) into POST /api/videos/from-drive-batch
 *     must surface a per-file "already imported" error, create NO ScheduledPost,
 *     enqueue NO publish job, consume NO plan usage, and free the duplicate
 *     upload. A non-P2002 create failure must NOT be masked as already-imported.
 *
 *  3. THE SEAM (real importUltraReadyFile + real getVaApprovalQueue over ONE
 *     honest in-memory prisma fake): the attach must put the row into EXACTLY
 *     the state the VA approval queue's predicate (status PENDING_APPROVAL +
 *     creativePhase FEEDBACK + editorState DONE + brand-sponsored campaign)
 *     selects — the fake findMany EVALUATES the where clause against stored
 *     rows, so a wrong write on either side makes these tests fail. Includes
 *     double-import (already-filled hold, videoId never overwritten), CAS-race
 *     rollback, no-targets rollback, rail B9 (no publishJobId / scheduledAt
 *     writes ever), and the revision-loop re-entry.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { NextRequest } from "next/server";

// ─── Shared mocks (one vi.mock per module for the whole file) ────────────────

const db = vi.hoisted(() => ({
  scheduledPost: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    updateMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  postTarget: { count: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
  editTask: { updateMany: vi.fn() },
  // The attach path locks + re-reads the post row and settles its edit breaks
  // (lib/editor/locked-post.ts, added with the break/net-time state machine).
  editBreak: { findMany: vi.fn(), updateMany: vi.fn() },
  video: { create: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  campaign: { findFirst: vi.fn() },
  // Inc 5b: the batch route loads the creator's effective plan to gate the
  // ULTRA VA-grid snap. Non-ULTRA (null → not managed) keeps the raw time, so
  // these dedupe cases are unaffected.
  user: { findUnique: vi.fn().mockResolvedValue(null) },
  // `SELECT ... FOR UPDATE` row lock taken by lockEditPostRow.
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const storageMocks = vi.hoisted(() => ({
  uploadBuffer: vi.fn(),
  deleteStorageObject: vi.fn(),
  createSignedDownloadUrl: vi.fn(),
}));
vi.mock("@/lib/storage", () => storageMocks);

const holdMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/drive/ready-import-hold", () => ({
  recordReadyImportHold: holdMock,
}));

const queueMocks = vi.hoisted(() => ({
  postQueueAdd: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: queueMocks.postQueueAdd },
  enqueuePostReminder: queueMocks.enqueuePostReminder,
}));

const warmupMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: warmupMock,
}));

const notifyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: notifyMock }));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn().mockResolvedValue({ userId: "user-1", error: null }),
}));

const planMocks = vi.hoisted(() => ({
  requireProUser: vi.fn(),
  canCreatePost: vi.fn(),
  incrementPostUsage: vi.fn(),
  // Inc 5b: consumed by the batch route's plan load + snap gate.
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: vi.fn().mockReturnValue("PRO"),
}));
vi.mock("@/lib/plan", () => planMocks);

const rateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: rateLimitMock }));

import { importUltraReadyFile } from "@/lib/drive/ready-attach";
import type { UltraReadyImportInput } from "@/lib/drive/ready-attach";
import { getVaApprovalQueue } from "@/lib/va/approval-queue";
import { POST } from "@/app/api/videos/from-drive-batch/route";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "prisma/migrations");
const INC8_MIGRATION = "20260708140000_ultra_inc8_video_drive_dedupe";

afterEach(() => {
  vi.unstubAllGlobals();
});

// ═════════════════════════════════════════════════════════════════════════════
// 1. Migration: additive-only + schema ↔ SQL consistency
// ═════════════════════════════════════════════════════════════════════════════

/** SQL statements with `--` comment lines stripped. */
function migrationStatements(): string[] {
  const sql = fs.readFileSync(
    path.join(MIGRATIONS_DIR, INC8_MIGRATION, "migration.sql"),
    "utf8",
  );
  const noComments = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  return noComments
    .split(";")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s.length > 0);
}

/** The Video model block of prisma/schema.prisma. */
function videoModelBlock(): string {
  const schema = fs.readFileSync(
    path.join(REPO_ROOT, "prisma/schema.prisma"),
    "utf8",
  );
  const match = /model Video \{([\s\S]*?)\n\}/.exec(schema);
  expect(match, "schema.prisma must contain a Video model").not.toBeNull();
  return match![1];
}

describe("Inc 8 dedupe migration — additive-only + schema/SQL consistency", () => {
  it("schema declares @@unique([userId, driveFileId]) on Video and keeps @@index([driveFileId])", () => {
    const block = videoModelBlock();
    expect(block).toMatch(/@@unique\(\[\s*userId\s*,\s*driveFileId\s*\]\)/);
    // The bare lookup index must survive (id-only driveFileId queries).
    expect(block).toMatch(/@@index\(\[\s*driveFileId\s*\]\)/);
  });

  it("migration SQL is EXACTLY the unique index Prisma derives from the schema's @@unique (name + column order)", () => {
    const block = videoModelBlock();
    const unique = /@@unique\(\[([^\]]+)\]\)/.exec(block);
    expect(unique).not.toBeNull();
    const fields = unique![1].split(",").map((f) => f.trim());
    // Prisma default composite-unique index name: <Model>_<f1>_<f2>_key,
    // columns in @@unique declaration order. A different name or order in the
    // SQL = schema/DB drift (validate/diff would flag it on next migrate).
    const expected = `CREATE UNIQUE INDEX "Video_${fields.join("_")}_key" ON "Video"("${fields.join('", "')}")`;

    const statements = migrationStatements();
    expect(statements).toEqual([expected]);
    // Belt-and-braces: the fields really are the Inc 8 pair.
    expect(fields).toEqual(["userId", "driveFileId"]);
  });

  it("migration is additive-only (no DROP/ALTER/RENAME/UPDATE/DELETE/TRUNCATE/INSERT)", () => {
    for (const stmt of migrationStatements()) {
      expect(stmt).toMatch(/^CREATE UNIQUE INDEX /);
      expect(stmt).not.toMatch(
        /\b(DROP|ALTER|RENAME|UPDATE|DELETE|TRUNCATE|INSERT)\b/i,
      );
    }
  });

  it("migration timestamp is unique repo-wide (deterministic deploy order)", () => {
    // NOTE deliberately durable: migrations authored AFTER Inc 8 are expected
    // to sort later — asserting "Inc 8 is the newest migration" would
    // time-bomb the suite on the first later increment (it did: #707's
    // 20260708150000 landed on main after this file was authored). The real
    // invariant is that no OTHER migration shares Inc 8's exact 14-digit
    // timestamp, which is what would make `migrate deploy` order ambiguous.
    const dirs = fs
      .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d{14}_/.test(d.name))
      .map((d) => d.name)
      .sort();
    expect(dirs).toContain(INC8_MIGRATION);
    const inc8Ts = INC8_MIGRATION.slice(0, 14);
    const sameTs = dirs.filter(
      (d) => d !== INC8_MIGRATION && d.slice(0, 14) === inc8Ts,
    );
    expect(sameTs).toEqual([]);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. P2002 → already-imported no-op (real from-drive-batch route)
// ═════════════════════════════════════════════════════════════════════════════

const USER_ID = "user-1";
const ACCOUNT_ID = "acct-instagram-1";
const DRIVE_FILE_ID = "abcdef1234567890";

/** Minimal valid MP4 head (ftyp box) + padding, passes the integrity gate. */
function fakeMp4(totalBytes = 2048): Buffer {
  const head = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
  ]);
  return Buffer.concat([head, Buffer.alloc(Math.max(0, totalBytes - head.length))]);
}

function driveResponse(buffer: Buffer): Response {
  const headers: Record<string, string> = {
    "content-type": "video/mp4",
    "content-length": String(buffer.length),
  };
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    arrayBuffer: async () =>
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
  } as unknown as Response;
}

function batchRequest(): NextRequest {
  return new NextRequest("http://localhost/api/videos/from-drive-batch", {
    method: "POST",
    body: JSON.stringify({
      files: [
        {
          driveFileId: DRIVE_FILE_ID,
          filename: "clip.mp4",
          description: "",
          scheduledAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          campaignId: "camp-1",
          accountIds: [ACCOUNT_ID],
        },
      ],
    }),
    headers: { "content-type": "application/json" },
  });
}

/** A realistic PrismaClientKnownRequestError shape for the dedupe unique. */
function p2002(): Error {
  return Object.assign(
    new Error(
      "Unique constraint failed on the fields: (`userId`,`driveFileId`)",
    ),
    { code: "P2002", meta: { target: ["userId", "driveFileId"] } },
  );
}

describe("POST /api/videos/from-drive-batch — re-import P2002 is an already-imported no-op", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    planMocks.requireProUser.mockResolvedValue({ userId: USER_ID, error: null });
    planMocks.canCreatePost.mockResolvedValue({ allowed: true });
    planMocks.incrementPostUsage.mockResolvedValue(undefined);
    rateLimitMock.mockResolvedValue({ allowed: true });
    db.connectedAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID, userId: USER_ID, platform: "INSTAGRAM", username: "ig_user" },
    ]);
    db.campaign.findFirst.mockResolvedValue({
      id: "camp-1",
      brandId: null,
      name: "Own campaign",
      requireApproval: false,
      approvalMode: "NONE",
      brand: null,
    });
    storageMocks.uploadBuffer.mockResolvedValue(undefined);
    storageMocks.deleteStorageObject.mockResolvedValue(undefined);
    db.scheduledPost.create.mockResolvedValue({ id: "post-1" });
    db.scheduledPost.update.mockResolvedValue({ id: "post-1" });
    queueMocks.postQueueAdd.mockResolvedValue(undefined);
    queueMocks.enqueuePostReminder.mockResolvedValue(undefined);
    warmupMock.mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(driveResponse(fakeMp4())));
  });

  it("P2002 on video.create → per-file 'already imported' error, NO post/job/usage, duplicate upload freed", async () => {
    db.video.create.mockRejectedValue(p2002());

    const res = await POST(batchRequest());
    const json = (await res.json()) as {
      results: Array<{ status: string; error?: string; videoId: string; postId: string }>;
    };

    expect(res.status).toBe(200);
    expect(json.results).toHaveLength(1);
    expect(json.results[0].status).toBe("error");
    expect(json.results[0].error).toMatch(/already imported/i);
    expect(json.results[0].error).toContain("clip.mp4");
    expect(json.results[0].postId).toBe("");

    // The dedupe loser must not schedule, enqueue, or consume the plan cap.
    expect(db.scheduledPost.create).not.toHaveBeenCalled();
    expect(queueMocks.postQueueAdd).not.toHaveBeenCalled();
    expect(queueMocks.enqueuePostReminder).not.toHaveBeenCalled();
    expect(warmupMock).not.toHaveBeenCalled();
    expect(planMocks.incrementPostUsage).not.toHaveBeenCalled();

    // The duplicate S3 object (uploaded BEFORE the create) must be freed —
    // and it must be the exact path that was uploaded.
    expect(storageMocks.uploadBuffer).toHaveBeenCalledTimes(1);
    const uploadedPath = storageMocks.uploadBuffer.mock.calls[0][0] as string;
    expect(storageMocks.deleteStorageObject).toHaveBeenCalledTimes(1);
    expect(storageMocks.deleteStorageObject).toHaveBeenCalledWith(uploadedPath);
  });

  it("video.create persists BOTH dedupe key halves (userId + driveFileId)", async () => {
    db.video.create.mockResolvedValue({ id: "vid-1" });

    await POST(batchRequest());

    expect(db.video.create).toHaveBeenCalledTimes(1);
    const arg = db.video.create.mock.calls[0][0] as {
      data: { userId: string; driveFileId: string };
    };
    expect(arg.data.userId).toBe(USER_ID);
    expect(arg.data.driveFileId).toBe(DRIVE_FILE_ID);
  });

  it("a NON-P2002 create failure is not masked as already-imported (but still frees the upload)", async () => {
    db.video.create.mockRejectedValue(
      Object.assign(new Error("db connection lost"), { code: "P1001" }),
    );

    const res = await POST(batchRequest());
    const json = (await res.json()) as {
      results: Array<{ status: string; error?: string }>;
    };

    expect(json.results[0].status).toBe("error");
    expect(json.results[0].error).not.toMatch(/already imported/i);
    expect(json.results[0].error).toBe("db connection lost");
    expect(db.scheduledPost.create).not.toHaveBeenCalled();
    expect(storageMocks.deleteStorageObject).toHaveBeenCalledTimes(1);
  });

  // Fix #4: Video.storagePath is ALSO @unique. A storagePath P2002 must NEVER be
  // classified as already-imported — only the (userId, driveFileId) composite is.
  it("a storagePath P2002 is NOT already-imported — surfaces its own error, never masked", async () => {
    db.video.create.mockRejectedValue(
      Object.assign(
        new Error("Unique constraint failed on the fields: (`storagePath`)"),
        { code: "P2002", meta: { target: ["storagePath"] } },
      ),
    );

    const res = await POST(batchRequest());
    const json = (await res.json()) as {
      results: Array<{ status: string; error?: string }>;
    };

    expect(json.results[0].status).toBe("error");
    expect(json.results[0].error).not.toMatch(/already imported/i);
    expect(json.results[0].error).toMatch(/storagePath/i);
    expect(db.scheduledPost.create).not.toHaveBeenCalled();
    // (Batch route uploads to a FRESH cuid path, so freeing this tick's orphan is
    // safe here — unlike the worker, where a storagePath clash must NOT delete.)
  });

  it("the index-name shape of the dedupe P2002 is still recognized as already-imported", async () => {
    db.video.create.mockRejectedValue(
      Object.assign(
        new Error("Unique constraint failed"),
        { code: "P2002", meta: { target: "Video_userId_driveFileId_key" } },
      ),
    );

    const res = await POST(batchRequest());
    const json = (await res.json()) as {
      results: Array<{ status: string; error?: string }>;
    };

    expect(json.results[0].status).toBe("error");
    expect(json.results[0].error).toMatch(/already imported/i);
    expect(db.scheduledPost.create).not.toHaveBeenCalled();
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. The seam: importUltraReadyFile → getVaApprovalQueue (honest store)
// ═════════════════════════════════════════════════════════════════════════════

interface StoreRow {
  id: string;
  userId: string;
  campaignId: string | null;
  videoId: string | null;
  status: string;
  creativePhase: string;
  editorState: string;
  hashtags: string | null;
  description: string | null;
  ultraScriptDroppedAt: Date | null;
  scheduledAt: Date;
  createdAt: Date;
  vaSentToBrandAt: Date | null;
  vaDecidedAt: Date | null;
  editDoneAt: Date | null;
  filledFromDriveAt: Date | null;
  publishJobId: string | null;
}

interface StoreTarget {
  scheduledPostId: string;
  connectedAccountId: string;
  status: string;
}

interface StoreEditTask {
  id: string;
  scheduledPostId: string;
  status: string;
  submittedAt: Date | null;
}

interface Store {
  posts: StoreRow[];
  targets: StoreTarget[];
  editTasks: StoreEditTask[];
  videos: Record<string, { id: string; filename: string; storagePath: string }>;
  campaigns: Record<
    string,
    {
      id: string;
      name: string;
      brandContactNote: string | null;
      brandId: string | null;
      brand: { name: string; orgType: string } | null;
    }
  >;
  users: Record<string, { id: string; name: string | null; plan?: string }>;
  accounts: Record<string, { platform: string; username: string | null }>;
}

const NOW = new Date("2026-07-08T12:00:00.000Z");
const CREATOR = "creator-1";
const ROW_ID = "ab12cdw8h2k4m6p9"; // cuid-ish, starts with the RUGC code ab12cd
const FILE_NAME = "RUGC-AB12CD hook v3.mp4";

let store: Store;
/** Every data key ever written through scheduledPost.updateMany (rail B9). */
let writtenPostKeys: Set<string>;

function baseRow(overrides: Partial<StoreRow> = {}): StoreRow {
  return {
    id: ROW_ID,
    userId: CREATOR,
    campaignId: "camp-ultra",
    videoId: null,
    status: "SCHEDULED",
    creativePhase: "EDITING",
    editorState: "IN_PROGRESS",
    hashtags: null,
    description: "script caption — day 3 hook",
    ultraScriptDroppedAt: new Date("2026-07-07T09:00:00.000Z"),
    scheduledAt: new Date("2026-07-10T15:00:00.000Z"),
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    vaSentToBrandAt: null,
    vaDecidedAt: null,
    editDoneAt: null,
    filledFromDriveAt: null,
    publishJobId: null,
    ...overrides,
  };
}

function freshStore(): Store {
  return {
    posts: [baseRow()],
    targets: [],
    editTasks: [
      { id: "et-1", scheduledPostId: ROW_ID, status: "CLAIMED", submittedAt: null },
    ],
    videos: {
      v1: { id: "v1", filename: FILE_NAME, storagePath: `${CREATOR}/v1.mp4` },
      v2: { id: "v2", filename: FILE_NAME, storagePath: `${CREATOR}/v2.mp4` },
      v3: { id: "v3", filename: FILE_NAME, storagePath: `${CREATOR}/v3.mp4` },
    },
    campaigns: {
      "camp-ultra": {
        id: "camp-ultra",
        name: "Nike Summer",
        brandContactNote: null,
        brandId: "brand-1",
        brand: { name: "Nike", orgType: "BRAND" },
      },
      "camp-own": {
        id: "camp-own",
        name: "Own campaign",
        brandContactNote: null,
        brandId: null,
        brand: null,
      },
      "camp-other": {
        id: "camp-other",
        name: "Adidas Winter",
        brandContactNote: null,
        brandId: "brand-2",
        brand: { name: "Adidas", orgType: "BRAND" },
      },
    },
    // CREATOR is an ULTRA creator — the debranded VA queue is fenced on
    // `user: { plan: ULTRA }` (defense-in-depth), so a queued row's creator must
    // be ULTRA to appear (a later downgrade would correctly hide it).
    users: { [CREATOR]: { id: CREATOR, name: "Casey", plan: "ULTRA" } },
    accounts: {
      "acct-ig": { platform: "INSTAGRAM", username: "ig_user" },
      "acct-tt": { platform: "TIKTOK", username: "tt_user" },
    },
  };
}

/**
 * HONEST where evaluation — throws on any unhandled key so a new filter in
 * production code can never silently pass these tests.
 */
function rowMatches(r: StoreRow, where: Record<string, unknown>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    switch (key) {
      case "id": {
        if (typeof cond === "string") {
          if (r.id !== cond) return false;
        } else {
          const c = cond as { startsWith: string };
          if (!r.id.startsWith(c.startsWith)) return false;
        }
        break;
      }
      case "userId": {
        if (typeof cond === "string") {
          if (r.userId !== cond) return false;
        } else {
          const c = cond as { in: readonly string[] };
          if (!c.in.includes(r.userId)) return false;
        }
        break;
      }
      case "status": {
        if (typeof cond === "string") {
          if (r.status !== cond) return false;
        } else {
          const c = cond as { in: readonly string[] };
          if (!c.in.includes(r.status)) return false;
        }
        break;
      }
      case "videoId": {
        if (cond === null) {
          if (r.videoId !== null) return false;
        } else if (r.videoId !== cond) return false;
        break;
      }
      case "creativePhase": {
        if (r.creativePhase !== cond) return false;
        break;
      }
      case "editorState": {
        if (r.editorState !== cond) return false;
        break;
      }
      case "ultraScriptDroppedAt": {
        const c = cond as { not: null };
        if (c.not === null && r.ultraScriptDroppedAt === null) return false;
        break;
      }
      case "OR": {
        // Prisma OR: at least one sub-where must match (evaluated honestly —
        // the re-gate #2 CAS carries the phase whitelist through this key).
        const branches = cond as Array<Record<string, unknown>>;
        if (!branches.some((branch) => rowMatches(r, branch))) return false;
        break;
      }
      case "campaign": {
        const c = cond as {
          brandId?: { not: null };
          brand?: { orgType?: { not: string } };
        };
        const campaign = r.campaignId ? store.campaigns[r.campaignId] : undefined;
        if (!campaign) return false;
        if (c.brandId?.not === null && campaign.brandId === null) return false;
        if (c.brand?.orgType) {
          if (!campaign.brand) return false;
          if (campaign.brand.orgType === c.brand.orgType.not) return false;
        }
        break;
      }
      case "user": {
        // Debrand R4: the VA queue is fenced on the creator's plan
        // (`user: { plan: ULTRA }`). Evaluate it against the joined user.
        const c = cond as { plan?: string };
        const u = store.users[r.userId];
        if (c.plan !== undefined && (!u || u.plan !== c.plan)) return false;
        break;
      }
      default:
        throw new Error(`fake prisma: unhandled scheduledPost where key "${key}"`);
    }
  }
  return true;
}

/** Materialize relations the approval queue selects. */
function materialize(r: StoreRow) {
  const campaign = r.campaignId ? store.campaigns[r.campaignId] ?? null : null;
  return {
    ...r,
    user: store.users[r.userId] ?? { id: r.userId, name: null },
    campaign: campaign
      ? {
          id: campaign.id,
          name: campaign.name,
          brandContactNote: campaign.brandContactNote,
          // brandId + brand.orgType back the queue's isBrandSponsored derivation.
          brandId: campaign.brandId,
          brand: campaign.brand
            ? { name: campaign.brand.name, orgType: campaign.brand.orgType }
            : null,
        }
      : null,
    video: r.videoId ? store.videos[r.videoId] ?? null : null,
    targets: store.targets
      .filter((t) => t.scheduledPostId === r.id)
      .map((t) => ({ connectedAccount: store.accounts[t.connectedAccountId] ?? null })),
  };
}

function installSeamStore(): void {
  store = freshStore();
  writtenPostKeys = new Set();

  db.scheduledPost.findMany.mockImplementation(
    async (args: {
      where: Record<string, unknown>;
      orderBy?: { scheduledAt?: string };
      take?: number;
    }) => {
      let rows = store.posts.filter((r) => rowMatches(r, args.where));
      if (args.orderBy?.scheduledAt === "asc") {
        rows = [...rows].sort(
          (a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime(),
        );
      }
      if (typeof args.take === "number") rows = rows.slice(0, args.take);
      return rows.map(materialize);
    },
  );

  db.scheduledPost.updateMany.mockImplementation(
    async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const matched = store.posts.filter((r) => rowMatches(r, args.where));
      for (const key of Object.keys(args.data)) writtenPostKeys.add(key);
      for (const r of matched) Object.assign(r, args.data);
      return { count: matched.length };
    },
  );

  db.postTarget.count.mockImplementation(
    async (args: { where: { scheduledPostId: string } }) =>
      store.targets.filter((t) => t.scheduledPostId === args.where.scheduledPostId)
        .length,
  );
  db.postTarget.createMany.mockImplementation(
    async (args: { data: StoreTarget[] }) => {
      for (const t of args.data) store.targets.push({ ...t });
      return { count: args.data.length };
    },
  );
  db.postTarget.updateMany.mockImplementation(
    async (args: {
      where: { scheduledPostId: string };
      data: { status: string };
    }) => {
      const matched = store.targets.filter(
        (t) => t.scheduledPostId === args.where.scheduledPostId,
      );
      for (const t of matched) t.status = args.data.status;
      return { count: matched.length };
    },
  );

  db.editTask.updateMany.mockImplementation(
    async (args: {
      where: { scheduledPostId: string; status: { in: readonly string[] } };
      data: { status: string; submittedAt: Date };
    }) => {
      const matched = store.editTasks.filter(
        (t) =>
          t.scheduledPostId === args.where.scheduledPostId &&
          args.where.status.in.includes(t.status),
      );
      for (const t of matched) {
        t.status = args.data.status;
        t.submittedAt = args.data.submittedAt;
      }
      return { count: matched.length };
    },
  );

  // The attach path's row lock + locked re-read. `$queryRaw` is the bare
  // `SELECT ... FOR UPDATE`; the re-read must see live store state so the
  // pre-CAS editorState decides whether the attach accounts for break time.
  db.$queryRaw.mockResolvedValue([]);
  db.scheduledPost.findUnique.mockImplementation(
    async (args: { where: { id: string } }) =>
      store.posts.find((p) => p.id === args.where.id) ?? null,
  );
  // No breaks in these dedupe seams: the attach closes nothing and the
  // accumulators stay at their defaults.
  db.editBreak.findMany.mockResolvedValue([]);
  db.editBreak.updateMany.mockResolvedValue({ count: 0 });

  // Real transactional semantics: snapshot before, restore on throw. The
  // no-targets / CAS-abort tests FAIL if the attach code stops running its
  // writes inside one transaction.
  db.$transaction.mockImplementation(
    async (fn: (tx: typeof db) => Promise<unknown>) => {
      const snapshot = structuredClone(store);
      try {
        return await fn(db);
      } catch (err) {
        store = snapshot;
        throw err;
      }
    },
  );

  holdMock.mockResolvedValue(undefined);
  storageMocks.createSignedDownloadUrl.mockResolvedValue(
    "https://signed.example/preview",
  );
}

function importInput(
  overrides: Partial<UltraReadyImportInput> = {},
): UltraReadyImportInput {
  return {
    videoId: "v1",
    fileName: FILE_NAME,
    folderId: "dwf-1",
    creatorUserId: CREATOR,
    campaignId: "camp-ultra",
    campaignDefaultHashtags: "#nike #ad",
    targetSeeds: [
      { connectedAccountId: "acct-ig" },
      { connectedAccountId: "acct-tt" },
    ] as UltraReadyImportInput["targetSeeds"],
    now: NOW,
    ...overrides,
  };
}

function theRow(): StoreRow {
  const r = store.posts.find((p) => p.id === ROW_ID);
  expect(r).toBeDefined();
  return r!;
}

describe("Inc 8 seam — editor READY upload → VA approval queue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installSeamStore();
  });

  it("an unattached script row (SCHEDULED, videoId null) is NOT in the VA queue", async () => {
    expect(await getVaApprovalQueue([CREATOR])).toEqual([]);
  });

  it("attach flips the row into EXACTLY the queue-visible state and the queue lists it", async () => {
    const result = await importUltraReadyFile(importInput());
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });
    expect(holdMock).not.toHaveBeenCalled();

    // Exact row state — the attach contract.
    const row = theRow();
    expect(row.videoId).toBe("v1");
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(row.creativePhase).toBe("FEEDBACK");
    expect(row.editorState).toBe("DONE");
    expect(row.editDoneAt).toEqual(NOW);
    expect(row.filledFromDriveAt).toEqual(NOW);
    // Row hashtags null → campaign defaults resolve in.
    expect(row.hashtags).toBe("#nike #ad");
    // Caption is NEVER the filename for Ultra — the script caption survives.
    expect(row.description).toBe("script caption — day 3 hook");

    // Targets seeded from the folder config, FORCED to PENDING_APPROVAL.
    expect(store.targets).toEqual([
      { connectedAccountId: "acct-ig", scheduledPostId: ROW_ID, status: "PENDING_APPROVAL" },
      { connectedAccountId: "acct-tt", scheduledPostId: ROW_ID, status: "PENDING_APPROVAL" },
    ]);

    // EditTask flipped SUBMITTED (editor forgot to click submit).
    expect(store.editTasks).toEqual([
      { id: "et-1", scheduledPostId: ROW_ID, status: "SUBMITTED", submittedAt: NOW },
    ]);

    // RAIL B9: nothing may schedule/publish here.
    expect(writtenPostKeys.has("publishJobId")).toBe(false);
    expect(writtenPostKeys.has("scheduledAt")).toBe(false);
    expect(row.publishJobId).toBeNull();
    expect(row.scheduledAt).toEqual(new Date("2026-07-10T15:00:00.000Z"));
    expect(db.scheduledPost.create).not.toHaveBeenCalled();
    expect(queueMocks.postQueueAdd).not.toHaveBeenCalled();

    // THE SEAM: the real VA queue predicate now selects the row.
    const queue = await getVaApprovalQueue([CREATOR]);
    expect(queue.map((q) => q.id)).toEqual([ROW_ID]);
    expect(queue[0].video).toEqual({
      id: "v1",
      filename: FILE_NAME,
      videoUrl: "https://signed.example/preview",
    });
    expect(queue[0].caption).toBe("script caption — day 3 hook");
    expect(queue[0].platforms).toEqual([
      { platform: "INSTAGRAM", username: "ig_user" },
      { platform: "TIKTOK", username: "tt_user" },
    ]);
    // And only for an assigned VA — another VA's scope leaks nothing.
    expect(await getVaApprovalQueue(["someone-else"])).toEqual([]);
  });

  it("re-import of the same code after attach → already-filled HOLD; videoId NEVER overwritten; queue unchanged", async () => {
    await importUltraReadyFile(importInput({ videoId: "v1" }));
    const submittedAtAfterFirst = store.editTasks[0].submittedAt;

    // Second tick imported a duplicate Video v2 for the same file/code
    // (worst case: the P2002 marker was somehow bypassed).
    const second = await importUltraReadyFile(importInput({ videoId: "v2" }));
    expect(second).toEqual({ outcome: "held", reason: "already-filled" });

    // FAIL-CLOSED: the first attach is untouchable.
    expect(theRow().videoId).toBe("v1");
    expect(store.targets).toHaveLength(2); // no duplicate targets
    expect(store.editTasks[0].status).toBe("SUBMITTED");
    expect(store.editTasks[0].submittedAt).toEqual(submittedAtAfterFirst);

    // The hold alert names the duplicate video, not the attached one.
    expect(holdMock).toHaveBeenCalledTimes(1);
    expect(holdMock).toHaveBeenCalledWith(
      expect.objectContaining({
        videoId: "v2",
        fileName: FILE_NAME,
        folderId: "dwf-1",
        campaignId: "camp-ultra",
        creatorUserId: CREATOR,
        reason: "already-filled",
      }),
    );

    const queue = await getVaApprovalQueue([CREATOR]);
    expect(queue).toHaveLength(1);
    expect(queue[0].video?.id).toBe("v1");
  });

  it("CAS race (row filled between candidate load and tx) → attach-conflict hold, rival write preserved, full rollback", async () => {
    // The rival tick commits BEFORE our transaction takes its snapshot.
    const inner = db.$transaction.getMockImplementation()!;
    db.$transaction.mockImplementationOnce(async (fn: (tx: typeof db) => Promise<unknown>) => {
      theRow().videoId = "rival-video";
      return inner(fn);
    });

    const result = await importUltraReadyFile(importInput({ videoId: "v1" }));
    expect(result).toEqual({ outcome: "held", reason: "attach-conflict" });

    // Nothing of OUR attach survives; the rival's write does.
    const row = theRow();
    expect(row.videoId).toBe("rival-video");
    expect(row.status).toBe("SCHEDULED");
    expect(row.creativePhase).toBe("EDITING");
    expect(row.editorState).toBe("IN_PROGRESS");
    expect(store.targets).toEqual([]);
    expect(store.editTasks[0]).toMatchObject({ status: "CLAIMED", submittedAt: null });
    expect(holdMock).toHaveBeenCalledWith(
      expect.objectContaining({ videoId: "v1", reason: "attach-conflict" }),
    );
  });

  it("zero target seeds → no-targets hold and the ALREADY-APPLIED CAS rolls back (row stays videoless + queue-invisible)", async () => {
    const result = await importUltraReadyFile(importInput({ targetSeeds: [] }));
    expect(result).toEqual({ outcome: "held", reason: "no-targets" });

    // The CAS ran first inside the tx — the rollback must erase it.
    const row = theRow();
    expect(row.videoId).toBeNull();
    expect(row.status).toBe("SCHEDULED");
    expect(row.creativePhase).toBe("EDITING");
    expect(row.editorState).toBe("IN_PROGRESS");
    expect(store.editTasks[0]).toMatchObject({ status: "CLAIMED", submittedAt: null });
    expect(store.targets).toEqual([]);
    expect(await getVaApprovalQueue([CREATOR])).toEqual([]);
  });

  it("filename without a RUGC code → no-code hold, nothing written", async () => {
    const result = await importUltraReadyFile(
      importInput({ fileName: "final cut v2.mp4" }),
    );
    expect(result).toEqual({ outcome: "held", reason: "no-code" });
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(theRow().videoId).toBeNull();
    expect(holdMock).toHaveBeenCalledWith(
      expect.objectContaining({ videoId: "v1", reason: "no-code" }),
    );
    expect(await getVaApprovalQueue([CREATOR])).toEqual([]);
  });

  it("two rows sharing the code prefix → ambiguous hold, NEITHER row touched", async () => {
    store.posts.push(baseRow({ id: "ab12cdzz99xx77" }));

    const result = await importUltraReadyFile(importInput());
    expect(result).toEqual({ outcome: "held", reason: "ambiguous" });
    expect(store.posts.every((p) => p.videoId === null)).toBe(true);
    expect(store.targets).toEqual([]);
    expect(await getVaApprovalQueue([CREATOR])).toEqual([]);
  });

  it("wrong-campaign folder drop → campaign-mismatch hold (never stamps another brand's accounts)", async () => {
    const result = await importUltraReadyFile(
      importInput({ campaignId: "camp-other" }),
    );
    expect(result).toEqual({ outcome: "held", reason: "campaign-mismatch" });
    expect(theRow().videoId).toBeNull();
    expect(store.targets).toEqual([]);
  });

  it("revision loop: a NEEDS_CHANGES row (PENDING_APPROVAL + video cleared, mid-edit) re-enters the queue on re-import", async () => {
    // requestBrandRevision cleared videoId; NEEDS_CHANGES sent it back to
    // editing (creativePhase EDITING). Status stays PENDING_APPROVAL.
    Object.assign(theRow(), {
      status: "PENDING_APPROVAL",
      videoId: null,
      creativePhase: "EDITING",
      editorState: "IN_PROGRESS",
    });
    expect(await getVaApprovalQueue([CREATOR])).toEqual([]); // FIX 1: mid-revision invisible

    const result = await importUltraReadyFile(importInput({ videoId: "v3" }));
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });

    const queue = await getVaApprovalQueue([CREATOR]);
    expect(queue.map((q) => q.id)).toEqual([ROW_ID]);
    expect(queue[0].video?.id).toBe("v3");
  });

  // Re-gate #2 REPLACED the round-1 "FEEDBACK/DONE → wrong-phase HOLD" test:
  // it pinned broken behavior. FEEDBACK/DONE videoless is the DOCUMENTED Inc 6b
  // submit-before-poll state (pool-submit drives the row there WITHOUT a video;
  // the submit route doc says it "fully reach[es] the queue once the Inc-8
  // READY import attaches the video"). Holding it stranded the delivery — the
  // dedupe marker blocks any retry. This is the gate-demanded INTEGRATION test.
  it("SUBMIT-BEFORE-POLL seam: editor uploads READY then clicks Done first (row FEEDBACK/DONE videoless, task SUBMITTED) → poll import ATTACHES → VA queue", async () => {
    const editorSubmittedAt = new Date("2026-07-08T11:45:00.000Z");
    // pool-submit already ran: row driven to FEEDBACK/DONE (status untouched,
    // still SCHEDULED, no video), EditTask flipped SUBMITTED.
    Object.assign(theRow(), { creativePhase: "FEEDBACK", editorState: "DONE" });
    store.editTasks[0] = {
      id: "et-1",
      scheduledPostId: ROW_ID,
      status: "SUBMITTED",
      submittedAt: editorSubmittedAt,
    };
    expect(await getVaApprovalQueue([CREATOR])).toEqual([]); // no video yet

    const result = await importUltraReadyFile(importInput({ videoId: "v1" }));
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });
    expect(holdMock).not.toHaveBeenCalled();

    // Exact delivered state.
    const row = theRow();
    expect(row.videoId).toBe("v1");
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(row.creativePhase).toBe("FEEDBACK");
    expect(row.editorState).toBe("DONE");
    expect(row.publishJobId).toBeNull(); // rail B9
    // Idempotent EditTask flip: already SUBMITTED → no-op, not an error; the
    // editor's original submittedAt survives.
    expect(store.editTasks[0]).toEqual({
      id: "et-1",
      scheduledPostId: ROW_ID,
      status: "SUBMITTED",
      submittedAt: editorSubmittedAt,
    });

    // The REAL VA-queue predicate now selects the row.
    const queue = await getVaApprovalQueue([CREATOR]);
    expect(queue.map((q) => q.id)).toEqual([ROW_ID]);
    expect(queue[0].video?.id).toBe("v1");
  });

  // Race simulations (re-gate #2): benign phase transitions between the match
  // read and the CAS must ATTACH (OR-form whitelist); only a videoId gain or a
  // non-whitelist drift may hold.
  it("BENIGN race: pool-submit lands between match-read and CAS (→ FEEDBACK/DONE, videoless) → attach still succeeds", async () => {
    const inner = db.$transaction.getMockImplementation()!;
    db.$transaction.mockImplementationOnce(
      async (fn: (tx: typeof db) => Promise<unknown>) => {
        Object.assign(theRow(), { creativePhase: "FEEDBACK", editorState: "DONE" });
        return inner(fn);
      },
    );

    const result = await importUltraReadyFile(importInput({ videoId: "v1" }));
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });
    expect(theRow().videoId).toBe("v1");
    expect(theRow().status).toBe("PENDING_APPROVAL");
    expect(holdMock).not.toHaveBeenCalled();
    expect((await getVaApprovalQueue([CREATOR])).map((q) => q.id)).toEqual([ROW_ID]);
  });

  it("BENIGN race: pool-accept lands between match-read and CAS (NOT_STARTED → EDITING/IN_PROGRESS) → attach still succeeds", async () => {
    Object.assign(theRow(), { creativePhase: "NOT_STARTED", editorState: "NOT_STARTED" });
    const inner = db.$transaction.getMockImplementation()!;
    db.$transaction.mockImplementationOnce(
      async (fn: (tx: typeof db) => Promise<unknown>) => {
        Object.assign(theRow(), { creativePhase: "EDITING", editorState: "IN_PROGRESS" });
        return inner(fn);
      },
    );

    const result = await importUltraReadyFile(importInput({ videoId: "v1" }));
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });
    expect(theRow().videoId).toBe("v1");
    expect(holdMock).not.toHaveBeenCalled();
  });

  it("MUTATION GUARD (OR-form): drift OUT of the whitelist (planner drag → FILMING, videoId still null) → attach-conflict, not attached", async () => {
    // The honest store evaluates the CAS where clause. videoId stays null and
    // status stays SCHEDULED — ONLY the phase-whitelist OR can catch this.
    // Removing the OR-set from attachCasArgs.where makes this WRONGLY attach.
    const inner = db.$transaction.getMockImplementation()!;
    db.$transaction.mockImplementationOnce(
      async (fn: (tx: typeof db) => Promise<unknown>) => {
        Object.assign(theRow(), { creativePhase: "FILMING", editorState: "NOT_STARTED" });
        return inner(fn);
      },
    );

    const result = await importUltraReadyFile(importInput({ videoId: "v1" }));
    expect(result).toEqual({ outcome: "held", reason: "attach-conflict" });

    const row = theRow();
    expect(row.videoId).toBeNull(); // never attached on top of the drift
    expect(row.creativePhase).toBe("FILMING");
    expect(store.targets).toEqual([]);
    expect(store.editTasks[0]).toMatchObject({ status: "CLAIMED", submittedAt: null });
    expect(await getVaApprovalQueue([CREATOR])).toEqual([]);
    expect(holdMock).toHaveBeenCalledWith(
      expect.objectContaining({ videoId: "v1", reason: "attach-conflict" }),
    );
  });

  it("attach to a NON-brand (own) campaign row succeeds AND now appears in the VA queue (debrand)", async () => {
    Object.assign(theRow(), { campaignId: "camp-own" });

    const result = await importUltraReadyFile(
      importInput({ campaignId: "camp-own" }),
    );
    expect(result).toEqual({ outcome: "attached", postId: ROW_ID });
    expect(theRow().status).toBe("PENDING_APPROVAL");

    // OWNER DEBRAND: the brand-sponsored-only queue predicate is retired. An
    // ULTRA creator's own (non-brand) post is now visible to the assigned VA,
    // flagged isBrandSponsored:false so the card drops the brand affordances.
    const queue = await getVaApprovalQueue([CREATOR]);
    expect(queue.map((q) => q.id)).toEqual([ROW_ID]);
    expect(queue[0].isBrandSponsored).toBe(false);
    expect(queue[0].campaign?.brandName ?? null).toBeNull();
  });
});
