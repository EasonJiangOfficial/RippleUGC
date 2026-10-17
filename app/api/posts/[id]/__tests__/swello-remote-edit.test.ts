import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
const f = vi.hoisted(() => ({ session: vi.fn(), impersonation: vi.fn(), find: vi.fn(), edit: vi.fn(), write: vi.fn(), debit: vi.fn(), refund: vi.fn(), queue: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: f.session }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: f.impersonation }));
vi.mock("@/lib/prisma", () => ({ prisma: { scheduledPost: { findFirst: f.find, update: f.write, updateMany: f.write }, $transaction: f.write } }));
vi.mock("@/lib/swello/remote-edit", async original => ({ ...await original<any>(), editRemoteSwelloPost: f.edit }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: f.queue, getJob: f.queue }, engagementQueue: { add: f.queue, getJob: f.queue }, cancelWarmupJobs: f.queue, cancelPostReminderJob: f.queue, enqueuePostReminder: f.queue }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/scheduling/hooks", async original => ({ ...await original<any>(), recordScheduledPostPublishable: f.debit, reconcilePremiumPostCharge: f.debit }));
vi.mock("@/lib/credits/refund", async original => ({ ...await original<any>(), refundCredits: f.refund, refundCreditsInTx: f.refund }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true })) }));
import { PATCH } from "../route";
const run = () => PATCH(new NextRequest("http://localhost:3100/api/posts/local", { method: "PATCH", body: JSON.stringify({ description: "changed" }), headers: { "content-type": "application/json" } }), { params: Promise.resolve({ id: "local" }) });
beforeEach(() => {
  vi.clearAllMocks();
  f.session.mockResolvedValue({ userId: "owner" }); f.impersonation.mockResolvedValue(null);
  f.find.mockResolvedValue({ id: "local", userId: "owner", publishTransport: "SWELLO", description: "old" });
  f.edit.mockResolvedValue({ status: "RESULTS", results: [{ operationId: "op", status: "RECEIPT_PENDING" }] });
});
it("uses owner scope and does not run native writes, queues, debit or refund", async () => {
  expect((await run()).status).toBe(202);
  expect(f.find).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "local", userId: "owner" } }));
  expect(f.edit).toHaveBeenCalledWith({ userId: "owner", scheduledPostId: "local" }, { description: "changed" });
  for (const call of [f.write, f.debit, f.refund, f.queue]) expect(call).not.toHaveBeenCalled();
});
it("refuses impersonation before any post or remote mutation", async () => {
  f.impersonation.mockResolvedValue(NextResponse.json({ error: "forbidden" }, { status: 403 }));
  expect((await run()).status).toBe(403); expect(f.find).not.toHaveBeenCalled(); expect(f.edit).not.toHaveBeenCalled();
});
it("does not disclose or edit a foreign owner's post", async () => {
  f.find.mockResolvedValue(null);
  expect((await run()).status).toBe(404); expect(f.edit).not.toHaveBeenCalled();
});
it.each([
  [[{ operationId: "A", status: "RECEIPT_CONFIRMED" }], 200],
  [[{ operationId: "A", status: "UNKNOWN" }], 202],
  [[{ operationId: "A", status: "REFUSED", reason: "LOCKED" }], 423],
  [[{ operationId: "A", status: "RECEIPT_CONFIRMED" }, { operationId: "B", status: "INTENT", reason: "TARGET_CHANGED" }], 202],
] as const)("returns truthful remote outcomes %j", async (results, status) => {
  f.edit.mockResolvedValue({ status: "RESULTS", results });
  const response = await run(); expect(response.status).toBe(status);
  const body = await response.json(); expect(body.swelloEdit.results).toEqual(results);
  // B12: the LOCKED sentence from the one reason-to-copy map.
  if (status === 423) expect(body).toMatchObject({ code: "LOCKED", error: expect.stringContaining("locked it") });
  // B8: never a plain success unless every change is confirmed.
  expect(body.held).toBe(false);
  if (status === 202) expect(typeof body.scheduleWarning).toBe("string");
  if (status === 200) expect(body).not.toHaveProperty("scheduleWarning");
  for (const call of [f.write, f.debit, f.refund, f.queue]) expect(call).not.toHaveBeenCalled();
});

// B12 (owner, 2026-10-16: "Swello edit refused: GROUP_NOT_CONFIRMED"): every
// refusal reaching the route is a sentence; the code stays a machine field.
it.each(["GROUP_NOT_CONFIRMED", "INVALID_GROUP", "MUTATION_PENDING", "LOCKED"])("answers %s in words, never the raw code", async reason => {
  const { SwelloEditRefusal } = await import("@/lib/swello/remote-edit");
  f.edit.mockRejectedValue(new SwelloEditRefusal(reason));
  const response = await run();
  expect(response.status).toBe(reason === "LOCKED" ? 423 : 409);
  const body = await response.json();
  expect(body.code).toBe(reason);
  expect(body.error).not.toMatch(/[A-Z]+_[A-Z_]+/);
  expect(body.error).not.toMatch(/Swello edit refused/);
});
// Owner, 2026-10-16: "when I changed the time from 10pm to 8pm it showed that
// message it didnt work". A held post at Swello takes the edit now
// (remote-edit.ts), so TERMINAL means it really ended: never "Approve it first".
it("a held post at Swello whose edit is refused TERMINAL hears the terminal sentence", async () => {
  const { SwelloEditRefusal } = await import("@/lib/swello/remote-edit");
  const { swelloRefusalCopy } = await import("@/lib/swello/refusal-copy");
  f.find.mockResolvedValue({ id: "local", userId: "owner", publishTransport: "SWELLO", status: "PENDING_APPROVAL", description: "old" });
  f.edit.mockRejectedValue(new SwelloEditRefusal("TERMINAL"));
  const body = await (await run()).json();
  expect(body).toEqual({ code: "TERMINAL", error: swelloRefusalCopy("TERMINAL") });
  expect(body.error).not.toMatch(/Approve it first/);
});
it("a held post's confirmed edit answers 200 held, with no warning", async () => {
  f.find.mockResolvedValue({ id: "local", userId: "owner", publishTransport: "SWELLO", status: "PENDING_APPROVAL", description: "old" });
  f.edit.mockResolvedValue({ status: "RESULTS", results: [{ operationId: "A", status: "RECEIPT_CONFIRMED" }] });
  const response = await run();
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.held).toBe(true);
  expect(body).not.toHaveProperty("scheduleWarning");
});
it("an account Swello refused earlier stays off the post, and the answer names it", async () => {
  f.edit.mockResolvedValue({ status: "RESULTS", results: [{ operationId: "A", status: "RECEIPT_CONFIRMED" }], offAccounts: [{ platform: "TIKTOK", username: "fixture_tiktok" }] });
  const confirmed = await run();
  expect(confirmed.status).toBe(200);
  expect((await confirmed.json()).scheduleWarning).toBe("@fixture_tiktok on TikTok stays off this post; the other accounts got the change.");
  f.edit.mockResolvedValue({ status: "RESULTS", results: [{ operationId: "A", status: "UNKNOWN" }], offAccounts: [{ platform: "TIKTOK", username: "fixture_tiktok" }] });
  const pending = await run();
  expect(pending.status).toBe(202);
  const warning = (await pending.json()).scheduleWarning;
  expect(warning).toMatch(/stays off this post\.$/);
  expect(warning).not.toMatch(/swello/i);
});
