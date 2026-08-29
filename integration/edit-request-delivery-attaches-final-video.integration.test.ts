import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestPrisma, resolveTestDatabaseUrl } from "./db";

/**
 * REAL-POSTGRES PROOF that a POOL delivery attaches its cut to the creator's
 * planner row.
 *
 * ═══ THE BUG THIS PINS ═════════════════════════════════════════════════════
 * Owner, 2026-08-28: *"This post on the creator's side was the one that the
 * editor delivered already. Why is it not attached to this row on the creator's
 * side once it was delivered? … It should be attached as the final video"*.
 *
 * `deliverEditRequest` stamped `EditRequest.deliveredAssetPath` and stopped.
 * NOTHING in the repo wrote `ScheduledPost.editedVideoId` from a pool delivery,
 * so a finished cut sat in storage while the creator's row read `NOT_STARTED`
 * and the post's "Final video" section rendered an empty uploader.
 *
 * ═══ WHY THIS CANNOT BE A UNIT TEST ════════════════════════════════════════
 * Every test in `lib/editor/__tests__` mocks `@/lib/prisma`. A mock has no
 * transaction, no `@unique` on `Video.storagePath`, and no 25P02 abort
 * semantics — so it can neither prove the attachment COMMITS with the status
 * flip nor prove the `createMany({ skipDuplicates })` mint is genuinely
 * conflict-safe. That gap is exactly how this defect survived ~38,000 passing
 * tests, and how the 2026-08-27 silent-rollback did before it.
 *
 * ⚠️ DOES NOT TRUNCATE. Uniquely-named rows, deleted by name in `afterAll` —
 * the test database can sit beside a running dev server's data.
 */

// `deliverEditRequest` uses the `@/lib/prisma` SINGLETON, which reads
// DATABASE_URL at import time. Pin it to the (guarded) test database BEFORE
// that module is loaded — hence the dynamic import below rather than a static
// one, which would hoist above this assignment.
process.env.DATABASE_URL = resolveTestDatabaseUrl();
const { deliverEditRequest, requestEditRevision, editDeliveryPrefix } =
  await import("@/lib/editor/requests");

const prisma = makeTestPrisma();

const SUFFIX = "attach-final-video";
const EDITOR_ID = `usr_editor_${SUFFIX}`;
const CREATOR_ID = `usr_creator_${SUFFIX}`;
const REQUEST_ID = `er_${SUFFIX}`;
const POST_ID = `sp_${SUFFIX}`;
const ROUND_1_PATH = `${editDeliveryPrefix(REQUEST_ID)}round1/Lost.mp4`;
const ROUND_2_PATH = `${editDeliveryPrefix(REQUEST_ID)}round2/Lost.mp4`;

async function cleanup(): Promise<void> {
  await prisma.editRequestRevision.deleteMany({
    where: { editRequestId: REQUEST_ID },
  });
  await prisma.editorEarning.deleteMany({ where: { editRequestId: REQUEST_ID } });
  await prisma.editRequest.deleteMany({ where: { id: REQUEST_ID } });
  await prisma.scheduledPost.deleteMany({ where: { id: POST_ID } });
  await prisma.video.deleteMany({
    where: { storagePath: { in: [ROUND_1_PATH, ROUND_2_PATH] } },
  });
  await prisma.editorProfile.deleteMany({ where: { userId: EDITOR_ID } });
  await prisma.user.deleteMany({
    where: { id: { in: [EDITOR_ID, CREATOR_ID] } },
  });
}

/** Put the job back on CLAIMED so the next delivery's compare-and-set lands. */
async function reclaim(): Promise<void> {
  await prisma.editRequest.update({
    where: { id: REQUEST_ID },
    data: {
      status: "CLAIMED",
      editorUserId: EDITOR_ID,
      claimedAt: new Date(),
      deliveryDeadlineAt: new Date(Date.now() + 86_400_000),
    },
  });
}

beforeAll(async () => {
  await cleanup();
  await prisma.user.createMany({
    data: [
      {
        id: EDITOR_ID,
        email: `editor+${SUFFIX}@example.test`,
        name: "Attach Editor",
      },
      {
        id: CREATOR_ID,
        email: `creator+${SUFFIX}@example.test`,
        name: "Attach Creator",
      },
    ],
  });
  // An ACTIVE, APPROVED, globally-scoped marketplace editor — `resolveEditorScope`
  // refuses to deliver for anything less.
  await prisma.editorProfile.create({
    data: {
      userId: EDITOR_ID,
      globalScope: true,
      active: true,
      approvedAt: new Date(),
    },
  });
  // The planner row the creator is looking at, in exactly the state the owner
  // reported: no video, phase NOT_STARTED.
  await prisma.scheduledPost.create({
    data: {
      id: POST_ID,
      userId: CREATOR_ID,
      description: "Lost — GRWM cut",
      scheduledAt: new Date(Date.now() + 86_400_000),
      creativePhase: "NOT_STARTED",
    },
  });
  await prisma.editRequest.create({
    data: {
      id: REQUEST_ID,
      creatorUserId: CREATOR_ID,
      editorUserId: EDITOR_ID,
      referenceVideoId: `ref_${SUFFIX}`,
      claimDeadlineAt: new Date(Date.now() + 86_400_000),
      deliveryDeadlineAt: new Date(Date.now() + 86_400_000),
      status: "CLAIMED",
      claimedAt: new Date(),
      // THE LINK. Non-null = the composer's Plan path raised this request, so
      // the planner row already exists and is what must receive the cut.
      scheduledPostId: POST_ID,
    },
  });
});

afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

describe("pool delivery attaches the cut to the creator's post", () => {
  it("sets editedVideoId and leaves NOT_STARTED behind", async () => {
    const res = await deliverEditRequest(REQUEST_ID, EDITOR_ID, null, {
      assetPath: ROUND_1_PATH,
    });
    expect(res.ok).toBe(true);

    // The flip actually COMMITTED (the 2026-08-27 class would roll it back).
    const request = await prisma.editRequest.findUniqueOrThrow({
      where: { id: REQUEST_ID },
    });
    expect(request.status).toBe("DELIVERED");
    expect(request.deliveredAssetPath).toBe(ROUND_1_PATH);

    const video = await prisma.video.findUnique({
      where: { storagePath: ROUND_1_PATH },
    });
    expect(video).not.toBeNull();
    expect(video!.userId).toBe(CREATOR_ID);

    const post = await prisma.scheduledPost.findUniqueOrThrow({
      where: { id: POST_ID },
    });
    // THE OWNER'S COMPLAINT, ASSERTED.
    expect(post.editedVideoId).toBe(video!.id);
    expect(post.creativePhase).not.toBe("NOT_STARTED");
    expect(post.creativePhase).toBe("FEEDBACK");
    expect(post.editorState).toBe("DONE");
    expect(post.editorDeliveredAt).not.toBeNull();
    // WHO CUT IT. The only record on the post, and three surfaces read it:
    // the editor's own "videos edited" count (lib/editor/analytics.ts), the
    // admin board (leader-overview.ts) and the roster (creator-roster.ts).
    // Left null, the pool rail showed "Videos edited 0" beside a correct
    // "$35 earned" — or worse, left the NAMED rail's editor in place and
    // credited a pool cut to the creator's assigned editor.
    expect(post.editedByUserId).toBe(EDITOR_ID);
    // NOT auto-accepted: `videoId` is the creator's "Use this video".
    expect(post.videoId).toBeNull();
  });

  it("is idempotent — a redelivery mints no second Video and no second attach", async () => {
    const before = await prisma.scheduledPost.findUniqueOrThrow({
      where: { id: POST_ID },
    });
    const res = await deliverEditRequest(REQUEST_ID, EDITOR_ID, null, {
      assetPath: ROUND_1_PATH,
    });
    // The status CAS refuses a second delivery outright.
    expect(res.ok).toBe(false);
    expect(await prisma.video.count({ where: { storagePath: ROUND_1_PATH } })).toBe(1);
    const after = await prisma.scheduledPost.findUniqueOrThrow({
      where: { id: POST_ID },
    });
    expect(after.editedVideoId).toBe(before.editedVideoId);
  });

  it("a revision unhooks the rejected cut without orphaning it, and round 2 replaces it", async () => {
    const round1 = await prisma.video.findUniqueOrThrow({
      where: { storagePath: ROUND_1_PATH },
    });

    const rev = await requestEditRevision(
      REQUEST_ID,
      CREATOR_ID,
      "Tighten the intro.",
    );
    expect(rev.ok).toBe(true);

    const sentBack = await prisma.scheduledPost.findUniqueOrThrow({
      where: { id: POST_ID },
    });
    expect(sentBack.editedVideoId).toBeNull();
    expect(sentBack.creativePhase).toBe("EDITING");
    expect(sentBack.editorState).toBe("NOT_STARTED");

    // NOT ORPHANED: round 1's Video row survives and the revision row names its
    // storage path, so the rejected cut stays addressable.
    expect(
      await prisma.video.findUnique({ where: { id: round1.id } }),
    ).not.toBeNull();
    const revisionRow = await prisma.editRequestRevision.findFirstOrThrow({
      where: { editRequestId: REQUEST_ID, revisionNumber: 1 },
    });
    expect(revisionRow.supersededAssetPath).toBe(ROUND_1_PATH);

    // Round 2 comes back and takes the slot.
    await reclaim();
    const res2 = await deliverEditRequest(REQUEST_ID, EDITOR_ID, null, {
      assetPath: ROUND_2_PATH,
    });
    expect(res2.ok).toBe(true);

    const round2 = await prisma.video.findUniqueOrThrow({
      where: { storagePath: ROUND_2_PATH },
    });
    const final = await prisma.scheduledPost.findUniqueOrThrow({
      where: { id: POST_ID },
    });
    expect(final.editedVideoId).toBe(round2.id);
    expect(final.editedVideoId).not.toBe(round1.id);
    expect(final.creativePhase).toBe("FEEDBACK");
  });
});
