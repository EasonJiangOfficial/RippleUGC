import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
const effects = vi.hoisted(() => ({ charge: vi.fn(), refund: vi.fn(), state: vi.fn(), queue: vi.fn(), remove: vi.fn(), email: vi.fn(), notify: vi.fn(), event: vi.fn() }));
vi.mock("@/lib/scheduling/hooks", async original => ({ ...(await original<typeof import("@/lib/scheduling/hooks")>()), recordScheduledPostPublishable: effects.charge, premiumPostChargeState: effects.state }));
vi.mock("@/lib/credits/refund", async original => ({ ...(await original<typeof import("@/lib/credits/refund")>()), refundCreditsInTx: effects.refund }));
vi.mock("@/lib/scheduling/destination", async original => ({ ...(await original<typeof import("@/lib/scheduling/destination")>()), resolvePublishDestination: vi.fn(async () => "PUBLISH_QUEUE") }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: effects.queue, getJob: effects.remove }, enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/email/approval-decision", () => ({ sendApprovalDecisionEmail: effects.email }));
vi.mock("@/lib/notification-service", () => ({ createNotification: effects.notify }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: effects.event }));
import { prisma as appDb } from "@/lib/prisma";
import { handleApprovalDecision } from "@/lib/messaging";
import { applyReviewLinkDecision } from "@/lib/review-link/actions";
import { cancelLinkApproval } from "@/lib/review-link/cancel";
const db = makeTestPrisma();
const uid = "swello-review-creator", pid = "swello-review-post", vid = "swello-review-video", aid = "swello-review-account";
async function clear() { await db.scheduledPost.deleteMany({ where: { id: pid } }); await db.video.deleteMany({ where: { id: vid } }); await db.connectedAccount.deleteMany({ where: { id: aid } }); await db.user.deleteMany({ where: { id: uid } }); }
beforeEach(async () => {
  vi.restoreAllMocks(); vi.clearAllMocks(); effects.state.mockResolvedValue({ paid: false }); effects.charge.mockResolvedValue(undefined); effects.notify.mockResolvedValue(undefined); effects.remove.mockResolvedValue(null);
  await clear();
  await db.user.create({ data: { id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "PRO", trialDecisionMade: true } });
  await db.video.create({ data: { id: vid, userId: uid, filename: "final.mp4", storagePath: "synthetic/review.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
  await db.connectedAccount.create({ data: { id: aid, userId: uid, platform: "INSTAGRAM", platformUserId: aid, username: "synthetic", accessToken: "synthetic" } });
  await db.scheduledPost.create({ data: { id: pid, userId: uid, videoId: vid, description: "synthetic", status: "PENDING_APPROVAL", premiumRail: true, scheduledAt: new Date(Date.now() + 86_400_000), reviewPublicId: "synthetic-token", reviewLinkExpiresAt: new Date(Date.now() + 86_400_000), targets: { create: { connectedAccountId: aid, status: "PENDING_APPROVAL" } } } });
});
afterAll(async () => { await clear(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); });
type Surface = "approve" | "reject" | "public approve" | "public reject" | "undo";
async function run(surface: Surface) {
  if (surface === "undo") return (await cancelLinkApproval(pid)).ok;
  if (surface.startsWith("public")) return (await applyReviewLinkDecision(pid, null, surface === "public approve" ? "APPROVED" : "REJECTED", null, "synthetic-token")).ok;
  return (await handleApprovalDecision(pid, null, surface === "approve" ? "APPROVED" : "REJECTED", uid, "Synthetic")).success;
}
async function undoFixture() { await db.scheduledPost.update({ where: { id: pid }, data: { status: "SCHEDULED", publishJobId: "synthetic-job", reviewDecidedVia: "PUBLIC_LINK" } }); await db.postTarget.updateMany({ where: { scheduledPostId: pid }, data: { status: "SCHEDULED" } }); }
function noEffects() { for (const effect of Object.values(effects)) expect(effect).not.toHaveBeenCalled(); }
describe("stored transport fences actual review mutations", () => {
  // Spec §2.2 (2203c385a): a held post that is ALREADY scheduled with Swello
  // is approved by flipping the row only. Nothing is sent, charged, refunded
  // or queued, and Swello keeps its time.
  it.each<Surface>(["approve", "public approve"])("%s of a held post at Swello flips only the row and sends nothing", async surface => {
    await db.scheduledPost.update({ where: { id: pid }, data: { publishTransport: "SWELLO" } });
    const before = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid } });
    expect(await run(surface)).toBe(true);
    const after = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: true } });
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO", scheduledAt: before.scheduledAt, publishJobId: null, publishHandoff: null });
    expect(after.targets.map(target => target.status)).toEqual(["SCHEDULED"]);
    for (const effect of [effects.charge, effects.refund, effects.queue, effects.remove]) expect(effect).not.toHaveBeenCalled();
  });
  it.each<Surface>(["reject", "public reject", "undo"])("%s refuses an owned post without provenance, targets or downstream effects", async surface => {
    if (surface === "undo") await undoFixture();
    await db.scheduledPost.update({ where: { id: pid }, data: { publishTransport: "SWELLO" } });
    const before = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: true } });
    expect(await run(surface)).toBe(false);
    const after = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: true } });
    // Spec §2.2/§2.5 (2203c385a): the public link now decides a held Swello
    // post, so a refused deny reaches the link's own provenance stamp and
    // rollback (lib/review-link/actions.ts, unchanged), which moves only the
    // generic clock. Provenance, reason, status, targets: all unchanged.
    const clockless = ({ updatedAt: _clock, ...row }: typeof after) => row;
    if (surface === "public reject") expect(clockless(after)).toEqual(clockless(before));
    else expect(after).toEqual(before);
    noEffects();
  });
  it.each<Surface>(["approve", "reject", "public approve", "public reject", "undo"])("%s loses atomically to an ownership writer holding the real Post lock", async surface => {
    if (surface === "undo") await undoFixture();
    let entered!: () => void, release!: () => void;
    const locked = new Promise<void>(resolve => { entered = resolve; }); const gate = new Promise<void>(resolve => { release = resolve; });
    const writer = db.$transaction(async tx => { await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${pid} FOR UPDATE`; await tx.scheduledPost.update({ where: { id: pid }, data: { publishTransport: "SWELLO" } }); entered(); await gate; });
    await locked;
    const original = appDb.scheduledPost.findUnique.bind(appDb.scheduledPost);
    let read!: () => void; const firstRead = new Promise<void>(resolve => { read = resolve; });
    // The test consumes only the awaited delegate result, not Prisma relation chaining.
    vi.spyOn(appDb.scheduledPost, "findUnique").mockImplementationOnce((async (args: Parameters<typeof original>[0]) => { const row = await original(args); read(); return row; }) as unknown as typeof original);
    const pending = run(surface); await firstRead; release(); await writer;
    expect(await pending).toBe(false);
    const after = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: true } });
    expect(after.publishTransport).toBe("SWELLO"); expect(after.status).toBe(surface === "undo" ? "SCHEDULED" : "PENDING_APPROVAL");
    expect(after.reviewDecidedVia).toBe(surface === "undo" ? "PUBLIC_LINK" : null);
    expect(after.targets[0].status).toBe(surface === "undo" ? "SCHEDULED" : "PENDING_APPROVAL"); noEffects();
  });
  it.each<Surface>(["approve", "reject", "public approve", "public reject", "undo"])("%s still succeeds on the existing null transport", async surface => {
    if (surface === "undo") await undoFixture();
    expect(await run(surface)).toBe(true);
    const expected = surface === "undo" ? "PENDING_APPROVAL" : surface.includes("reject") ? "REJECTED" : "SCHEDULED";
    const row = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: true } });
    expect(row.status).toBe(expected); expect(row.targets[0].status).toBe(expected);
  });
  it.each<Surface>(["approve", "reject", "public approve", "public reject", "undo"])("%s refuses unknown non-null ownership", async surface => {
    if (surface === "undo") await undoFixture();
    await db.scheduledPost.update({ where: { id: pid }, data: { publishTransport: "FUTURE_PROVIDER" } });
    expect(await run(surface)).toBe(false); noEffects();
  });
  it.each<Surface>(["approve", "reject", "public approve", "public reject", "undo"])("%s fails closed on a missing transport projection", async surface => {
    if (surface === "undo") await undoFixture();
    const original = appDb.scheduledPost.findUnique.bind(appDb.scheduledPost);
    vi.spyOn(appDb.scheduledPost, "findUnique").mockImplementationOnce((async (args: Parameters<typeof original>[0]) => {
      const row = await original(args);
      // Deliberately incomplete adapter projection; never a real DB NULL.
      return { ...row, publishTransport: undefined };
    }) as unknown as typeof original);
    expect(await run(surface)).toBe(false); noEffects();
  });
  it("already applied public decisions still replay without writes", async () => {
    await db.scheduledPost.update({ where: { id: pid }, data: { publishTransport: "SWELLO", status: "SCHEDULED", reviewDecidedVia: "PUBLIC_LINK" } });
    expect(await applyReviewLinkDecision(pid, null, "APPROVED", null)).toMatchObject({ ok: true, applied: false }); noEffects();
  });
});
