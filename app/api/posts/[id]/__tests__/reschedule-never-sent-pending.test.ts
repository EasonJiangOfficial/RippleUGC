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
  f.resched.mockResolvedValue({ status: "RESCHEDULED", submit: { status: "RECEIPT_PENDING" } });
  const res = await run({ scheduledAt: LATER });
  expect(res.status).toBe(200);
  expect(f.resched).toHaveBeenCalledWith({ scheduledPostId: "p1", userId: "owner", scheduledAt: new Date(LATER) });
  expect(await res.json()).toMatchObject({ rescheduled: true, swello: "RECEIPT_PENDING" });
  expect(f.write).not.toHaveBeenCalled();
});

it("a blocked send answers 202 and names the reason", async () => {
  f.resched.mockResolvedValue({ status: "RESCHEDULED", submit: { status: "BLOCKED", reason: "CREDIT_REFUSED" } });
  const res = await run({ scheduledAt: LATER });
  expect(res.status).toBe(202);
  expect((await res.json()).scheduleWarning).toContain("CREDIT_REFUSED");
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

it("a re-held post answers 200 held, so the slideout shows Approve", async () => {
  f.resched.mockResolvedValue({ status: "HELD" });
  const res = await run({ scheduledAt: LATER });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ rescheduled: true, held: true });
});

it("passes a refusal through with its status and code", async () => {
  f.resched.mockResolvedValue({ status: "REFUSED", httpStatus: 400, body: { error: "too soon", code: "BOOSTED_MIN_LEAD_TIME" } });
  const res = await run({ scheduledAt: LATER });
  expect(res.status).toBe(400);
  expect(await res.json()).toMatchObject({ code: "BOOSTED_MIN_LEAD_TIME" });
});

it("a row Swello has seen still gets the 409", async () => {
  f.resched.mockResolvedValue({ status: "NOT_ELIGIBLE" });
  const res = await run({ scheduledAt: LATER });
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ code: "POST_TRANSPORT_OWNED" });
});

it("a SCHEDULED pending row, or any body beyond scheduledAt, never takes this path", async () => {
  f.find.mockResolvedValue({ id: "p1", userId: "owner", status: "SCHEDULED", publishTransport: "SWELLO_PENDING", premiumRail: true });
  expect((await run({ scheduledAt: LATER })).status).toBe(409);
  f.find.mockResolvedValue({ id: "p1", userId: "owner", status: "FAILED", publishTransport: "SWELLO_PENDING", premiumRail: true });
  expect((await run({ scheduledAt: LATER, description: "x" })).status).toBe(409);
  expect((await run({ scheduledAt: LATER, videoId: "v" })).status).toBe(409);
  expect(f.resched).not.toHaveBeenCalled();
});
