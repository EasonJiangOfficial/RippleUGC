/**
 * Owner, 2026-10-16: "Reschedule" on a FAILED Boosted post that never reached
 * Swello answered 409 "This post is managed by its publishing provider." The
 * gate now releases such a row to the normal schedule path.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const f = vi.hoisted(() => ({ session: vi.fn(), impersonation: vi.fn(), find: vi.fn(), write: vi.fn(), release: vi.fn(), queue: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: f.session }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: f.impersonation }));
vi.mock("@/lib/prisma", () => ({ prisma: { scheduledPost: { findFirst: f.find, update: f.write, updateMany: f.write }, $transaction: f.write } }));
vi.mock("@/lib/swello/release-never-sent", () => ({ releaseNeverSentPendingTransport: f.release }));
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

async function code(res: Response): Promise<string | undefined> {
  return ((await res.json().catch(() => ({}))) as { code?: string }).code;
}

it("a FAILED never-sent pending row is released and leaves the transport gate", async () => {
  f.release.mockResolvedValue(true);
  const res = await run({ scheduledAt: LATER });
  expect(f.release).toHaveBeenCalledWith({ scheduledPostId: "p1", userId: "owner" });
  expect(await code(res)).not.toBe("POST_TRANSPORT_OWNED");
});

it("a row Swello has seen (release refused) still gets the 409", async () => {
  f.release.mockResolvedValue(false);
  const res = await run({ scheduledAt: LATER });
  expect(res.status).toBe(409);
  expect(await code(res)).toBe("POST_TRANSPORT_OWNED");
});

it("a SCHEDULED pending row is not released (the sweep owns its retry)", async () => {
  f.find.mockResolvedValue({ id: "p1", userId: "owner", status: "SCHEDULED", publishTransport: "SWELLO_PENDING", premiumRail: true });
  const res = await run({ scheduledAt: LATER });
  expect(f.release).not.toHaveBeenCalled();
  expect(res.status).toBe(409);
});

it("a media or account change is never a release", async () => {
  const res = await run({ scheduledAt: LATER, videoId: "other" });
  expect(f.release).not.toHaveBeenCalled();
  expect(res.status).toBe(409);
});
