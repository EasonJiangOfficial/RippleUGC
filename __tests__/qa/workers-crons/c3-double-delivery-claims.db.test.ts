/**
 * workers-crons C3 — WHICH claim is the fleet-wide single-publish guarantee.
 *
 * The map records the invariant as "worker/index.ts:897 — the atomic
 * SCHEDULED|PUBLISHING -> PUBLISHING claim gated on publishJobId is the
 * fleet-wide single-publish guarantee; count===0 means abort, never race a
 * second set of provider calls."
 *
 * That is NOT what the statement does. Its WHERE is
 * `status: { in: ["SCHEDULED", "PUBLISHING"] }`, and PUBLISHING is deliberately
 * inside the set (C5: a stalled re-delivery must be able to re-enter). So when
 * BullMQ's stalled checker re-delivers a job that is still running — the same
 * `job.id`, therefore the same `publishJobId`, therefore past rungs 6-8 — BOTH
 * processors' post-level claims return `count: 1` and both walk into the
 * per-target loop.
 *
 * What actually stops the second set of provider calls is the PER-TARGET claim
 * (worker/index.ts ~:1245), whose WHERE is `status: { in: ["SCHEDULED",
 * "FAILED"] }` and therefore excludes a target another processor already moved
 * to PUBLISHING or PUBLISHED.
 *
 * This test drives both statements concurrently with `Promise.all` against the
 * lane database and records which one is the guarantee. It is the difference
 * between an invariant that is true and one that is merely written down, on the
 * path where being wrong means a post published twice.
 *
 * ═══ THE RULING (2026-09-06) ═══════════════════════════════════════════════
 * Measured on the lane database: `Promise.all([postClaim(), postClaim()])`
 * returns `count: 1` from BOTH statements. The map was wrong, and the code was
 * right — `PUBLISHING` is inside that WHERE deliberately so a stalled
 * re-delivery can finish a half-done post (C5), and there is no way to make
 * the post-level claim single-winner without giving that up.
 *
 * So the ASSERTION moved to the truth rather than the code moving to the
 * assertion. The first test below now pins the intentional re-entrancy (if a
 * later change makes the post-level claim exclusive, C5 has silently broken
 * and this test says so), and the per-target claim is pinned as the real
 * guarantee. The comment at worker/index.ts's post-level claim was corrected
 * in the same commit to say which statement is which.
 *
 * Lane DB.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";

const RUN = `c3-${Date.now().toString(36)}`;
const userId = `${RUN}-user`;
const videoId = `${RUN}-video`;
const postId = `${RUN}-post`;
const accountId = `${RUN}-account`;
const JOB = `post-${postId}-1`;
let targetId = "";

beforeAll(async () => {
  await prisma.user.create({
    data: { id: userId, email: `${RUN}@qa.ripple.local`, name: "C3 creator", plan: "PRO" },
  });
  await prisma.video.create({
    data: {
      id: videoId,
      userId,
      filename: "c3.mp4",
      storagePath: `videos/${videoId}.mp4`,
      sizeBytes: BigInt(1),
      mimeType: "video/mp4",
    },
  });
  await prisma.connectedAccount.create({
    data: { id: accountId, userId, platform: "YOUTUBE", username: "c3", accessToken: "x", platformUserId: accountId },
  });
  await prisma.scheduledPost.create({
    data: {
      id: postId,
      userId,
      videoId,
      description: "c3",
      status: "SCHEDULED",
      publishJobId: JOB,
      scheduledAt: new Date(Date.now() - 60_000),
      targets: { create: [{ connectedAccountId: accountId, status: "SCHEDULED" }] },
    },
  });
  targetId = (await prisma.postTarget.findFirstOrThrow({ where: { scheduledPostId: postId } })).id;
});

afterAll(async () => {
  await prisma.postLog.deleteMany({ where: { scheduledPostId: postId } });
  await prisma.postTarget.deleteMany({ where: { scheduledPostId: postId } });
  await prisma.scheduledPost.deleteMany({ where: { id: postId } });
  await prisma.connectedAccount.deleteMany({ where: { id: accountId } });
  await prisma.video.deleteMany({ where: { id: videoId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

/** worker/index.ts ~:903, verbatim shape (minus the edit-hold fragment). */
const postClaim = () =>
  prisma.scheduledPost.updateMany({
    where: { id: postId, publishJobId: JOB, status: { in: ["SCHEDULED", "PUBLISHING"] } },
    data: { status: "PUBLISHING" },
  });

/** worker/index.ts ~:1245, verbatim shape. */
const targetClaim = () =>
  prisma.postTarget.updateMany({
    where: { id: targetId, status: { in: ["SCHEDULED", "FAILED"] } },
    data: { status: "PUBLISHING" },
  });

describe("C3 two deliveries of the SAME job id (the stalled-checker shape)", () => {
  it("the POST-level claim admits BOTH — it is a bail-early check, not the guarantee", async () => {
    const [a, b] = await Promise.all([postClaim(), postClaim()]);
    // NOT a defect being frozen: `PUBLISHING` is in the WHERE on purpose so a
    // stalled re-delivery can re-enter (C5). If this ever drops to 1, that
    // re-entry has been removed and a half-published post can no longer be
    // finished by its redelivery — which is the failure this pins against.
    expect(a.count + b.count).toBe(2);
  });

  it("the PER-TARGET claim admits exactly one — the real guarantee", async () => {
    await prisma.postTarget.update({ where: { id: targetId }, data: { status: "SCHEDULED" } });
    const [a, b] = await Promise.all([targetClaim(), targetClaim()]);
    expect(a.count + b.count).toBe(1);
  });

  it("and a target already PUBLISHED is never re-claimed (C6: retry-target after success)", async () => {
    await prisma.postTarget.update({ where: { id: targetId }, data: { status: "PUBLISHED" } });
    const again = await targetClaim();
    expect(again.count).toBe(0);
  });
});
