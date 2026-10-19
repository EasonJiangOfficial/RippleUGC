import { describe, expect, it, vi } from "vitest";
import { SwelloClient } from "../client";
import { classifySwelloMutationError, currentSwelloScheduleGroup, hasSwelloScheduleReceipt, isDeadSwelloSchedule, isNotLiveSwelloSchedule, SwelloError, swelloErrorCode } from "../errors";

const http = (status: number, envelope?: unknown, retryAfterMs: number | null = null) => new SwelloError("HTTP", "UNKNOWN_COMMIT", status, retryAfterMs, envelope);

describe("B3: documented mutation outcomes (spec §3)", () => {
  it.each([
    "no_accounts", "too_many_accounts", "unknown_account", "account_unschedulable", "missing_caption", "invalid_scheduled_for",
    "scheduled_in_past", "scheduled_too_soon", "scheduled_too_far", "video_unreachable", "video_not_a_file", "video_too_large",
  ])("400 %s is a definitive refusal with its code", code => {
    expect(classifySwelloMutationError(http(400, { error: { code, message: "x" } }))).toEqual({ kind: "REFUSED", code: code.toUpperCase() });
  });
  it("401 and 404 are definitive refusals", () => {
    expect(classifySwelloMutationError(http(401, { error: { code: "unauthorized" } }))).toEqual({ kind: "REFUSED", code: "UNAUTHORIZED" });
    expect(classifySwelloMutationError(http(404, { error: { code: "not_found" } }))).toEqual({ kind: "REFUSED", code: "REMOTE_NOT_FOUND" });
  });
  it("429 and 503 are retryable, honoring Retry-After or the documented default", () => {
    expect(classifySwelloMutationError(http(429, { error: { code: "rate_limited" } }, 12_000))).toEqual({ kind: "RETRYABLE", code: "RATE_LIMITED", retryAfterMs: 12_000 });
    expect(classifySwelloMutationError(http(429, undefined))).toEqual({ kind: "RETRYABLE", code: "RATE_LIMITED", retryAfterMs: 60_000 });
    expect(classifySwelloMutationError(http(503, { error: { code: "temporarily_unavailable" } }))).toEqual({ kind: "RETRYABLE", code: "TEMPORARILY_UNAVAILABLE", retryAfterMs: 30_000 });
  });
  it("409 needs_confirmation and 423 locked keep their own outcomes", () => {
    expect(classifySwelloMutationError(http(409, { error: { code: "needs_confirmation" }, warnings: [] }))).toEqual({ kind: "CONFIRMATION_REQUIRED" });
    expect(classifySwelloMutationError(http(423, { error: { code: "locked" } }))).toEqual({ kind: "LOCKED" });
  });
  it.each([
    ["a timeout", new SwelloError("TIMEOUT", "UNKNOWN_COMMIT")],
    ["transport loss", new SwelloError("TRANSPORT", "UNKNOWN_COMMIT")],
    ["a malformed 2xx", new SwelloError("INVALID_RESPONSE", "UNKNOWN_COMMIT", 200)],
    ["a 400 without the envelope", http(400, "<html>")],
    ["a 409 that is not needs_confirmation", http(409, { error: { code: "conflict" } })],
    ["a 423 that is not locked", http(423, { error: { code: "other" } })],
    ["a 500", http(500, { error: { code: "boom" } })],
    ["a 502", http(502)],
    ["a 403", http(403, { error: { code: "forbidden" } })],
    ["a non-Swello error", new Error("anything")],
  ])("%s stays UNKNOWN", (_label, error) => {
    expect(classifySwelloMutationError(error)).toEqual({ kind: "UNKNOWN" });
  });
  it("a local refusal before HTTP is definitive; our own backoff is a retry", () => {
    expect(classifySwelloMutationError(new SwelloError("INVALID_INPUT", "REFUSED"))).toEqual({ kind: "REFUSED", code: "INVALID_INPUT" });
    expect(classifySwelloMutationError(new SwelloError("BACKOFF", "REFUSED", null, 5_000))).toEqual({ kind: "RETRYABLE", code: "RATE_LIMITED", retryAfterMs: 5_000 });
  });
  it("reads only an allowlisted code, never free text", () => {
    expect(swelloErrorCode(http(400, { error: { code: "Video Unreachable!" } }))).toBeNull();
    expect(swelloErrorCode(http(400, { error: { code: "video_unreachable", message: "secret" } }))).toBe("video_unreachable");
    expect(classifySwelloMutationError(http(400, { error: { code: "BAD CODE" } }))).toEqual({ kind: "UNKNOWN" });
  });
});

describe("journal facts", () => {
  const schedule = (over: Record<string, unknown> = {}) => ({ id: "s1", action: "SCHEDULE", state: "RECEIPT_PENDING", revision: 1, accountMappingId: "m", remoteContentId: 5, remotePostId: "p", receiptObservedAt: new Date(), receiptConfirmedAt: null, requestBody: {}, firstAttemptAt: new Date(), attemptToken: "t", leaseExpiresAt: null, ...over }) as never;
  it("B4: a POST receipt with remote IDs counts as a receipt; no IDs or no observation does not", () => {
    expect(hasSwelloScheduleReceipt(schedule())).toBe(true);
    expect(hasSwelloScheduleReceipt(schedule({ state: "RECEIPT_CONFIRMED", receiptConfirmedAt: new Date() }))).toBe(true);
    expect(hasSwelloScheduleReceipt(schedule({ remotePostId: null }))).toBe(false);
    expect(hasSwelloScheduleReceipt(schedule({ receiptObservedAt: null }))).toBe(false);
    expect(hasSwelloScheduleReceipt(schedule({ state: "UNKNOWN" }))).toBe(false);
    expect(hasSwelloScheduleReceipt(schedule({ state: "RECEIPT_CONFIRMED", receiptConfirmedAt: null }))).toBe(false);
  });
  it("B2: a refused schedule with no remote IDs, or one cancelled with proof, is dead", () => {
    const refused = schedule({ state: "REFUSED", remoteContentId: null, remotePostId: null });
    expect(isDeadSwelloSchedule(refused, [refused])).toBe(true);
    const live = schedule({ state: "RECEIPT_CONFIRMED", receiptConfirmedAt: new Date() });
    const cancel = { id: "c", action: "CANCEL", state: "CANCEL_CONFIRMED", requestBody: { scheduleOperationId: "s1" } } as never;
    expect(isDeadSwelloSchedule(live, [live])).toBe(false);
    expect(isDeadSwelloSchedule(live, [live, cancel])).toBe(true);
    expect(isDeadSwelloSchedule(live, [live, { ...(cancel as object), state: "CANCEL_UNKNOWN" } as never])).toBe(false);
  });
  it("B2: not-live siblings are refused, unclaimed intents and no-write warnings", () => {
    expect(isNotLiveSwelloSchedule(schedule({ state: "REFUSED", remoteContentId: null, remotePostId: null }))).toBe(true);
    expect(isNotLiveSwelloSchedule(schedule({ state: "INTENT", remoteContentId: null, remotePostId: null, firstAttemptAt: null, attemptToken: null }))).toBe(true);
    expect(isNotLiveSwelloSchedule(schedule({ state: "CONFIRMATION_REQUIRED", remoteContentId: null, remotePostId: null }))).toBe(true);
    expect(isNotLiveSwelloSchedule(schedule({ state: "UNKNOWN", remoteContentId: null, remotePostId: null }))).toBe(false);
    expect(isNotLiveSwelloSchedule(schedule())).toBe(false);
  });
  it("the newest revision is the live group; rows of older revisions are history, unnamed rows fail closed", () => {
    const old = schedule({ id: "old", revision: 1, state: "REFUSED" }), next = schedule({ id: "new", revision: 2 });
    const oldCancel = { id: "oc", action: "CANCEL", revision: 1, requestBody: { scheduleOperationId: "old" } } as never;
    const stray = { id: "x", action: "CANCEL", revision: 1, requestBody: {} } as never;
    const { revision, group, tied } = currentSwelloScheduleGroup([old, next, oldCancel, stray]);
    expect(revision).toBe(2); expect(group.map(op => (op as { id: string }).id)).toEqual(["new"]); expect(tied.map(op => (op as { id: string }).id)).toEqual(["x"]);
  });
});

describe("B4: one posts page, every row parsed on its own", () => {
  const good = { object: "post", id: "instagram_1", platform: "instagram", account: "a", account_id: 1, content_id: 2, status: "queued", url: null, posted_at: null, stats: null };
  const setup = (body: unknown) => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));
    return { fetcher, client: new SwelloClient({ apiKey: "sw_test" }, { fetch: fetcher as typeof fetch }) };
  };
  it("skips a malformed or unsupported row instead of failing the page, and bounds the query with since", async () => {
    const { client, fetcher } = setup({ data: { object: "list", has_more: false, next_cursor: null, posts: [good, { ...good, id: "threads_1", platform: "threads" }, { id: 7 }, { ...good, id: "instagram_2", status: "invented" }] } });
    expect(await client.postsPage({ status: "all", since: "2026-10-04", limit: 500 })).toEqual({ rows: [expect.objectContaining({ id: "instagram_1" })], hasMore: false, nextCursor: null, skipped: 3,
      unparsed: [{ platform: "threads", account_id: 1, posted_at: null }, { platform: undefined, account_id: undefined }, { platform: "instagram", account_id: 1, posted_at: null }] });
    expect(String(fetcher.mock.calls[0][0])).toBe("https://api.swello.ai/v1/posts?since=2026-10-04&limit=500&status=all");
  });
  it("accepts a list envelope without total or metrics_as_of", async () => {
    const { client } = setup({ data: { object: "list", has_more: true, next_cursor: "n2", posts: [good] } });
    expect(await client.postsPage()).toMatchObject({ hasMore: true, nextCursor: "n2", rows: [expect.objectContaining({ id: "instagram_1" })] });
  });
  it("still refuses an invalid envelope or a continuation without a cursor", async () => {
    await expect(setup({ data: { object: "post" } }).client.postsPage()).rejects.toMatchObject({ kind: "INVALID_RESPONSE", outcome: "READ_FAILED" });
    await expect(setup({ data: { object: "list", has_more: true, next_cursor: null, posts: [] } }).client.postsPage()).rejects.toMatchObject({ kind: "PAGINATION" });
  });
});
