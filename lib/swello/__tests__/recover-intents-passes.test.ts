import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ parked: vi.fn(), known: vi.fn(), page: vi.fn(), dispatch: vi.fn(), config: vi.fn(), release: vi.fn(), settle: vi.fn(), refuse: vi.fn(), notify: vi.fn(), current: vi.fn(), order: [] as string[] }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  swelloOperation: { findMany: (args: { where: Record<string, unknown> }) => "action" in args.where ? m.parked(args) : m.known(args) },
  $transaction: (fn: (tx: unknown) => unknown) => fn({ $queryRaw: vi.fn(), swelloOperation: { findUnique: m.current } }),
} }));
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: m.config }));
vi.mock("../dispatcher", () => ({ dispatchSwelloSchedule: (...args: unknown[]) => { m.order.push("dispatch"); return m.dispatch(...args); } }));
vi.mock("../client", () => ({ SwelloClient: class { postsPage = m.page; } }));
vi.mock("../operation-journal", () => ({ releaseSwelloRetryInTx: (...args: unknown[]) => { m.order.push("release"); return m.release(...args); } }));
vi.mock("../unknown-schedule-reconciliation", async original => ({ ...await original<typeof import("../unknown-schedule-reconciliation")>(), settleUncertainSwelloSchedule: m.settle, refuseSwelloScheduleInTx: m.refuse, notifySwelloScheduleRefused: m.notify }));
import { retryParkedSwelloSchedules, settleUnconfirmableSwelloWarnings } from "../recover-intents";
import { SWELLO_FEED_CACHE_MS } from "../remote-edit";

const NOW = new Date("2026-10-05T12:00:00Z");
const SLOT = "2026-10-06T18:00:00.000Z";
const parked = { id: "op", version: 3, state: "UNKNOWN", clientReference: "ref", remoteAccountId: 718, firstAttemptAt: new Date("2026-10-05T11:50:00Z"), requestBody: { scheduled_for: SLOT }, accountMapping: { platform: "INSTAGRAM" }, scheduledPost: { userId: "owner" } };
const ours = { id: "instagram_9", account_id: 718, content_id: 77, platform: "instagram", status: "queued", requested_for: SLOT, scheduled_for: SLOT };
const page = (rows: unknown[], hasMore = false) => ({ rows, hasMore, nextCursor: hasMore ? "n" : null, skipped: 0 });
const retry = () => retryParkedSwelloSchedules({}, { now: () => NOW });
beforeEach(() => {
  vi.clearAllMocks(); m.order = [];
  m.config.mockReturnValue({ apiKey: "synthetic" }); m.parked.mockResolvedValue([parked]); m.known.mockResolvedValue([]); m.page.mockResolvedValue(page([]));
  m.release.mockResolvedValue({ id: "op", state: "INTENT" }); m.dispatch.mockResolvedValue({ status: "RECEIPT_PENDING" }); m.settle.mockResolvedValue("received");
});

describe("B3: a parked 429/503 is resent only after a GET check that no post exists", () => {
  it("does nothing while dispatch is off", async () => {
    m.config.mockReturnValue(null);
    expect(await retry()).toEqual({ results: [] }); expect(m.parked).not.toHaveBeenCalled(); expect(m.page).not.toHaveBeenCalled();
  });
  it("selects only parked, ID-less attempts whose Retry-After passed", async () => {
    m.parked.mockResolvedValue([]); await retry();
    expect(m.parked).toHaveBeenCalledWith(expect.objectContaining({ where: { action: "SCHEDULE", state: "UNKNOWN", refusalCode: { startsWith: "RETRY:" }, remoteContentId: null, remotePostId: null, leaseExpiresAt: { lte: NOW }, scheduledPost: { publishTransport: "SWELLO" } } }));
    expect(m.page).not.toHaveBeenCalled();
  });
  it("checks GET /v1/posts?status=scheduled&since, then releases and resends the same intent", async () => {
    expect(await retry()).toEqual({ results: [{ operationId: "op", result: { status: "RECEIPT_PENDING" } }] });
    expect(m.page).toHaveBeenCalledWith({ status: "scheduled", since: "2026-10-04", limit: 500 });
    expect(m.release).toHaveBeenCalledWith(expect.anything(), "op", 3, NOW);
    expect(m.order).toEqual(["release", "dispatch"]);
    expect(m.dispatch).toHaveBeenCalledWith({ operationId: "op", userId: "owner" }, { fetch: undefined, now: expect.any(Function) });
  });
  it("a post that exists becomes the receipt: never a second POST", async () => {
    m.page.mockResolvedValue(page([ours]));
    expect(await retry()).toEqual({ results: [{ operationId: "op", result: { status: "RECEIVED" } }] });
    expect(m.settle).toHaveBeenCalledWith(parked, { verdict: "received", match: expect.objectContaining({ id: "instagram_9", content_id: 77 }) }, expect.any(Function));
    expect(m.release).not.toHaveBeenCalled(); expect(m.dispatch).not.toHaveBeenCalled();
  });
  it.each([
    ["an unfinished feed", () => m.page.mockResolvedValue(page([], true))],
    ["a row that cannot be ruled out", () => m.page.mockResolvedValue(page([{ ...ours, account_id: undefined }]))],
  ])("%s waits for the next tick", async (_label, arrange) => {
    arrange();
    expect(await retry()).toEqual({ results: [{ operationId: "op", result: { status: "UNRESOLVED" } }] });
    expect(m.release).not.toHaveBeenCalled(); expect(m.dispatch).not.toHaveBeenCalled();
  });
  it("a failed read is never evidence of absence", async () => {
    m.page.mockRejectedValue(new Error("503"));
    expect(await retry()).toEqual({ results: [{ operationId: "op", result: { status: "UNRESOLVED" } }] });
    expect(m.release).not.toHaveBeenCalled(); expect(m.dispatch).not.toHaveBeenCalled();
  });
  it("an attempt inside Swello's ~5-minute feed cache: absence proves nothing yet, so nothing is resent", async () => {
    m.parked.mockResolvedValue([{ ...parked, firstAttemptAt: new Date(+NOW - SWELLO_FEED_CACHE_MS + 1_000) }]);
    expect(await retry()).toEqual({ results: [{ operationId: "op", result: { status: "UNRESOLVED" } }] });
    expect(m.release).not.toHaveBeenCalled(); expect(m.dispatch).not.toHaveBeenCalled();
  });
  it("inside that window a row the feed already shows is still adopted at once", async () => {
    m.parked.mockResolvedValue([{ ...parked, firstAttemptAt: new Date(+NOW - 60_000) }]);
    m.page.mockResolvedValue(page([ours]));
    expect(await retry()).toEqual({ results: [{ operationId: "op", result: { status: "RECEIVED" } }] });
    expect(m.release).not.toHaveBeenCalled(); expect(m.dispatch).not.toHaveBeenCalled();
  });
  it("a lost release (another writer moved it) never sends", async () => {
    m.release.mockResolvedValue(null);
    expect(await retry()).toEqual({ results: [{ operationId: "op", result: { status: "STALE" } }] });
    expect(m.dispatch).not.toHaveBeenCalled();
  });
});

describe("B11: a warning that can no longer be confirmed is settled and refunded", () => {
  const row = (scheduledFor: string) => ({ id: "warn", version: 2, scheduledPostId: "post", requestBody: { scheduled_for: scheduledFor }, scheduledPost: { userId: "owner" } });
  const live = { id: "warn", state: "CONFIRMATION_REQUIRED", version: 2, remoteContentId: null, remotePostId: null, scheduledPostId: "post" };
  beforeEach(() => { m.current.mockResolvedValue(live); m.refuse.mockResolvedValue({ userId: "owner", refundedCredits: 0.5 }); });
  it("under Swello's 2-hour lead: REFUSED CONFIRMATION_EXPIRED, creator told with the refund", async () => {
    m.parked.mockResolvedValue([row(new Date(+NOW + 90 * 60_000).toISOString())]);
    expect(await settleUnconfirmableSwelloWarnings({}, { now: () => NOW })).toEqual({ settled: ["warn"] });
    expect(m.refuse).toHaveBeenCalledWith(expect.anything(), live, expect.objectContaining({ refusalCode: "CONFIRMATION_EXPIRED" }));
    expect(m.notify).toHaveBeenCalledWith({ userId: "owner", scheduledPostId: "post", operationId: "warn", code: "CONFIRMATION_EXPIRED", refundedCredits: 0.5 });
    expect(m.parked).toHaveBeenCalledWith(expect.objectContaining({ where: { action: "SCHEDULE", state: "CONFIRMATION_REQUIRED", remoteContentId: null, remotePostId: null } }));
  });
  it("still confirmable: left alone", async () => {
    m.parked.mockResolvedValue([row(new Date(+NOW + 3 * 3_600_000).toISOString())]);
    expect(await settleUnconfirmableSwelloWarnings({}, { now: () => NOW })).toEqual({ settled: [] });
    expect(m.refuse).not.toHaveBeenCalled(); expect(m.notify).not.toHaveBeenCalled();
  });
  it("a confirmation that started meanwhile wins", async () => {
    m.parked.mockResolvedValue([row(new Date(+NOW + 60_000).toISOString())]);
    m.current.mockResolvedValue({ ...live, state: "ATTEMPTING" });
    expect(await settleUnconfirmableSwelloWarnings({}, { now: () => NOW })).toEqual({ settled: [] });
    expect(m.refuse).not.toHaveBeenCalled();
  });
});
