import { beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ posts: vi.fn(), candidates: vi.fn(), opRow: vi.fn(), current: vi.fn(), opUpdate: vi.fn(), target: vi.fn(), targetUpdate: vi.fn(), targets: vi.fn(), post: vi.fn(), postUpdate: vi.fn(), log: vi.fn(), raw: vi.fn(), schedule: vi.fn() }));
vi.mock("@/lib/prisma", () => {
  const tx = {
    $queryRaw: f.raw,
    swelloOperation: { findUnique: (args: { select?: unknown }) => args.select ? f.opRow(args) : f.current(args), update: f.opUpdate },
    postTarget: { findUnique: f.target, update: f.targetUpdate, findMany: f.targets },
    scheduledPost: { findUnique: f.post, update: f.postUpdate },
    postLog: { create: f.log },
  };
  return { prisma: { swelloOperation: { findMany: f.candidates }, $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } };
});
vi.mock("../client", () => ({ SwelloClient: class { posts = f.posts; schedule = f.schedule; patch = f.schedule; cancel = f.schedule; } }));
vi.mock("../authorization", () => ({ parseSwelloScheduleAuthorization: (v: unknown) => v }));
import { reconcileUnknownSwelloSchedules, SWELLO_UNKNOWN_SETTLE_MS } from "../unknown-schedule-reconciliation";

const NOW = new Date("2026-10-05T12:00:00Z");
const op = { id: "op1", version: 2, state: "UNKNOWN", clientReference: "ripple-ref", remoteAccountId: 718, accountMapping: { platform: "INSTAGRAM" } };
const full = { ...op, scheduledPostId: "post1", accountMappingId: "map1", remoteContentId: null, remotePostId: null, authorizationSnapshot: { source: { targets: [{ accountMappingId: "map1", targetId: "t1" }] } } };
const page = (posts: unknown[], has_more = false) => ({ data: { posts, has_more, next_cursor: has_more ? "c" : null } });
const remote = { id: "instagram_9", account_id: 718, content_id: 77, platform: "instagram", status: "queued" };
const run = (extra = {}) => reconcileUnknownSwelloSchedules({ apiKey: "synthetic" }, { now: () => NOW, ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  f.candidates.mockResolvedValue([op]); f.opRow.mockResolvedValue({ scheduledPostId: "post1" }); f.current.mockResolvedValue(full);
  f.target.mockResolvedValue({ id: "t1", status: "SCHEDULED", scheduledPostId: "post1" });
  f.targets.mockResolvedValue([{ status: "FAILED" }, { status: "FAILED" }, { status: "FAILED" }]);
  f.post.mockResolvedValue({ status: "SCHEDULED" });
});

it("selects only settled, ID-less uncertain SCHEDULE attempts", async () => {
  f.candidates.mockResolvedValue([]); await run();
  const settled = new Date(NOW.getTime() - SWELLO_UNKNOWN_SETTLE_MS);
  expect(f.candidates).toHaveBeenCalledWith(expect.objectContaining({ where: {
    action: "SCHEDULE", remoteContentId: null, remotePostId: null, firstAttemptAt: { lte: settled },
    OR: [{ state: "UNKNOWN" }, { state: "ATTEMPTING", leaseExpiresAt: { lte: settled } }],
  } }));
  expect(f.posts).not.toHaveBeenCalled();
});

it("reads the exact client_reference feed and never sends", async () => {
  f.posts.mockResolvedValue(page([]));
  await run();
  expect(f.posts).toHaveBeenCalledWith({ client_reference: "ripple-ref", status: "all", limit: 500 });
  expect(f.schedule).not.toHaveBeenCalled();
});

it("marks a never-received attempt REFUSED/NOT_RECEIVED, fails its target and settles the post", async () => {
  f.posts.mockResolvedValue(page([]));
  expect(await run()).toMatchObject({ notReceived: 1, received: 0 });
  expect(f.opUpdate).toHaveBeenCalledWith({ where: { id: "op1" }, data: { state: "REFUSED", refusalCode: "NOT_RECEIVED", version: { increment: 1 } } });
  expect(f.targetUpdate).toHaveBeenCalledWith({ where: { id: "t1" }, data: { status: "FAILED" } });
  expect(f.postUpdate).toHaveBeenCalledWith({ where: { id: "post1" }, data: { status: "FAILED" } });
  expect(f.log).toHaveBeenCalledWith({ data: expect.objectContaining({ scheduledPostId: "post1", level: "ERROR" }) });
});

it("leaves the post open while a sibling target is still scheduled", async () => {
  f.posts.mockResolvedValue(page([]));
  f.targets.mockResolvedValue([{ status: "FAILED" }, { status: "SCHEDULED" }]);
  await run();
  expect(f.postUpdate).not.toHaveBeenCalled();
});

it("records a received post as RECEIPT_PENDING with its remote IDs, without touching the target", async () => {
  f.posts.mockResolvedValue(page([remote]));
  expect(await run()).toMatchObject({ received: 1 });
  expect(f.opUpdate).toHaveBeenCalledWith({ where: { id: "op1" }, data: expect.objectContaining({ state: "RECEIPT_PENDING", remoteContentId: 77, remotePostId: "instagram_9", receiptObservedAt: NOW }) });
  expect(f.targetUpdate).not.toHaveBeenCalled();
});

it.each([
  ["a read failure", () => f.posts.mockRejectedValue(new Error("timeout"))],
  ["a paginated feed", () => f.posts.mockResolvedValue(page([], true))],
  ["two posts", () => f.posts.mockResolvedValue(page([remote, { ...remote, id: "instagram_10" }]))],
  ["a different account", () => f.posts.mockResolvedValue(page([{ ...remote, account_id: 719 }]))],
  ["a different platform", () => f.posts.mockResolvedValue(page([{ ...remote, platform: "tiktok" }]))],
  ["a missing content id", () => f.posts.mockResolvedValue(page([{ ...remote, content_id: undefined }]))],
  ["a foreign reference", () => f.posts.mockResolvedValue(page([{ ...remote, client_reference: "other" }]))],
])("leaves the row untouched on %s", async (_label, arrange) => {
  arrange();
  expect(await run()).toMatchObject({ unresolved: 1, received: 0, notReceived: 0 });
  expect(f.opUpdate).not.toHaveBeenCalled(); expect(f.targetUpdate).not.toHaveBeenCalled();
});

it.each([
  ["a newer version", { version: 3 }],
  ["a new state", { state: "RECEIPT_PENDING" }],
  ["IDs written meanwhile", { remotePostId: "instagram_9" }],
])("does nothing when the row changed underneath (%s)", async (_label, patch) => {
  f.posts.mockResolvedValue(page([]));
  f.current.mockResolvedValue({ ...full, ...patch });
  expect(await run()).toMatchObject({ stale: 1, notReceived: 0 });
  expect(f.opUpdate).not.toHaveBeenCalled(); expect(f.targetUpdate).not.toHaveBeenCalled();
});

it("dry run reports the plan and writes nothing", async () => {
  f.posts.mockResolvedValue(page([]));
  const result = await run({ dryRun: true });
  expect(result).toMatchObject({ notReceived: 1, plan: [{ operationId: "op1", verdict: "not_received" }] });
  expect(f.opUpdate).not.toHaveBeenCalled(); expect(f.log).not.toHaveBeenCalled();
});

it("stops before writing when switched off during the read", async () => {
  let on = true;
  f.posts.mockImplementation(async () => { on = false; return page([]); });
  await run({ shouldContinue: () => on });
  expect(f.opUpdate).not.toHaveBeenCalled();
});

it("does not fail a target that already settled", async () => {
  f.posts.mockResolvedValue(page([]));
  f.target.mockResolvedValue({ id: "t1", status: "PUBLISHED", scheduledPostId: "post1" });
  await run();
  expect(f.targetUpdate).not.toHaveBeenCalled();
});
