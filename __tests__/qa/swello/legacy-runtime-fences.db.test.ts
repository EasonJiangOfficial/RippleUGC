import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
const effects = vi.hoisted(() => ({ queue: vi.fn(), reminder: vi.fn(), charge: vi.fn(), refund: vi.fn(), sheet: vi.fn(), provider: vi.fn(), track: vi.fn(), destination: "PUBLISH_QUEUE" }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: effects.queue }, enqueuePostReminder: effects.reminder }));
vi.mock("@/lib/scheduling/hooks", () => ({ recordScheduledPostPublishable: effects.charge, refundUnplaceableScheduledPost: effects.refund }));
vi.mock("@/lib/scheduling/destination", async (original) => ({ ...await original<typeof import("@/lib/scheduling/destination")>(), resolvePublishDestination: async () => effects.destination }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: effects.sheet }));
vi.mock("@/lib/providers/post-for-me", () => ({ getPostForMePublishStatus: effects.provider }));
vi.mock("@/lib/sync/track-published-post", () => ({ trackPublishedPost: effects.track }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn() }));
vi.mock("@/lib/notification-service", () => ({ notifyCreatorPostStranded: vi.fn() }));
import { enqueueScheduledPublish } from "@/lib/scheduling/enqueue";
import { reEnqueueScheduledPublish } from "@/lib/posts/recover-scheduled";
import { recoverStuckPublishingTarget } from "@/lib/posting/publish-recovery";
const enabled = process.env.QA_LANE === "swelloatomictest";
const prefix = `qa-legacy-fences-${randomUUID()}`;
const uid = `${prefix}-user`, pid = `${prefix}-post`, aid = `${prefix}-account`, tid = `${prefix}-target`;
const scheduledAt = new Date(Date.now() + 86400000);
const input = { postId: pid, scheduledAt, intent: { origin: "CREATOR_API" as const, userId: uid, campaignId: null, hasVideo: true, hasTargets: true, willPublish: true, plan: "PRO" as const } };
describe.skipIf(!enabled)("real PostgreSQL legacy transport claims", () => {
  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL!);
    if (!["127.0.0.1", "localhost"].includes(url.hostname) || url.pathname !== "/ripplev2_qa_swelloatomictest") throw Error("Requires exact disposable Swello QA lane");
    await prisma.user.create({ data: { id: uid, email: `${uid}@example.invalid`, role: "CREATOR" } });
    await prisma.connectedAccount.create({ data: { id: aid, userId: uid, platform: "TIKTOK", platformUserId: prefix, username: "synthetic", accessToken: "", provider: "POST_FOR_ME" } });
    await prisma.scheduledPost.create({ data: { id: pid, userId: uid, description: "unchanged", scheduledAt } });
    await prisma.postTarget.create({ data: { id: tid, scheduledPostId: pid, connectedAccountId: aid } });
  });
  beforeEach(async () => {
    vi.resetAllMocks(); effects.destination = "PUBLISH_QUEUE"; effects.charge.mockReset(); effects.sheet.mockResolvedValue({ ok: true });
    await prisma.scheduledPost.update({ where: { id: pid }, data: { publishTransport: null, publishHandoff: null, publishJobId: null, status: "SCHEDULED" } });
    await prisma.postTarget.update({ where: { id: tid }, data: { status: "PUBLISHING", providerPostId: "old-provider-id", platformPostId: null, publishedAt: null } });
  });
  afterAll(async () => {
    await prisma.postLog.deleteMany({ where: { scheduledPostId: pid } });
    await prisma.postTarget.deleteMany({ where: { id: tid } });
    await prisma.scheduledPost.deleteMany({ where: { id: pid } });
    await prisma.connectedAccount.deleteMany({ where: { id: aid } });
    await prisma.user.deleteMany({ where: { id: uid } });
    await prisma.$disconnect();
  });
  it.each(["SWELLO", "UNKNOWN", ""])("persisted %s blocks both enqueue and stale re-enqueue", async (publishTransport) => {
    await prisma.scheduledPost.update({ where: { id: pid }, data: { publishTransport } });
    await expect(enqueueScheduledPublish(input)).rejects.toThrow(/legacy publishing/);
    expect(await reEnqueueScheduledPublish({ postId: pid, expectedPublishJobId: null, scheduledAt, now: Date.now(), reason: "synthetic" })).toBe(false);
    for (const fn of [effects.queue, effects.reminder, effects.charge, effects.refund, effects.sheet]) expect(fn).not.toHaveBeenCalled();
  });
  it.each(["PUBLISH_QUEUE", "EXTERNAL_SHEET"])("ownership changes before %s CAS: no job, Sheet call or refund", async (destination) => {
    effects.destination = destination;
    effects.charge.mockImplementationOnce(async () => { await prisma.scheduledPost.update({ where: { id: pid }, data: { publishTransport: "SWELLO" } }); });
    await expect(enqueueScheduledPublish(input)).rejects.toThrow(/legacy publishing/);
    expect(await prisma.scheduledPost.findUnique({ where: { id: pid }, select: { publishTransport: true, publishJobId: true, publishHandoff: true } })).toEqual({ publishTransport: "SWELLO", publishJobId: null, publishHandoff: null });
    for (const fn of [effects.queue, effects.reminder, effects.refund, effects.sheet]) expect(fn).not.toHaveBeenCalled();
  });
  it("preserves compensation when the post is deleted before its marker claim", async () => {
    effects.charge.mockImplementationOnce(async () => { await prisma.scheduledPost.delete({ where: { id: pid } }); });
    try {
      await expect(enqueueScheduledPublish(input)).rejects.toThrow(/removed/);
      expect(effects.refund).toHaveBeenCalledOnce();
      expect(effects.queue).not.toHaveBeenCalled();
      expect(effects.sheet).not.toHaveBeenCalled();
    } finally {
      await prisma.scheduledPost.upsert({ where: { id: pid }, create: { id: pid, userId: uid, description: "unchanged", scheduledAt }, update: {} });
      await prisma.postTarget.upsert({ where: { id: tid }, create: { id: tid, scheduledPostId: pid, connectedAccountId: aid }, update: {} });
    }
  });
  it.each(["published", "failed", "pending"])("a delayed %s provider GET cannot settle after ownership changes", async (status) => {
    effects.provider.mockImplementationOnce(async () => { await prisma.scheduledPost.update({ where: { id: pid }, data: { publishTransport: "SWELLO" } }); return { status, platformPostId: "must-not-store", error: "synthetic" }; });
    expect(await recoverStuckPublishingTarget({ id: tid, providerPostId: "old-provider-id", providerAccountId: "fixture", connectedAccountId: aid, scheduledPostId: pid, platform: "TIKTOK", username: "synthetic", publishingSince: new Date(Date.now() - 7 * 3600000) })).toBe("error");
    expect(await prisma.postTarget.findUnique({ where: { id: tid }, select: { status: true, platformPostId: true } })).toEqual({ status: "PUBLISHING", platformPostId: null });
    expect(effects.track).not.toHaveBeenCalled();
    expect(await prisma.postLog.count({ where: { scheduledPostId: pid } })).toBe(0);
  });
  it.each(["PUBLISH_QUEUE", "EXTERNAL_SHEET"])("legacy %s marker persists before external delivery", async (destination) => {
    effects.destination = destination;
    const inspect = async () => { const post = await prisma.scheduledPost.findUniqueOrThrow({ where: { id: pid } }); expect(post.publishTransport).toBeNull(); expect(destination === "PUBLISH_QUEUE" ? post.publishJobId : post.publishHandoff).not.toBeNull(); return { ok: true }; };
    effects.queue.mockImplementationOnce(inspect); effects.sheet.mockImplementationOnce(inspect);
    await expect(enqueueScheduledPublish(input)).resolves.toMatchObject({ destination });
    expect(effects.queue).toHaveBeenCalledTimes(destination === "PUBLISH_QUEUE" ? 1 : 0);
    expect(effects.sheet).toHaveBeenCalledTimes(destination === "EXTERNAL_SHEET" ? 1 : 0);
  });
});
