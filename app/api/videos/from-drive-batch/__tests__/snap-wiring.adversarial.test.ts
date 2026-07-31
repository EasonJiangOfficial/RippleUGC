/**
 * app/api/videos/from-drive-batch/__tests__/snap-wiring.adversarial.test.ts
 *
 * Inc 5b/9 merge-gate — the REAL batch route's snap+create WIRING (the locked
 * snap LOGIC is covered by lib/ultra/__tests__/snap-schedule*.test.ts). Drives
 * POST end-to-end with a controllable `@/lib/ultra/snap-schedule` to prove:
 *   - non-managed rows persist scheduledAt BYTE-IDENTICAL to new Date(scheduledAt)
 *     — millisecond precision, never touched, createManagedUltraPost NOT called;
 *   - a managed row whose grid is exhausted yields a PER-FILE error result (the
 *     batch route never returns a top-level 409), OTHER files still process, AND
 *     the already-uploaded Video is undone (row + storage) so a retry works;
 *   - a managed row that snaps persists the SNAPPED slot (from the locked helper),
 *     not the client time, and mints the PRE/POST warmup tasks (S.gap0);
 *   - the gate is fed the loaded planUser + the per-file campaign.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({ posts: [] as Array<Record<string, unknown>>, seq: 0 }));

// Shared create impl — used by BOTH the plain (non-managed) prisma.scheduledPost
// .create AND the managed createManagedUltraPost mock's createPost callback.
const txStub = vi.hoisted(() => ({
  scheduledPost: {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const id = `post-${++store.seq}`;
      const rec = { id, ...data };
      store.posts.push(rec);
      return rec;
    },
    update: async () => ({}),
  },
}));

const db = vi.hoisted(() => ({
  scheduledPost: txStub.scheduledPost,
  video: { create: vi.fn(), delete: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  campaign: { findFirst: vi.fn() },
  user: { findUnique: vi.fn() },
  /**
   * The credit debit joins the insert's transaction (lib/scheduling/hooks.ts),
   * so the non-managed create path now opens one. Pass the same stub straight
   * through: this suite asserts scheduling wiring, and running the callback
   * inline preserves exactly the call sequence it was written against.
   */
  $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const snapMocks = vi.hoisted(() => ({
  // isVaGridManaged: mirror production semantics off the campaign brand so a
  // two-file batch can mix managed + own campaigns deterministically. (The
  // plan/brand gate LOGIC itself is unit-tested separately.)
  isVaGridManaged: vi.fn(
    (_planUser: unknown, campaign: { brandId?: string | null; brand?: { orgType?: string | null } | null } | null) =>
      !!campaign &&
      campaign.brandId != null &&
      campaign.brand?.orgType != null &&
      campaign.brand.orgType !== "COMMUNITY",
  ),
  createManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/ultra/snap-schedule", () => snapMocks);

const mintMock = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/ultra/dispatch-effects", () => ({ mintWarmupTasks: mintMock }));

const planMocks = vi.hoisted(() => ({
  requireProUser: vi.fn(),
  canCreatePost: vi.fn(),
  incrementPostUsage: vi.fn(),
  EFFECTIVE_PLAN_SELECT: {},
  /**
   * The route resolves the EFFECTIVE plan and hands it to the scheduling seam.
   * FREE is not credit-metered, so the credit gate returns before any balance
   * read — keeping this suite about scheduling, which is what it tests.
   */
  effectivePlan: vi.fn(() => "FREE"),
}));
vi.mock("@/lib/plan", () => planMocks);

const storageMocks = vi.hoisted(() => ({
  uploadBuffer: vi.fn(),
  deleteStorageObject: vi.fn(),
}));
vi.mock("@/lib/storage", () => storageMocks);

const queueMocks = vi.hoisted(() => ({ postQueueAdd: vi.fn(), enqueuePostReminder: vi.fn() }));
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

const rateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: rateLimitMock }));

import { POST } from "@/app/api/videos/from-drive-batch/route";

const USER_ID = "user-1";
const ACCOUNT_ID = "acct-ig-1";

/** Minimal valid MP4 head (ftyp box) + padding — passes the integrity gate. */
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

const OWN_CAMPAIGN = {
  id: "camp-own",
  brandId: null,
  name: "Own",
  requireApproval: false,
  approvalMode: "NONE",
  brand: null,
};
const BRAND_CAMPAIGN = {
  id: "camp-brand",
  brandId: "brand-1",
  name: "Brand",
  requireApproval: false,
  approvalMode: "NONE",
  brand: { orgType: "BRAND" },
};

/** ISO ~1h in the future with a deliberately odd millisecond field. */
function futureIsoWithMs(ms: string): string {
  return new Date(Date.now() + 60 * 60 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, `.${ms}Z`);
}

function batchReq(files: Array<Record<string, unknown>>): NextRequest {
  return new NextRequest("http://localhost/api/videos/from-drive-batch", {
    method: "POST",
    body: JSON.stringify({ files }),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.posts.length = 0;
  store.seq = 0;
  planMocks.requireProUser.mockResolvedValue({ userId: USER_ID, error: null });
  planMocks.canCreatePost.mockResolvedValue({ allowed: true });
  planMocks.incrementPostUsage.mockResolvedValue(undefined);
  rateLimitMock.mockResolvedValue({ allowed: true });
  db.user.findUnique.mockResolvedValue({
    id: USER_ID,
    // FREE deliberately: the plan is irrelevant to the gate (isVaGridManaged is
    // mocked per test) and FREE is NOT credit-metered, so this scheduling suite
    // does not drag the credit engine into its prisma stub.
    plan: "FREE",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: true,
    // Spec Q17: the gate reads the ROSTER relation, not the deleted ULTRA plan.
    managedByVa: { id: "va-assignment-1" },
  });
  db.connectedAccount.findMany.mockResolvedValue([
    { id: ACCOUNT_ID, userId: USER_ID, platform: "INSTAGRAM", username: "ig_user" },
  ]);
  db.campaign.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) =>
    where.id === "camp-brand" ? BRAND_CAMPAIGN : where.id === "camp-own" ? OWN_CAMPAIGN : null,
  );
  db.video.create.mockResolvedValue({ id: "vid-x" });
  db.video.delete.mockResolvedValue({ id: "vid-x" });
  storageMocks.uploadBuffer.mockResolvedValue(undefined);
  storageMocks.deleteStorageObject.mockResolvedValue(undefined);
  queueMocks.postQueueAdd.mockResolvedValue(undefined);
  queueMocks.enqueuePostReminder.mockResolvedValue(undefined);
  warmupMock.mockResolvedValue(undefined);
  // Default: managed rows conflict (overridden per test).
  snapMocks.createManagedUltraPost.mockResolvedValue({ conflict: true });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(driveResponse(fakeMp4())));
});

function file(over: Record<string, unknown>): Record<string, unknown> {
  return {
    driveFileId: "drivefile-1",
    filename: "clip.mp4",
    description: "",
    scheduledAt: futureIsoWithMs("789"),
    campaignId: "camp-own",
    accountIds: [ACCOUNT_ID],
    ...over,
  };
}

describe("from-drive-batch snap wiring", () => {
  it("NON-managed (own campaign) persists scheduledAt BYTE-IDENTICAL (ms precision), never snapping", async () => {
    const iso = futureIsoWithMs("789");
    const res = await POST(batchReq([file({ campaignId: "camp-own", scheduledAt: iso })]));
    const json = (await res.json()) as { results: Array<{ status: string }> };

    expect(res.status).toBe(200);
    expect(json.results[0].status).toBe("success");
    // The locked create helper was NEVER invoked for a non-managed row.
    expect(snapMocks.createManagedUltraPost).not.toHaveBeenCalled();
    // scheduledAt is byte-identical to new Date(iso) — millisecond field intact.
    expect(store.posts).toHaveLength(1);
    const created = store.posts[0].scheduledAt as Date;
    expect(created.getTime()).toBe(new Date(iso).getTime());
    expect(created.getMilliseconds()).toBe(789);
    // Non-managed rows never mint VA warmup tasks.
    expect(mintMock).not.toHaveBeenCalled();
    // W1: a non-managed row is NOT flagged → the narrowed partial slot-unique
    // index does not constrain it (it may freely share an instant).
    expect(store.posts[0].vaGridManaged).toBeUndefined();
  });

  it("MANAGED grid exhausted → PER-FILE error (no top-level 409), other files processed, uploaded Video undone", async () => {
    snapMocks.createManagedUltraPost.mockResolvedValue({ conflict: true });
    const ownIso = futureIsoWithMs("123");

    const res = await POST(
      batchReq([
        file({ filename: "brand.mp4", campaignId: "camp-brand" }),
        file({ filename: "own.mp4", campaignId: "camp-own", scheduledAt: ownIso }),
      ]),
    );
    const json = (await res.json()) as {
      results: Array<{ filename: string; status: string; error?: string; postId: string }>;
    };

    // Top-level response is 200 with a results[] — NOT a 409.
    expect(res.status).toBe(200);
    expect(json.results).toHaveLength(2);

    const brand = json.results.find((r) => r.filename === "brand.mp4")!;
    expect(brand.status).toBe("error");
    expect(brand.error).toMatch(/no available va posting slot/i);
    expect(brand.postId).toBe("");

    // The OWN file was still processed to success despite the sibling conflict.
    const own = json.results.find((r) => r.filename === "own.mp4")!;
    expect(own.status).toBe("success");

    // Exactly ONE post created (the own file); the conflicted brand file created
    // no ScheduledPost and consumed no plan usage.
    expect(store.posts).toHaveLength(1);
    expect(store.posts[0].campaignId).toBe("camp-own");
    expect((store.posts[0].scheduledAt as Date).getTime()).toBe(new Date(ownIso).getTime());
    expect(planMocks.incrementPostUsage).toHaveBeenCalledTimes(1);

    // The conflicted brand file's already-uploaded Video is UNDONE (row +
    // storage) so the same Drive file can be re-imported after resume.
    expect(db.video.delete).toHaveBeenCalledTimes(1);
    expect(storageMocks.deleteStorageObject).toHaveBeenCalledTimes(1);

    // The gate saw the loaded planUser + the per-file campaign.
    expect(snapMocks.isVaGridManaged).toHaveBeenCalledWith(
      expect.objectContaining({
        id: USER_ID,
        managedByVa: { id: "va-assignment-1" },
      }),
      BRAND_CAMPAIGN,
    );
  });

  it("MANAGED + snap success persists the SNAPPED slot (not the client time) and mints warmup tasks", async () => {
    const requestedIso = futureIsoWithMs("456");
    const snappedSlot = new Date(Date.now() + 3 * 60 * 60 * 1000); // 3h out, distinct
    snapMocks.createManagedUltraPost.mockImplementation(
      async (args: {
        requestedAt: Date;
        createPost: (tx: unknown, slot: Date) => Promise<Record<string, unknown>>;
      }) => {
        const post = await args.createPost(txStub, snappedSlot);
        return {
          ok: true,
          post,
          slot: snappedSlot,
          vaUserId: "va-1",
          warmupPreMin: 10,
          warmupPostMin: 5,
        };
      },
    );

    const res = await POST(
      batchReq([file({ filename: "brand.mp4", campaignId: "camp-brand", scheduledAt: requestedIso })]),
    );
    const json = (await res.json()) as { results: Array<{ status: string }> };
    expect(json.results[0].status).toBe("success");

    // The helper was called with the requested time, and the SNAPPED slot was
    // persisted — the raw client time must NOT survive for a managed row.
    expect(snapMocks.createManagedUltraPost).toHaveBeenCalledTimes(1);
    const managedArg = snapMocks.createManagedUltraPost.mock.calls[0][0] as {
      campaignId: string;
      creatorUserId: string;
      requestedAt: Date;
    };
    expect(managedArg.campaignId).toBe("camp-brand");
    expect(managedArg.creatorUserId).toBe(USER_ID);
    expect(managedArg.requestedAt.getTime()).toBe(new Date(requestedIso).getTime());

    expect((store.posts[0].scheduledAt as Date).getTime()).toBe(snappedSlot.getTime());
    expect((store.posts[0].scheduledAt as Date).getTime()).not.toBe(new Date(requestedIso).getTime());
    // W1: a VA-grid-managed import IS flagged so the narrowed slot-unique index
    // constrains it (the whole point of the per-VA slot serialization backstop).
    expect(store.posts[0].vaGridManaged).toBe(true);

    // S.gap0: a VA-grid-managed NON-approval import mints PRE/POST warmup tasks
    // anchored to the SNAPPED slot, owned by the resolved VA.
    expect(mintMock).toHaveBeenCalledTimes(1);
    const [, vaUserId, slotArg, mins] = mintMock.mock.calls[0] as unknown as [
      string,
      string,
      Date,
      { warmupPreMin: number; warmupPostMin: number },
    ];
    expect(vaUserId).toBe("va-1");
    expect(slotArg.getTime()).toBe(snappedSlot.getTime());
    expect(mins).toEqual({ warmupPreMin: 10, warmupPostMin: 5 });
  });
});

describe("from-drive-batch — managed-aware 5-min buffer (E2)", () => {
  const soonIso = () => new Date(Date.now() + 60 * 1000).toISOString(); // +1 min

  it("MANAGED file at now+1min is NOT rejected — the snap owns the timing (no buffer error)", async () => {
    const snappedSlot = new Date(Date.now() + 3 * 60 * 60 * 1000);
    snapMocks.createManagedUltraPost.mockImplementation(
      async (args: {
        createPost: (tx: unknown, slot: Date) => Promise<Record<string, unknown>>;
      }) => {
        const post = await args.createPost(txStub, snappedSlot);
        return { ok: true, post, slot: snappedSlot, vaUserId: "va-1", warmupPreMin: 10, warmupPostMin: 5 };
      },
    );

    const res = await POST(batchReq([file({ campaignId: "camp-brand", scheduledAt: soonIso() })]));
    const json = (await res.json()) as { results: Array<{ status: string; error?: string }> };

    // A managed file at +1min would have hit the old unconditional buffer error;
    // now it is snapped forward instead (mirrors #719 on the manual create path).
    expect(json.results[0].status).toBe("success");
    expect(json.results[0].error).toBeUndefined();
    expect(snapMocks.createManagedUltraPost).toHaveBeenCalledTimes(1);
    // Persisted at the SNAPPED slot (never the +1min client time) and flagged.
    expect(store.posts).toHaveLength(1);
    expect((store.posts[0].scheduledAt as Date).getTime()).toBe(snappedSlot.getTime());
    expect(store.posts[0].vaGridManaged).toBe(true);
  });

  it("NON-managed file at now+1min STILL gets the 5-min buffer error; the snap helper is never called", async () => {
    const res = await POST(batchReq([file({ campaignId: "camp-own", scheduledAt: soonIso() })]));
    const json = (await res.json()) as { results: Array<{ status: string; error?: string }> };

    expect(json.results[0].status).toBe("error");
    expect(json.results[0].error).toMatch(/5 minutes in the future/i);
    // Rejected BEFORE any snap, download, or persistence — the byte-for-byte rail.
    expect(snapMocks.createManagedUltraPost).not.toHaveBeenCalled();
    expect(store.posts).toHaveLength(0);
    expect(planMocks.incrementPostUsage).not.toHaveBeenCalled();
  });
});

describe("from-drive-batch — paused campaign hold (E3)", () => {
  it("MANAGED + paused campaign → per-file error, NO post/usage, uploaded Video undone (row + storage)", async () => {
    snapMocks.createManagedUltraPost.mockResolvedValue({ paused: true });

    const res = await POST(batchReq([file({ filename: "brand.mp4", campaignId: "camp-brand" })]));
    const json = (await res.json()) as {
      results: Array<{ filename: string; status: string; error?: string; postId: string }>;
    };

    // Top-level 200 with a per-file error — NEVER a raw-time success, NEVER a 409.
    expect(res.status).toBe(200);
    expect(json.results[0].status).toBe("error");
    expect(json.results[0].error).toMatch(/paused/i);
    expect(json.results[0].postId).toBe("");

    // Nothing persisted; the plan cap is untouched and no publish job is enqueued.
    expect(store.posts).toHaveLength(0);
    expect(planMocks.incrementPostUsage).not.toHaveBeenCalled();
    expect(queueMocks.postQueueAdd).not.toHaveBeenCalled();

    // The just-uploaded Video is undone (row + storage) so the SAME Drive file
    // re-imports cleanly once the campaign is resumed.
    expect(db.video.delete).toHaveBeenCalledTimes(1);
    expect(storageMocks.deleteStorageObject).toHaveBeenCalledTimes(1);
  });
});
