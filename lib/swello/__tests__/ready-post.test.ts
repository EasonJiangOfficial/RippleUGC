import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ authorize: vi.fn(), dispatch: vi.fn(), config: vi.fn(), notify: vi.fn(), log: vi.fn(), findPost: vi.fn(), findLog: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { scheduledPost: { findUnique: m.findPost }, postLog: { create: m.log, findFirst: m.findLog } } }));
vi.mock("@/lib/notification-service", () => ({ createNotification: m.notify }));
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: m.config }));
vi.mock("../authorization", async original => ({ ...(await original<typeof import("../authorization")>()), authorizeSwelloSchedule: m.authorize }));
vi.mock("../dispatcher", () => ({ dispatchSwelloSchedule: m.dispatch }));
import { SwelloAuthorizationRefusal } from "../authorization";
import { SwelloScheduleRefusal } from "../schedule-snapshot";
import { lastSwelloBlockReason, submitReadySwelloPost, swelloBlockCopy, SWELLO_BLOCK_LOG_PREFIX } from "../ready-post";
const input = { userId: "creator", scheduledPostId: "post" };
beforeEach(() => {
  vi.clearAllMocks();
  m.config.mockReturnValue({ apiKey: "synthetic" });
  m.authorize.mockResolvedValue({ groupId: "group", operationIds: ["one", "two"], replayed: false });
  m.dispatch.mockResolvedValue({ status: "RECEIPT_PENDING" });
  m.findPost.mockResolvedValue({ userId: "creator", scheduledAt: new Date("2099-01-01T00:00:00Z") });
  m.notify.mockResolvedValue({ ok: true, notificationId: "n1" });
  m.log.mockResolvedValue({});
});
describe("ready-post coordinator", () => {
  it("disabled does not read, charge or send", async () => {
    m.config.mockReturnValue(null);
    expect(await submitReadySwelloPost(input)).toEqual({ status: "DISABLED" });
    expect(m.authorize).not.toHaveBeenCalled(); expect(m.dispatch).not.toHaveBeenCalled();
  });
  it("authorizes the complete stable revision before dispatching each target", async () => {
    const result = await submitReadySwelloPost(input);
    expect(m.authorize).toHaveBeenCalledExactlyOnceWith({ ...input, revision: 1, transport: "SWELLO" });
    expect(m.authorize.mock.invocationCallOrder[0]).toBeLessThan(m.dispatch.mock.invocationCallOrder[0]);
    expect(m.dispatch.mock.calls.map(call => call[0])).toEqual([{ operationId: "one", userId: "creator" }, { operationId: "two", userId: "creator" }]);
    expect(result.status).toBe("RECEIPT_PENDING");
  });
  it.each([new SwelloScheduleRefusal("UNSUPPORTED_SETTINGS"), new SwelloScheduleRefusal("UNSUPPORTED_FACEBOOK"), new SwelloAuthorizationRefusal("CREDIT_REFUSED"), new SwelloAuthorizationRefusal("PRIOR_OPERATION")])("surfaces typed refusal without any send", async error => {
    m.authorize.mockRejectedValueOnce(error);
    expect(await submitReadySwelloPost(input)).toEqual({ status: "BLOCKED", reason: error.reason });
    expect(m.dispatch).not.toHaveBeenCalled();
  });
  it("D5: a trial reel refused at authorization is never dispatched; its siblings are, and the save says why", async () => {
    m.authorize.mockResolvedValueOnce({ groupId: "group", operationIds: ["one", "two"], replayed: false, refused: [{ operationId: "one", code: "TRIAL_REEL_NOT_ELIGIBLE" }] });
    const result = await submitReadySwelloPost(input);
    expect(m.dispatch.mock.calls.map(call => call[0].operationId)).toEqual(["two"]);
    expect(result).toMatchObject({ status: "REFUSED", reason: "TRIAL_REEL_NOT_ELIGIBLE", message: "Boosted posting: Instagram hasn't turned on trial reels for this account yet, so this one wasn't posted. Your other platforms still post." });
  });
  it("F3: a pre-funded post whose refused trial reel got its unit back says so", async () => {
    m.authorize.mockResolvedValueOnce({ groupId: "group", operationIds: ["one", "two"], replayed: false, refused: [{ operationId: "one", code: "TRIAL_REEL_NOT_ELIGIBLE", creditsBack: true }] });
    expect(await submitReadySwelloPost(input)).toMatchObject({ status: "REFUSED", message: "Boosted posting: Instagram hasn't turned on trial reels for this account yet, so this one wasn't posted. Your other platforms still post, and the credits for it are back." });
  });
  it("does not retry an unknown target and still handles its independent sibling", async () => {
    m.dispatch.mockResolvedValueOnce({ status: "UNKNOWN" });
    const result = await submitReadySwelloPost(input);
    expect(result.status).toBe("PENDING_CONFIRMATION"); expect(m.dispatch).toHaveBeenCalledTimes(2);
  });
  it("does not misreport a lost persistence response as successful or retry it", async () => {
    m.dispatch.mockRejectedValueOnce(new Error("private persistence detail"));
    const result = await submitReadySwelloPost(input);
    expect(result).toMatchObject({ status: "PENDING_CONFIRMATION", operations: [{ result: { status: "UNCONFIRMED" } }, { result: { status: "RECEIPT_PENDING" } }] });
    expect(JSON.stringify(result)).not.toContain("private"); expect(m.dispatch).toHaveBeenCalledTimes(2);
  });
  it("a skipped dispatch is not an accepted receipt", async () => {
    m.dispatch.mockResolvedValueOnce({ status: "SKIPPED", reason: "LEAD_TIME" });
    expect((await submitReadySwelloPost(input)).status).toBe("PENDING_CONFIRMATION");
  });
  it("a send-time slot refusal is returned as REFUSED with its message, not folded into pending", async () => {
    m.dispatch.mockResolvedValueOnce({ status: "REFUSED", reason: "BOOSTED_OUTSIDE_POSTING_WINDOW", message: "Swello would not accept this time: x" });
    const result = await submitReadySwelloPost(input);
    expect(result).toMatchObject({ status: "REFUSED", reason: "BOOSTED_OUTSIDE_POSTING_WINDOW", message: "Swello would not accept this time: x", groupId: "group" });
    expect(m.dispatch).toHaveBeenCalledTimes(2);
  });
});

// B7 (owner, 2026-10-16): a post blocked for a lasting reason showed SCHEDULED,
// was retried silently, then FAILED with a false lead-time notice.
describe("a BLOCKED submit persists its reason and tells the creator once", () => {
  it("names credits for CREDIT_REFUSED: one notification per reason and slot, plus a PostLog carrying the reason", async () => {
    m.authorize.mockRejectedValueOnce(new SwelloAuthorizationRefusal("CREDIT_REFUSED"));
    expect(await submitReadySwelloPost(input)).toEqual({ status: "BLOCKED", reason: "CREDIT_REFUSED" });
    expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({
      userId: "creator",
      body: expect.stringContaining("credits"),
      dedupeKey: `swello-blocked:post:CREDIT_REFUSED:${new Date("2099-01-01T00:00:00Z").getTime()}`,
    }));
    expect(m.notify.mock.calls[0][0].body).not.toMatch(/lead time/i);
    expect(m.log).toHaveBeenCalledWith({ data: expect.objectContaining({ scheduledPostId: "post", message: expect.stringContaining(`${SWELLO_BLOCK_LOG_PREFIX} [CREDIT_REFUSED].`) }) });
  });
  it("a repeat of the same block (the sweep every 2 minutes) adds no second log", async () => {
    m.notify.mockResolvedValue({ ok: true, deduped: true });
    m.authorize.mockRejectedValueOnce(new SwelloScheduleRefusal("VIDEO_NOT_READY"));
    await submitReadySwelloPost(input);
    expect(m.log).not.toHaveBeenCalled();
  });
  it("a transient block (a race) is retried silently", async () => {
    m.authorize.mockRejectedValueOnce(new SwelloAuthorizationRefusal("SOURCE_CHANGED"));
    await submitReadySwelloPost(input);
    expect(m.notify).not.toHaveBeenCalled();
    expect(m.log).not.toHaveBeenCalled();
  });
  it("never promises an automatic retry for LEAD_TIME", () => {
    expect(swelloBlockCopy("LEAD_TIME")).not.toMatch(/automatic/i);
    expect(swelloBlockCopy("LEAD_TIME")).toMatch(/later time/);
    expect(swelloBlockCopy("PLAN_INELIGIBLE")).toMatch(/plan/i);
  });
  it("reads the persisted reason back for the sweep's failure copy", async () => {
    m.findLog.mockResolvedValue({ message: `${SWELLO_BLOCK_LOG_PREFIX} [TARGET_NOT_READY]. x` });
    expect(await lastSwelloBlockReason("post")).toBe("TARGET_NOT_READY");
    m.findLog.mockResolvedValue(null);
    expect(await lastSwelloBlockReason("post")).toBeNull();
  });
});

// Owner, 2026-10-17: a Boosted Drive import with native TikTok choices was
// retried every 2 minutes with a notice promising an automatic send that could
// never happen. Only an edit to the post clears it, so the notice names that.
describe("a post-settings block names the fix and never promises a retry", () => {
  const nativeTikTokDrivePost = { userId: "creator", scheduledAt: new Date("2099-01-01T00:00:00Z"), video: { driveFileId: "drive-file" }, targets: [{ swelloUseAccountDefaults: false, connectedAccount: { platform: "TIKTOK" } }] };
  it("native TikTok on a Drive upload: the post's own fix, then the folder's, once per slot", async () => {
    m.findPost.mockResolvedValue(nativeTikTokDrivePost);
    m.authorize.mockRejectedValueOnce(new SwelloScheduleRefusal("UNSUPPORTED_SETTINGS"));
    expect(await submitReadySwelloPost(input)).toEqual({ status: "BLOCKED", reason: "UNSUPPORTED_SETTINGS" });
    const notice = m.notify.mock.calls[0][0];
    expect(notice).toMatchObject({ title: "Your Boosted post was not sent", dedupeKey: `swello-blocked:post:UNSUPPORTED_SETTINGS:${nativeTikTokDrivePost.scheduledAt.getTime()}` });
    expect(notice.body).toBe("This Drive upload could not be scheduled for Boosted posting: TikTok on Boosted posting uses the account's own posting settings. Open the post, turn on \"Use this account's posting defaults\" for TikTok, then pick a new time. Turn it on in this deal's Drive auto-post settings too, so new uploads can go out.");
    expect(m.log).toHaveBeenCalledWith({ data: expect.objectContaining({ message: `${SWELLO_BLOCK_LOG_PREFIX} [UNSUPPORTED_SETTINGS]. ${notice.body}` }) });
  });
  it.each<[string, { tiktokNeedsDefaults: boolean; fromDrive: boolean }, string]>([
    ["a non-Drive post", { tiktokNeedsDefaults: true, fromDrive: false }, "UNSUPPORTED_SETTINGS"],
    ["another unsupported setting", { tiktokNeedsDefaults: false, fromDrive: true }, "UNSUPPORTED_SETTINGS"],
    ["a Facebook target", { tiktokNeedsDefaults: false, fromDrive: false }, "UNSUPPORTED_FACEBOOK"],
  ])("%s: no partner name, no automatic retry, a new time", (_label, post, reason) => {
    const copy = swelloBlockCopy(reason, post);
    expect(copy).not.toMatch(/swello|automatic|tries again/i);
    expect(copy).toMatch(/pick a new time/);
    expect(copy.includes("Drive")).toBe(false);
  });
  it("a block that clears outside the post keeps its automatic-send promise", () => {
    expect(swelloBlockCopy("CREDIT_REFUSED", { tiktokNeedsDefaults: true, fromDrive: true })).toMatch(/credits.*automatically/);
  });
});

