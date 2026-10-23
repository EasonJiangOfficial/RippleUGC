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
it("refuses impersonation before any post or remote mutation", async () => {
  f.impersonation.mockResolvedValue(NextResponse.json({ error: "forbidden" }, { status: 403 }));
  expect((await run()).status).toBe(403); expect(f.find).not.toHaveBeenCalled(); expect(f.edit).not.toHaveBeenCalled();
});
it("does not disclose or edit a foreign owner's post", async () => {
  f.find.mockResolvedValue(null);
  expect((await run()).status).toBe(404); expect(f.edit).not.toHaveBeenCalled();
});

// B12 (owner, 2026-10-16: "Swello edit refused: GROUP_NOT_CONFIRMED"): every
// refusal reaching the route is a sentence; the code stays a machine field.
// Owner, 2026-10-16: "when I changed the time from 10pm to 8pm it showed that
// message it didnt work". A held post at Swello takes the edit now
// (remote-edit.ts), so TERMINAL means it really ended: never "Approve it first".
