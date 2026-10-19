import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const sign = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: sign }));
import { canonicalSwelloRequest } from "../operation-journal";
import { sendSwelloConfirmation } from "../confirmation-sender";
const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const now = new Date("2026-09-10T12:00:00Z");
const body = { accounts: [287], caption: "Exact caption", video_url: "https://example.invalid/video", scheduled_for: "2026-09-11T12:00:00Z" };
const source = { kind: "ripple-swello-source-v2", video: { id: "video", storagePath: "videos/owner/final.mp4" }, targets: [{ targetId: "target", connectedAccountId: "account", accountMappingId: "mapping", remoteAccountId: 287, platform: "INSTAGRAM" }] };
const operation = { id: "op", remoteAccountId: 287, clientReference: "original-reference", requestBody: body, authorizationSnapshot: { kind: "ripple-swello-authorized-v1", groupId: "625a5a9e-3905-4a94-9e6b-fcabcfaa3ea1", revision: 1, source, sourceHash: hash(source), expectedOperationCount: 1, operationIds: ["op"], operationHashes: { op: hash(body) }, media: { issuedAt: now.toISOString(), expiresAt: new Date(+now + 3_600_000).toISOString(), sourceHash: hash(source.video) }, credit: { accountId: "credit", required: 0.5, charged: 0.5, refunded: 0 } } };
const FRESH = "https://media.example.invalid/final.mp4?signature=fresh";
beforeEach(() => { vi.stubEnv("SWELLO_API_KEY", "synthetic"); vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"); sign.mockReset().mockResolvedValue(FRESH); });
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
const receipt = () => ({ data: { object: "schedule", content_id: 993, video: { url: body.video_url, bytes: 100, source_url: null }, posts: [{ id: "instagram_synthetic", platform: "instagram", account: "synthetic", account_id: 287, status: "queued", scheduled_for: "2026-09-11T12:17:00Z", requested_for: body.scheduled_for, jitter_minutes: 17, post_date: "2026-09-11" }], warnings: [] } });
const run = (fetcher: typeof fetch, at = now) => sendSwelloConfirmation(operation as never, "INSTAGRAM", "fixed-attempt-key", { fetch: fetcher, now: () => at });
it.each(["missing targets", "repriced legacy"])("refuses malformed %s authorization before forced HTTP", async variant => {
  const candidate = structuredClone(operation);
  if (variant === "missing targets") {
    Reflect.deleteProperty(candidate.authorizationSnapshot.source, "targets");
    candidate.authorizationSnapshot.sourceHash = hash(candidate.authorizationSnapshot.source);
  } else candidate.authorizationSnapshot.credit.required = candidate.authorizationSnapshot.credit.charged = 1;
  const fetcher = vi.fn<typeof fetch>();
  expect(await sendSwelloConfirmation(candidate as never, "INSTAGRAM", "fixed-attempt-key", { fetch: fetcher, now: () => now })).toEqual({ status: "UNKNOWN" });
  expect(fetcher).not.toHaveBeenCalled();
});
it("B11: sends the stored wire body with force and a freshly signed video_url of the stamped video, nothing else", async () => {
  vi.stubEnv("SWELLO_API_KEY", "synthetic"); vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  const fetcher = vi.fn<typeof fetch>(async () => new Response("{}", { status: 409 }));
  expect(await sendSwelloConfirmation(operation as never, "INSTAGRAM", "fixed-attempt-key", { fetch: fetcher, now: () => now })).toEqual({ status: "UNKNOWN" });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(sign).toHaveBeenCalledWith("videos/owner/final.mp4", 3600);
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ ...body, video_url: FRESH, client_reference: "original-reference", force: true });
  expect(operation.requestBody).toEqual(body);
});
it("B11: a confirm an hour after the warning re-signs instead of failing for good on the dead link", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(receipt()));
  const later = new Date(+now + 3_600_000);
  expect(await run(fetcher, later)).toMatchObject({ status: "RECEIPT_PENDING", remotePostId: "instagram_synthetic" });
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).video_url).toBe(FRESH);
});
it("B11: a failed signature never sends", async () => {
  sign.mockRejectedValue(new Error("storage down"));
  const fetcher = vi.fn<typeof fetch>();
  expect(await run(fetcher)).toEqual({ status: "UNKNOWN" }); expect(fetcher).not.toHaveBeenCalled();
});
it("consumes a strict needs_confirmation 409 without another forced request", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({
    error: { code: "needs_confirmation" },
    warnings: [{ code: "duplicate_video" }],
  }, { status: 409 }));
  expect(await run(fetcher)).toEqual({ status: "UNKNOWN" });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ ...body, video_url: FRESH, client_reference: "original-reference", force: true });
});
it.each(["scheduled", "queued", "assigned", "in progress"])("accepts the exact bound %s receipt and preserves provider IDs/time", async status => {
  const payload = receipt(); payload.data.posts[0].status = status;
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(payload));
  expect(await run(fetcher)).toEqual({ status: "RECEIPT_PENDING", remoteContentId: 993, remotePostId: "instagram_synthetic", remoteScheduledFor: new Date("2026-09-11T12:17:00Z") });
  expect(fetcher).toHaveBeenCalledOnce();
});
it.each([null, "ORIGINAL-REFERENCE"])("K19: an echoed client_reference of %j is no contradiction", async echo => {
  const payload = receipt(); Object.assign(payload.data, { client_reference: echo }); Object.assign(payload.data.posts[0], { client_reference: echo });
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(payload));
  expect(await run(fetcher)).toMatchObject({ status: "RECEIPT_PENDING", remotePostId: "instagram_synthetic" });
});
it.each([
  { account_id: 288 }, { platform: "tiktok" }, { requested_for: "2026-09-11T13:00:00Z" },
  { id: "" }, { client_reference: "foreign" }, { status: "failed" }, { scheduled_for: "invalid" },
])("rejects mismatched or malformed receipt %j without retry", async patch => {
  const payload = receipt(); Object.assign(payload.data.posts[0], patch);
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(payload));
  expect(await run(fetcher)).toEqual({ status: "UNKNOWN" }); expect(fetcher).toHaveBeenCalledOnce();
});
it.each(["content", "reference", "multiple", "missing"])("rejects %s envelope evidence without retry", async variant => {
  const payload = receipt();
  if (variant === "content") payload.data.content_id = 2_147_483_648;
  if (variant === "reference") Object.assign(payload.data, { client_reference: "foreign" });
  if (variant === "multiple") payload.data.posts.push({ ...payload.data.posts[0], id: "second" });
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(variant === "missing" ? {} : payload));
  expect(await run(fetcher)).toEqual({ status: "UNKNOWN" }); expect(fetcher).toHaveBeenCalledOnce();
});
it("malformed JSON and rejected fetch remain unknown with one HTTP attempt", async () => {
  for (const fetcher of [vi.fn<typeof fetch>(async () => new Response("{")), vi.fn<typeof fetch>(async () => { throw new TypeError("connection lost"); })]) {
    expect(await run(fetcher)).toEqual({ status: "UNKNOWN" }); expect(fetcher).toHaveBeenCalledOnce();
  }
});
it("timeout aborts the one request without retry", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>((_url, init) => new Promise((_resolve, reject) => { init!.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }); }));
  const result = run(fetcher); await vi.advanceTimersByTimeAsync(10_001);
  expect(await result).toEqual({ status: "UNKNOWN" }); expect(fetcher).toHaveBeenCalledOnce();
});
it.each(["disabled", "lead-passed"])("%s never accesses the network", async variant => {
  if (variant === "disabled") vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
  const fetcher = vi.fn<typeof fetch>();
  const at = variant === "lead-passed" ? new Date(body.scheduled_for) : now;
  const candidate = structuredClone(operation);
  if (variant === "lead-passed") candidate.authorizationSnapshot.media.expiresAt = new Date(+at + 3_600_000).toISOString();
  expect(await sendSwelloConfirmation(candidate as never, "INSTAGRAM", "fixed-attempt-key", { fetch: fetcher, now: () => at })).toEqual({ status: "UNKNOWN" }); expect(fetcher).not.toHaveBeenCalled();
});
it("a confirmed trial reel is resent as a trial reel: trial_reel rides along with force, unchanged", async () => {
  const trial = structuredClone(operation);
  const trialBody = { ...body, trial_reel: true, facebook_crosspost: true };
  trial.requestBody = trialBody as never;
  trial.authorizationSnapshot.operationHashes.op = hash(trialBody);
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(receipt()));
  expect(await sendSwelloConfirmation(trial as never, "INSTAGRAM", "fixed-attempt-key", { fetch: fetcher, now: () => now })).toMatchObject({ status: "RECEIPT_PENDING" });
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ ...trialBody, video_url: FRESH, client_reference: "original-reference", force: true });
});
it.each([["trial_reel_daily_cap", "TRIAL_REEL_DAILY_CAP"], ["trial_reel_not_eligible", "TRIAL_REEL_NOT_ELIGIBLE"]])("D6: a forced resend refused with %s is a trial reel refusal, not UNKNOWN", async (wire, code) => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ error: { code: wire, message: "synthetic" } }, { status: 400 }));
  expect(await run(fetcher)).toEqual({ status: "REFUSED", code });
  expect(fetcher).toHaveBeenCalledOnce();
});
it("any other 400 refusal on a forced resend still consumes the attempt as UNKNOWN", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ error: { code: "invalid_caption" } }, { status: 400 }));
  expect(await run(fetcher)).toEqual({ status: "UNKNOWN" });
});
