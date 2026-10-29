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
  // BOOSTED POSTING HAS ENDED (#1834, owner 2026-10-21: "turn off boosted
  // posting across the board for everyone"). Spec §2.2 used to approve a held
  // Swello post by flipping the row; that release is retired. Approval now
  // refuses and moves nothing (lib/messaging decideHeldSwelloPost).
  it.each<Surface>(["approve", "public approve"])("%s of a held post at Swello is refused and changes nothing", async surface => {
    await db.scheduledPost.update({ where: { id: pid }, data: { publishTransport: "SWELLO" } });
    const before = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: true } });
    expect(await run(surface)).toBe(false);
    const after = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: true } });
    const clockless = ({ updatedAt: _clock, ...row }: typeof after) => row;
    expect(clockless(after)).toEqual(clockless(before));
    noEffects();
  });
  // The retirement records a DENY of a held Swello post locally (the row keeps
  // its transport, so it stays fenced), and the reviewer's public deny
  // likewise; Swello is never called and no money or queue moves.
  it.each<Surface>(["reject", "public reject"])("%s of a held post at Swello is recorded locally and sends nothing", async surface => {
    await db.scheduledPost.update({ where: { id: pid }, data: { publishTransport: "SWELLO" } });
    expect(await run(surface)).toBe(true);
    const after = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: true } });
    expect(after).toMatchObject({ status: "REJECTED", publishTransport: "SWELLO", publishJobId: null, publishHandoff: null });
    expect(after.targets.map(target => target.status)).toEqual(["REJECTED"]);
    for (const effect of [effects.charge, effects.refund, effects.queue, effects.remove]) expect(effect).not.toHaveBeenCalled();
  });
  it("undo refuses an owned post without provenance, targets or downstream effects", async () => {
    await undoFixture();
    await db.scheduledPost.update({ where: { id: pid }, data: { publishTransport: "SWELLO" } });
    const before = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: true } });
    expect(await run("undo")).toBe(false);
    expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: true } })).toEqual(before);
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
  // Null transport, on both row shapes that exist in production: a normal post
  // (premiumRail false) and a Boosted post held from before #1834 (premiumRail
  // true). Every surface works on the normal post; on the held Boosted row
  // only APPROVE is retired (see the next test), so reject, public reject and
  // undo must keep working there.
  it.each<[Surface, boolean]>([["approve", false], ["reject", false], ["public approve", false], ["public reject", false], ["undo", false], ["reject", true], ["public reject", true], ["undo", true]])("%s still succeeds on the existing null transport (premiumRail=%s)", async (surface, premiumRail) => {
    await db.scheduledPost.update({ where: { id: pid }, data: { premiumRail } });
    if (surface === "undo") await undoFixture();
    expect(await run(surface)).toBe(true);
    const expected = surface === "undo" ? "PENDING_APPROVAL" : surface.includes("reject") ? "REJECTED" : "SCHEDULED";
    const row = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: true } });
    expect(row.status).toBe(expected); expect(row.targets[0].status).toBe(expected);
  });
  // BOOSTED POSTING HAS ENDED (#1834): a held Boosted row (premiumRail, null
  // transport) is never approved out, by the brand or through the public link.
  it.each<Surface>(["approve", "public approve"])("%s of a premiumRail post with null transport is refused Boosted posting has ended", async surface => {
    const before = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: true } });
    expect(before).toMatchObject({ premiumRail: true, publishTransport: null });
    if (surface === "approve") expect(await handleApprovalDecision(pid, null, "APPROVED", uid, "Synthetic")).toEqual({ success: false, error: "Boosted posting has ended" });
    else expect(await run(surface)).toBe(false);
    const after = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: true } });
    const clockless = ({ updatedAt: _clock, ...row }: typeof after) => row;
    expect(clockless(after)).toEqual(clockless(before));
    noEffects();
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
