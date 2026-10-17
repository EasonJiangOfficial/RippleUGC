import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
const m = vi.hoisted(() => ({ page: vi.fn(), notify: vi.fn(), email: vi.fn(), refund: vi.fn(), link: vi.fn(), fb: vi.fn(), ops: [] as any[], targets: [] as any[], post: null as any, opUpdates: [] as any[], targetUpdates: [] as any[], postUpdates: [] as any[], cancels: [] as any[] }));
const stamp = (i: number) => ({ source: { userId: "owner", campaignId: "camp", scheduledPostId: `post${i}`, targets: [{ targetId: `t${i}`, accountMappingId: `m${i}`, connectedAccountId: `a${i}`, remoteAccountId: 700 + i, platform: "INSTAGRAM" }] }, operationIds: [`op${i}`], operationHashes: { [`op${i}`]: createHash("sha256").update("{}").digest("hex") } });
vi.mock("../authorization", () => ({ parseSwelloScheduleAuthorization: (value: unknown) => value }));
vi.mock("../config", () => ({ swelloConfig: () => ({ apiKey: "synthetic" }) }));
vi.mock("../client", () => ({ SwelloClient: class { postsPage = m.page; } }));
vi.mock("../platform-post-link", () => ({ linkSwelloPlatformPostInTx: m.link }));
vi.mock("../publication-email", () => ({ enqueueSwelloPublicationEmailInTx: m.email }));
vi.mock("../facebook-crosspost-link", () => ({ linkFacebookCrosspostInTx: m.fb }));
vi.mock("@/lib/notification-service", () => ({ createNotification: m.notify }));
// The share refund itself is proven on the QA database (edge-feed.db.test.ts).
vi.mock("../remote-cancellation", () => ({ refundFailedSwelloShareInTx: m.refund }));
const op = (i: number) => ({ id: `op${i}`, version: 1, scheduledPostId: `post${i}`, accountMappingId: `m${i}`, clientReference: `ref${i}`, remoteAccountId: 700 + i, remoteContentId: 50 + i, remotePostId: `instagram_${i}`, firstAttemptAt: new Date("2026-10-05T10:00:00Z"), action: "SCHEDULE", state: "RECEIPT_CONFIRMED", remoteStatus: null, remotePostedAt: null, remoteObservedAt: null, statusCheckedAt: null, requestBody: {}, requestHash: createHash("sha256").update("{}").digest("hex"), authorizationSnapshot: stamp(i), scheduledPost: { userId: "owner", campaignId: "camp" }, accountMapping: { platform: "INSTAGRAM", creatorMappingId: "cm", connectedAccountId: `a${i}` } });
const tx = {
  $queryRaw: vi.fn(),
  swelloOperation: {
    findFirst: async () => null,
    findMany: async (args: any) => args.where.state === "RECEIPT_CONFIRMED" ? m.ops : m.cancels.filter(row => row.accountMappingId === args.where.accountMappingId),
    findUnique: async ({ where }: any) => m.ops.find(row => row.id === where.id),
    update: async ({ data }: any) => { m.opUpdates.push(data); return data; },
  },
  scheduledPost: { findUnique: async ({ where }: any) => ({ id: where.id, userId: "owner", campaignId: "camp", publishTransport: "SWELLO", publishJobId: null, publishHandoff: null, status: "SCHEDULED" }), update: async ({ data }: any) => m.postUpdates.push(data), updateMany: async ({ data }: any) => { m.postUpdates.push(data); return { count: 1 }; } },
  campaign: { findUnique: async () => ({ userId: "owner" }) },
  postTarget: { findMany: async ({ where, select }: any) => { const own = m.targets.filter(t => t.scheduledPostId === where.scheduledPostId); return select ? own.map(t => ({ status: t.status })) : own.map(t => ({ ...t })); }, update: async ({ where, data }: any) => { m.targetUpdates.push({ id: where.id, ...data }); Object.assign(m.targets.find(t => t.id === where.id), data); } },
  swelloAccountMapping: { findUnique: async ({ where }: any) => { const i = Number(where.id.slice(1)); return { creatorMappingId: "cm", connectedAccountId: `a${i}`, remoteAccountId: 700 + i, platform: "INSTAGRAM", creatorMapping: { creatorUserId: "owner", campaignId: "camp" }, connectedAccount: { userId: "owner", campaignId: "camp", platform: "INSTAGRAM", provider: "PARTNER", providerAccountId: String(700 + i), platformUserId: `partner:swello:${700 + i}` } }; } },
};
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (fn: (t: unknown) => unknown) => fn(tx) } }));
import { syncSwelloPostStatuses } from "../status-sync";
const row = (i: number, over: Record<string, unknown> = {}) => ({ object: "post", id: `instagram_${i}`, platform: "instagram", account: "a", account_id: 700 + i, content_id: 50 + i, status: "posted", url: `https://www.instagram.com/reel/abc${i}/`, posted_at: "2026-10-06T18:05:00Z", stats: null, ...over });
const page = (rows: unknown[], hasMore = false) => ({ rows, hasMore, nextCursor: hasMore ? "n" : null, skipped: 0 });
const run = () => syncSwelloPostStatuses({}, { maxOperations: 10, maxRequests: 6, maxDurationMs: 30_000 });
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true");
  m.ops = [op(1)]; m.targets = [{ id: "t1", scheduledPostId: "post1", connectedAccountId: "a1", status: "SCHEDULED", publishedAt: null, providerPostId: null, platformPostId: null }];
  m.cancels = []; m.opUpdates = []; m.targetUpdates = []; m.postUpdates = [];
  m.notify.mockResolvedValue({ ok: true });
  m.refund.mockResolvedValue(0);
});
afterEach(() => vi.unstubAllEnvs());

describe("B10: status sync reads a since-bounded feed matched by remote post and content id", () => {
  it("a feed that ignores client_reference and returns [foreign, matching posted] applies the candidate as posted and tells the creator", async () => {
    m.page.mockResolvedValue(page([{ ...row(9), id: "instagram_foreign", account_id: 999 }, row(1)]));
    expect(await run()).toMatchObject({ checked: 1, applied: 1, requests: 1 });
    expect(m.page).toHaveBeenCalledWith({ status: "all", since: "2026-10-04", limit: 500 });
    expect(JSON.stringify(m.page.mock.calls)).not.toContain("client_reference");
    expect(m.targetUpdates).toEqual([expect.objectContaining({ id: "t1", status: "PUBLISHED", providerPostId: "instagram_1" })]);
    expect(m.postUpdates).toEqual([{ status: "PUBLISHED", creativePhase: "POSTED" }]);
    expect(m.email).toHaveBeenCalledTimes(1);
    expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ userId: "owner", type: "POST_PUBLISHED", dedupeKey: "swello-posted:op1", skipEmail: true }));
    expect(m.refund).not.toHaveBeenCalled();
  });
  it("account_id is optional", async () => {
    m.page.mockResolvedValue(page([row(1, { account_id: undefined })]));
    expect(await run()).toMatchObject({ applied: 1 });
  });
  it.each([{ account_id: 123 }, { content_id: 999 }, { platform: "tiktok" }])("a contradicting row %j is never applied", async over => {
    m.page.mockResolvedValue(page([row(1, over)]));
    expect(await run()).toMatchObject({ applied: 0, unresolved: 1 });
    expect(m.targetUpdates).toEqual([]); expect(m.notify).not.toHaveBeenCalled();
  });
  it("one feed serves the whole batch", async () => {
    m.ops = [op(1), op(2)]; m.targets.push({ id: "t2", scheduledPostId: "post2", connectedAccountId: "a2", status: "SCHEDULED", publishedAt: null, providerPostId: null, platformPostId: null });
    m.page.mockResolvedValue(page([row(2), row(1)]));
    expect(await run()).toMatchObject({ checked: 2, applied: 2, requests: 1 });
  });
  it("pages on until every candidate is found, then stops", async () => {
    m.page.mockResolvedValueOnce(page([row(7, { id: "instagram_other" })], true)).mockResolvedValueOnce(page([row(1)], true));
    expect(await run()).toMatchObject({ applied: 1, requests: 2 });
    expect(m.page.mock.calls[1][0]).toMatchObject({ cursor: "n" });
  });
  it("a failed post updates its target with the documented failure_reason and tells the creator in plain words", async () => {
    m.page.mockResolvedValue(page([row(1, { status: "failed", posted_at: null, url: null, failure_reason: "media_rejected" })]));
    expect(await run()).toMatchObject({ applied: 1 });
    expect(m.opUpdates[0]).toMatchObject({ remoteStatus: "failed", refusalCode: "MEDIA_REJECTED" });
    expect(m.targetUpdates).toEqual([{ id: "t1", status: "FAILED" }]);
    expect(m.postUpdates).toEqual([{ status: "FAILED" }]);
    const notice = m.notify.mock.calls[0][0];
    expect(notice).toMatchObject({ type: "POST_FAILED", dedupeKey: "swello-failed:op1" });
    expect(notice.body).toContain("rejected this video"); expect(notice.body).not.toContain("MEDIA_REJECTED");
    // Nothing went out: the share comes back in the same transaction (K5).
    expect(m.refund).toHaveBeenCalledWith(tx, expect.objectContaining({ id: "op1" }));
  });
  it("a post Swello cancelled on its own fails the target and tells the creator", async () => {
    m.page.mockResolvedValue(page([row(1, { status: "cancelled", posted_at: null, url: null })]));
    await run();
    expect(m.opUpdates[0]).toMatchObject({ remoteStatus: "cancelled", refusalCode: "CANCELLED" });
    expect(m.targetUpdates).toEqual([{ id: "t1", status: "FAILED" }]);
    expect(m.notify.mock.calls[0][0].body).toContain("cancelled");
  });
  it("our own cancel in flight wins over the feed; an older revision's cancel on the same account is history", async () => {
    m.page.mockResolvedValue(page([row(1)]));
    m.cancels = [{ id: "c-old", action: "CANCEL", state: "CANCEL_CONFIRMED", accountMappingId: "m1", requestBody: { scheduleOperationId: "op-old-revision" } }];
    expect(await run()).toMatchObject({ applied: 1 });
    m.cancels.push({ id: "c-now", action: "CANCEL", state: "CANCEL_ATTEMPTING", accountMappingId: "m1", requestBody: { scheduleOperationId: "op1" } });
    m.targets[0].status = "SCHEDULED"; m.targetUpdates = [];
    expect(await run()).toMatchObject({ applied: 0, unresolved: 1 });
    expect(m.targetUpdates).toEqual([]);
  });
  it("a 429 after a found row still applies that row and stores the cooldown once", async () => {
    const { SwelloError } = await import("../errors");
    m.ops = [op(1), op(2), op(3)];
    m.page.mockResolvedValueOnce(page([row(1)], true)).mockRejectedValueOnce(new SwelloError("HTTP", "READ_FAILED", 429, 120_000));
    expect(await run()).toMatchObject({ applied: 1, capped: true });
    const cooldowns = m.opUpdates.filter(data => data.statusCheckedAt && data.statusCheckedAt.getTime() > Date.now() + 100_000);
    expect(cooldowns).toHaveLength(1);
  });
  it("a 429 stores one provider-wide cooldown and stops", async () => {
    const { SwelloError } = await import("../errors");
    m.ops = [op(1), op(2)];
    m.page.mockRejectedValue(new SwelloError("HTTP", "READ_FAILED", 429, 120_000));
    const result = await run();
    expect(result).toMatchObject({ checked: 1, capped: true });
    expect(m.opUpdates).toHaveLength(1); expect(m.opUpdates[0].statusCheckedAt.getTime()).toBeGreaterThan(Date.now() + 100_000);
  });
});
