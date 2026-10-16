/**
 * Owner, 2026-10-16: "Reschedule" on a FAILED Boosted post that never reached
 * Swello answered 409 "This post is managed by its publishing provider."
 */
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const f = vi.hoisted(() => ({ session: vi.fn(), impersonation: vi.fn(), find: vi.fn(), write: vi.fn(), resched: vi.fn(), queue: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: f.session }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: f.impersonation }));
vi.mock("@/lib/prisma", () => ({ prisma: { scheduledPost: { findFirst: f.find, update: f.write, updateMany: f.write }, $transaction: f.write } }));
vi.mock("@/lib/swello/reschedule-never-sent", () => ({ rescheduleNeverSentPending: f.resched }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: f.queue, getJob: f.queue }, engagementQueue: { add: f.queue, getJob: f.queue }, cancelWarmupJobs: f.queue, cancelPostReminderJob: f.queue, enqueuePostReminder: f.queue }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true })) }));
import { PATCH } from "../route";

const run = (body: Record<string, unknown>) => PATCH(new NextRequest("http://localhost:3100/api/posts/p1", { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), { params: Promise.resolve({ id: "p1" }) });
const LATER = new Date(Date.now() + 5 * 3_600_000).toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  f.session.mockResolvedValue({ userId: "owner" }); f.impersonation.mockResolvedValue(null);
  f.find.mockResolvedValue({ id: "p1", userId: "owner", status: "FAILED", publishTransport: "SWELLO_PENDING", premiumRail: true });
});

it("a FAILED never-sent row is rescheduled and sent: 200, no legacy write", async () => {
  f.resched.mockResolvedValue({ status: "RESCHEDULED", held: false, submit: { status: "RECEIPT_PENDING" } });
  const res = await run({ scheduledAt: LATER });
  expect(res.status).toBe(200);
  expect(f.resched).toHaveBeenCalledWith({ scheduledPostId: "p1", userId: "owner", scheduledAt: new Date(LATER) });
  expect(await res.json()).toMatchObject({ rescheduled: true, held: false, swello: "RECEIPT_PENDING" });
  expect(f.write).not.toHaveBeenCalled();
});

// B7/B12: the reason in its own words, never the raw code, and never
// "retries automatically" for a reason only the creator can fix.
it("a blocked send answers 202 and names the reason in words", async () => {
  f.resched.mockResolvedValue({ status: "RESCHEDULED", held: false, submit: { status: "BLOCKED", reason: "CREDIT_REFUSED" } });
  const res = await run({ scheduledAt: LATER });
  expect(res.status).toBe(202);
  const warning = (await res.json()).scheduleWarning;
  expect(warning).toMatch(/credits/);
  expect(warning).not.toContain("CREDIT_REFUSED");
  expect(warning).not.toMatch(/automatically/);
});
it("a LEAD_TIME block never promises an automatic retry", async () => {
  f.resched.mockResolvedValue({ status: "RESCHEDULED", held: false, submit: { status: "BLOCKED", reason: "LEAD_TIME" } });
  const warning = (await (await run({ scheduledAt: LATER })).json()).scheduleWarning;
  expect(warning).toMatch(/later time/);
  expect(warning).not.toMatch(/automatically|tries again/);
});

it("a Swello refusal is an error with Swello's own sentence, never 'pending'", async () => {
  f.resched.mockResolvedValue({ status: "RESCHEDULED", submit: { status: "REFUSED", reason: "SLOT", message: "Swello is full then. Next slot 10:00.", groupId: "g", operations: [] } });
  const res = await run({ scheduledAt: LATER });
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ code: "SWELLO_REFUSED", error: "Swello is full then. Next slot 10:00." });
});

it("disabled sending is a 503, not 'pending'", async () => {
  f.resched.mockResolvedValue({ status: "RESCHEDULED", submit: { status: "DISABLED" } });
  expect((await run({ scheduledAt: LATER })).status).toBe(503);
});

// Spec §2.1: a re-held post is scheduled with Swello too, and says it is held.
it("a re-held post answers 200 held AND scheduled with Swello, so the slideout shows Approve", async () => {
  f.resched.mockResolvedValue({ status: "RESCHEDULED", held: true, submit: { status: "RECEIPT_PENDING" } });
  const res = await run({ scheduledAt: LATER });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ rescheduled: true, held: true, swello: "RECEIPT_PENDING" });
});

it("passes a refusal through with its status and code", async () => {
  f.resched.mockResolvedValue({ status: "REFUSED", httpStatus: 400, body: { error: "too soon", code: "BOOSTED_MIN_LEAD_TIME" } });
  const res = await run({ scheduledAt: LATER });
  expect(res.status).toBe(400);
  expect(await res.json()).toMatchObject({ code: "BOOSTED_MIN_LEAD_TIME" });
});

// B5: a row Swello saw since the read is a 409 in plain words, never the
// misleading "managed by its publishing provider".
it("a row Swello has seen since the read gets an honest 409", async () => {
  f.resched.mockResolvedValue({ status: "NOT_ELIGIBLE" });
  const res = await run({ scheduledAt: LATER });
  expect(res.status).toBe(409);
  const body = await res.json();
  expect(body).toMatchObject({ code: "STATE_CHANGED" });
  expect(body.error).not.toMatch(/publishing provider/);
});

// B5 (owner, 2026-10-16: "even when I try to schedule ahead it gives me this
// problem"): SCHEDULED and held never-sent rows reschedule too.
it.each(["SCHEDULED", "PENDING_APPROVAL"])("a %s never-sent row takes the reschedule path", async status => {
  f.find.mockResolvedValue({ id: "p1", userId: "owner", status, publishTransport: "SWELLO_PENDING", premiumRail: true });
  f.resched.mockResolvedValue({ status: "RESCHEDULED", held: status === "PENDING_APPROVAL", submit: { status: "RECEIPT_PENDING" } });
  const res = await run({ scheduledAt: LATER });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ rescheduled: true, held: status === "PENDING_APPROVAL" });
  expect(f.resched).toHaveBeenCalledOnce();
});
it("any body beyond scheduledAt never takes this path", async () => {
  expect((await run({ scheduledAt: LATER, description: "x" })).status).toBe(409);
  expect((await run({ scheduledAt: LATER, videoId: "v" })).status).toBe(409);
  expect(f.resched).not.toHaveBeenCalled();
});

// B11: a 409 needs_confirmation sent nothing for the other accounts, so the
// answer never says "Sent to the posting partner": the creator must confirm.
it.each([
  ["no account accepted", [{ operationId: "a", result: { status: "CONFIRMATION_REQUIRED" } }, { operationId: "b", result: { status: "SKIPPED", reason: "NOT_AUTHORIZED" } }], true],
  ["one account accepted", [{ operationId: "a", result: { status: "RECEIPT_PENDING" } }, { operationId: "b", result: { status: "CONFIRMATION_REQUIRED" } }], false],
] as const)("a send waiting for the creator's confirmation (%s) asks them to confirm", async (_label, operations, nothingPosts) => {
  f.resched.mockResolvedValue({ status: "RESCHEDULED", held: false, submit: { status: "PENDING_CONFIRMATION", groupId: "g", operations } });
  const res = await run({ scheduledAt: LATER });
  expect(res.status).toBe(202);
  const warning: string = (await res.json()).scheduleWarning;
  expect(warning).toContain("The posting partner asked you to confirm this post first. Open the post in Ripple to review it and confirm, or pick a new time.");
  expect(warning.endsWith("Nothing posts until you confirm.")).toBe(nothingPosts);
  expect(warning).not.toMatch(/Sent to the posting partner|swello/i);
});
it("a send still unconfirmed for another reason keeps the waiting sentence", async () => {
  f.resched.mockResolvedValue({ status: "RESCHEDULED", held: false, submit: { status: "PENDING_CONFIRMATION", groupId: "g", operations: [{ operationId: "a", result: { status: "UNKNOWN" } }] } });
  expect((await (await run({ scheduledAt: LATER })).json()).scheduleWarning).toBe("Sent to the posting partner. Waiting for them to confirm.");
});
