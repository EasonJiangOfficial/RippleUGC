import { beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ posts: vi.fn(), candidates: vi.fn(), known: vi.fn(), opRow: vi.fn(), current: vi.fn(), opUpdate: vi.fn(), target: vi.fn(), targetUpdate: vi.fn(), targets: vi.fn(), post: vi.fn(), postUpdate: vi.fn(), log: vi.fn(), raw: vi.fn(), schedule: vi.fn(), refund: vi.fn(), notify: vi.fn(), group: vi.fn(), ledger: vi.fn(), updateNotice: vi.fn(), rotate: vi.fn(), alert: vi.fn() }));
vi.mock("@/lib/prisma", () => {
  const tx = {
    $queryRaw: f.raw,
    swelloOperation: { findUnique: (args: { select?: unknown }) => args.select ? f.opRow(args) : f.current(args), update: f.opUpdate },
    postTarget: { findUnique: f.target, update: f.targetUpdate, findMany: f.targets },
    scheduledPost: { findUnique: f.post, update: f.postUpdate },
    postLog: { create: f.log },
    swelloConfirmationAttempt: { findUnique: async () => null },
  };
  return { prisma: { swelloOperation: { findMany: (args: { where: Record<string, unknown> }) => "action" in args.where ? f.candidates(args) : "scheduledPostId" in args.where ? f.group(args) : f.known(args), updateMany: f.rotate }, creditLedgerEntry: { findMany: f.ledger }, notification: { updateMany: f.updateNotice }, $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } };
});
vi.mock("../client", () => ({ SwelloClient: class { postsPage = f.posts; posts = f.schedule; schedule = f.schedule; patch = f.schedule; cancel = f.schedule; } }));
vi.mock("../authorization", () => ({ parseSwelloScheduleAuthorization: (v: unknown) => v }));
vi.mock("../remote-cancellation", () => ({ refundUnpostedSwelloGroupInTx: f.refund, swelloAccountLabels: async (_db: unknown, ids: string[]) => new Map(ids.map(id => [id, "@fixture on Instagram"])) }));
vi.mock("@/lib/notification-service", () => ({ createNotification: f.notify }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: f.alert }));
import { reconcileUnknownSwelloSchedules, SWELLO_UNKNOWN_SETTLE_MS, swelloFeedSince, swelloScheduleEvidence } from "../unknown-schedule-reconciliation";

const NOW = new Date("2026-10-05T12:00:00Z");
const ATTEMPT = new Date("2026-10-05T11:00:00Z");
const SLOT = "2026-10-06T18:00:00.000Z";
const op = { id: "op1", version: 2, state: "UNKNOWN", clientReference: "ripple-ref", remoteAccountId: 718, firstAttemptAt: ATTEMPT, requestBody: { accounts: [718], caption: "c", scheduled_for: SLOT }, accountMapping: { platform: "INSTAGRAM" } };
const full = { ...op, scheduledPostId: "post1", accountMappingId: "map1", remoteContentId: null, remotePostId: null, authorizationSnapshot: { source: { targets: [{ accountMappingId: "map1", targetId: "t1" }] } } };
const page = (rows: unknown[], hasMore = false) => ({ rows, hasMore, nextCursor: hasMore ? "c" : null, skipped: 0 });
// Swello jittered this account by +17 minutes; requested_for is the exact ask.
const remote = { object: "post", id: "instagram_9", account: "fixture", account_id: 718, content_id: 77, platform: "instagram", status: "queued", url: null, posted_at: null, stats: null, scheduled_for: "2026-10-06T18:17:00Z", requested_for: SLOT };
const run = (extra = {}) => reconcileUnknownSwelloSchedules({ apiKey: "synthetic" }, { now: () => NOW, ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  f.candidates.mockResolvedValue([op]); f.known.mockResolvedValue([]); f.opRow.mockResolvedValue({ scheduledPostId: "post1" }); f.current.mockResolvedValue(full);
  f.target.mockResolvedValue({ id: "t1", status: "SCHEDULED", scheduledPostId: "post1" });
  f.targets.mockResolvedValue([{ status: "FAILED" }, { status: "FAILED" }, { status: "FAILED" }]);
  f.post.mockResolvedValue({ status: "SCHEDULED", userId: "owner" });
  f.refund.mockResolvedValue(1.5); f.notify.mockResolvedValue({ ok: true });
  // The notice reads the committed settlement: op1 REFUSED, its share back in the ledger.
  f.group.mockResolvedValue([{ id: "op1", action: "SCHEDULE", revision: 1, state: "REFUSED", refusalCode: "NOT_RECEIVED", remoteContentId: null, remotePostId: null, accountMappingId: "map1", requestBody: {} }]);
  f.ledger.mockResolvedValue([{ amountCredits: { toNumber: () => 1.5 } }]);
});

it("selects only settled, ID-less uncertain SCHEDULE attempts and leaves parked 429/503 retries to their own pass", async () => {
  f.candidates.mockResolvedValue([]); await run();
  const settled = new Date(NOW.getTime() - SWELLO_UNKNOWN_SETTLE_MS);
  expect(f.candidates).toHaveBeenCalledWith(expect.objectContaining({ where: {
    action: "SCHEDULE", remoteContentId: null, remotePostId: null, firstAttemptAt: { lte: settled },
    AND: [
      { OR: [{ state: "UNKNOWN" }, { state: "ATTEMPTING", leaseExpiresAt: { lte: settled } }] },
      { OR: [{ refusalCode: null }, { NOT: { refusalCode: { startsWith: "RETRY:" } } }] },
    ],
  } }));
  expect(f.posts).not.toHaveBeenCalled();
});

it("reads one since-bounded feed on documented fields only (no client_reference) and never sends", async () => {
  f.posts.mockResolvedValue(page([]));
  await run();
  expect(f.posts).toHaveBeenCalledWith({ status: "all", since: "2026-10-04", limit: 500 });
  expect(JSON.stringify(f.posts.mock.calls)).not.toContain("client_reference");
  expect(f.schedule).not.toHaveBeenCalled();
});

it("marks a never-received attempt REFUSED/NOT_RECEIVED, fails its target, settles the post, refunds and tells the creator once", async () => {
  f.posts.mockResolvedValue(page([]));
  expect(await run()).toMatchObject({ notReceived: 1, received: 0 });
  expect(f.opUpdate).toHaveBeenCalledWith({ where: { id: "op1" }, data: { state: "REFUSED", refusalCode: "NOT_RECEIVED", version: { increment: 1 } } });
  expect(f.targetUpdate).toHaveBeenCalledWith({ where: { id: "t1" }, data: { status: "FAILED" } });
  expect(f.postUpdate).toHaveBeenCalledWith({ where: { id: "post1" }, data: { status: "FAILED" } });
  expect(f.log).toHaveBeenCalledWith({ data: expect.objectContaining({ scheduledPostId: "post1", level: "ERROR" }) });
  // D4: the Activity Log names the account, never the partner or a remote id.
  expect(f.log.mock.calls[0][0].data.message).toBe("Boosted posting: the posting partner never received this post for @fixture on Instagram. It was not sent again. Reschedule it to try again.");
  expect(f.refund).toHaveBeenCalledWith(expect.anything(), "post1");
  expect(f.notify).toHaveBeenCalledTimes(1);
  expect(f.notify.mock.calls[0][0]).toMatchObject({ userId: "owner", type: "POST_FAILED", linkUrl: "/posts/post1", dedupeKey: "swello-refused:post1:r1" });
  expect(f.notify.mock.calls[0][0].body).toContain("credits were returned");
  expect(f.notify.mock.calls[0][0].body).not.toContain("NOT_RECEIVED");
});

it("leaves the post open while a sibling target is still scheduled", async () => {
  f.posts.mockResolvedValue(page([]));
  f.targets.mockResolvedValue([{ status: "FAILED" }, { status: "SCHEDULED" }]);
  await run();
  expect(f.postUpdate).not.toHaveBeenCalled();
});

it("records a received post (matched by account, platform and requested time) as RECEIPT_PENDING with its IDs and jittered time", async () => {
  f.posts.mockResolvedValue(page([remote]));
  expect(await run()).toMatchObject({ received: 1 });
  expect(f.opUpdate).toHaveBeenCalledWith({ where: { id: "op1" }, data: expect.objectContaining({ state: "RECEIPT_PENDING", remoteContentId: 77, remotePostId: "instagram_9", receiptObservedAt: NOW, remoteScheduledFor: new Date("2026-10-06T18:17:00Z") }) });
  expect(f.targetUpdate).not.toHaveBeenCalled(); expect(f.notify).not.toHaveBeenCalled();
  expect(f.log.mock.calls[0][0].data.message).toBe("Boosted posting: the posting partner did receive this post for @fixture on Instagram; tracking it now.");
});

it("B3: a feed that ignores client_reference and returns other posts is still evidence: foreign rows are skipped", async () => {
  const foreign = [
    { ...remote, id: "instagram_other_account", account_id: 719 },
    { ...remote, id: "tiktok_same_account", platform: "tiktok" },
    { ...remote, id: "instagram_other_day", scheduled_for: "2026-10-09T18:00:00Z", requested_for: "2026-10-09T18:00:00Z" },
    { ...remote, id: "instagram_old_post", status: "posted", posted_at: "2026-10-01T18:00:00Z", requested_for: undefined, scheduled_for: undefined },
  ];
  f.posts.mockResolvedValue(page(foreign));
  expect(await run()).toMatchObject({ notReceived: 1 });
  vi.clearAllMocks(); f.candidates.mockResolvedValue([op]); f.known.mockResolvedValue([]); f.opRow.mockResolvedValue({ scheduledPostId: "post1" }); f.current.mockResolvedValue(full); f.post.mockResolvedValue({ status: "SCHEDULED", userId: "owner" }); f.targets.mockResolvedValue([]);
  f.posts.mockResolvedValue(page([...foreign, remote]));
  expect(await run()).toMatchObject({ received: 1 });
});

it("a row already owned by another of our operations is never claimed", async () => {
  f.posts.mockResolvedValue(page([remote]));
  f.known.mockResolvedValue([{ remotePostId: "instagram_9" }]);
  expect(await run()).toMatchObject({ notReceived: 1, received: 0 });
});

it.each([
  ["a read failure", () => f.posts.mockRejectedValue(new Error("timeout"))],
  ["an unfinished feed", () => f.posts.mockResolvedValue(page([], true))],
  ["two matching posts", () => f.posts.mockResolvedValue(page([remote, { ...remote, id: "instagram_10", content_id: 78 }]))],
  ["a same-platform row without account_id", () => f.posts.mockResolvedValue(page([{ ...remote, account_id: undefined }]))],
  ["our row without a content id", () => f.posts.mockResolvedValue(page([{ ...remote, content_id: undefined }]))],
  ["our account's row with no time to rule it out", () => f.posts.mockResolvedValue(page([{ ...remote, scheduled_for: undefined, requested_for: undefined }]))],
])("leaves the row untouched on %s", async (_label, arrange) => {
  arrange();
  expect(await run()).toMatchObject({ unresolved: 1, received: 0, notReceived: 0 });
  expect(f.opUpdate).not.toHaveBeenCalled(); expect(f.targetUpdate).not.toHaveBeenCalled(); expect(f.notify).not.toHaveBeenCalled();
  // Only moved to the back of the oldest-first page (no version bump), and
  // before its slot nobody is paged.
  expect(f.rotate).toHaveBeenCalledWith({ where: { id: "op1", version: 2 }, data: { updatedAt: NOW } });
  expect(f.alert).not.toHaveBeenCalled();
});

it("K6: an unresolved send past its slot and Swello's jitter pages staff, entity-scoped to the operation", async () => {
  f.posts.mockResolvedValue(page([{ ...remote, account_id: undefined }]));
  const late = new Date(Date.parse(SLOT) + 62 * 60_000);
  expect(await run({ now: () => late })).toMatchObject({ unresolved: 1 });
  expect(f.alert).toHaveBeenCalledWith(expect.objectContaining({ severity: "ERROR", code: "BOOSTED_SEND_UNRESOLVED", entityType: "SwelloOperation", entityId: "op1" }));
  expect(f.opUpdate).not.toHaveBeenCalled(); expect(f.notify).not.toHaveBeenCalled();
});

it.each([
  ["another account", { account_id: 999 }, "not_received"],
  ["another platform", { platform: "tiktok", account_id: null }, "not_received"],
  ["no account_id, another requested time", { account_id: null, requested_for: "2026-10-05T09:00:00.000Z" }, "not_received"],
  ["no account_id, posted before the attempt", { account_id: null, requested_for: undefined, posted_at: "2026-10-05T10:00:00.000Z" }, "not_received"],
  ["no account_id, a jittered time outside Swello's hour", { account_id: null, requested_for: undefined, scheduled_for: "2026-10-06T19:05:00.000Z" }, "not_received"],
  ["no account_id, our requested time", { account_id: null, requested_for: SLOT }, "unresolved"],
  ["no account_id, a jittered time inside Swello's hour", { account_id: null, requested_for: undefined, scheduled_for: "2026-10-06T18:40:00.000Z" }, "unresolved"],
  ["no account_id and no time at all", { account_id: null }, "unresolved"],
] as const)("K6: an unreadable feed row with %s is %s", (_label, raw, verdict) => {
  expect(swelloScheduleEvidence(op, { rows: [], complete: true, unparsed: [{ platform: "instagram", ...raw }] })).toEqual({ verdict });
});

it.each([
  ["a newer version", { version: 3 }],
  ["a new state", { state: "RECEIPT_PENDING" }],
  ["IDs written meanwhile", { remotePostId: "instagram_9" }],
])("does nothing when the row changed underneath (%s)", async (_label, patch) => {
  f.posts.mockResolvedValue(page([]));
  f.current.mockResolvedValue({ ...full, ...patch });
  expect(await run()).toMatchObject({ stale: 1, notReceived: 0 });
  expect(f.opUpdate).not.toHaveBeenCalled(); expect(f.targetUpdate).not.toHaveBeenCalled(); expect(f.notify).not.toHaveBeenCalled();
});

it("dry run reports the plan and writes nothing", async () => {
  f.posts.mockResolvedValue(page([]));
  const result = await run({ dryRun: true });
  expect(result).toMatchObject({ notReceived: 1, plan: [{ operationId: "op1", verdict: "not_received" }] });
  expect(f.opUpdate).not.toHaveBeenCalled(); expect(f.log).not.toHaveBeenCalled(); expect(f.notify).not.toHaveBeenCalled();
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

it("since covers a creation- or a slot-dated feed: a day before the earliest attempt", () => {
  expect(swelloFeedSince([new Date("2026-10-05T01:00:00Z"), null, new Date("2026-10-07T00:00:00Z")], NOW)).toBe("2026-10-04");
  expect(swelloFeedSince([], NOW)).toBe("2026-10-04");
});

it("evidence needs the requested time: within Swello's jitter when requested_for is absent", () => {
  const withoutAsk = { ...remote, requested_for: undefined };
  expect(swelloScheduleEvidence(op, { rows: [{ ...withoutAsk, scheduled_for: "2026-10-06T18:59:00Z" }] as never, complete: true })).toMatchObject({ verdict: "received" });
  expect(swelloScheduleEvidence(op, { rows: [{ ...withoutAsk, scheduled_for: "2026-10-06T19:05:00Z" }] as never, complete: true })).toEqual({ verdict: "not_received" });
  expect(swelloScheduleEvidence(op, { rows: [], complete: false })).toEqual({ verdict: "unresolved" });
});
