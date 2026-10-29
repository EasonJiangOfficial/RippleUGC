/**
 * workers-crons C1 rung 12 (editorHoldReason) — the overdue sweep re-enqueues an
 * editor-held post EVERY 60 s and the worker refuses it every time, writing TWO
 * creator-visible WARN PostLog rows per tick.
 *
 * `lib/posts/recover-scheduled.ts` `publishableWhere` excludes exactly two
 * edit-hold classes: `NOT_EDIT_GATED_WHERE` (which only ever matches
 * `autoEdit: true` rows) and `NO_OPEN_PAID_EDIT_REQUEST_WHERE` (editor-hold
 * REASON 3, the Ripple pool). It does NOT exclude REASON 1 — `creativePhase =
 * EDITING` with no delivered cut, which is the ordinary state of a post handed
 * to the org's own assigned editor (lib/posts/editor-hold.ts `isOutAtEditor`).
 * Both editing rails ship at launch (owner, 2026-09-04), so this is a launch
 * state, not a corner.
 *
 * lib/posts/editor-hold.ts:333-336 already names the loop ("the worker returns
 * without publishing, the row stays SCHEDULED, the overdue-SCHEDULED cron
 * re-enqueues it, and it hits the same hold again") and the pool arm's fix
 * comment in recover-scheduled.ts names the harm ("~2000 identical lines in that
 * post's creator-visible Activity list"). The assigned-editor arm never got it.
 *
 * WHAT THE CREATOR IS TOLD, twice a minute, in the post's Activity list:
 *   WARN "Re-enqueued publish job (overdue recovery sweep). Publishing now."
 *   WARN "Held: this post is with your editor, so Ripple did not publish the
 *         raw clips. It will publish once the edited video is back."
 * The first sentence is also FALSE — nothing publishes.
 *
 * MEASURED on the lane (worker WORKER_ROLES=publish, lane DB
 * ripplev2_qa_workers_crons, post wc-c1-editorhold): 5 PostLog rows in the first
 * ~2 minutes of worker uptime, growing at 2/min = ~2,880 rows/day per held post,
 * for as long as the editor takes, until the row ages past MAX_OVERDUE_MS (7 d,
 * ~20,000 rows) and becomes a STRANDED alert instead.
 *
 * This test drives the sweep directly with an injected clock (no wall-clock
 * wait) and asserts the row is claimed again on every tick. Expected: RED.
 * Run: scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts \
 *        __tests__/qa/workers-crons/c1-editor-hold-reenqueue-log-spam.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { editorHoldReason } from "@/lib/posts/editor-hold";
import { recoverOverdueScheduledPosts } from "@/lib/posts/recover-scheduled";

const RUN = `c1-${Date.now().toString(36)}`;
const userId = `${RUN}-user`;
const videoId = `${RUN}-video`;
const postId = `${RUN}-post`;
const accountId = `${RUN}-account`;
const TICKS = 3;

beforeAll(async () => {
  await prisma.user.create({
    data: { id: userId, email: `${RUN}@qa.ripple.local`, name: "C1 creator", plan: "PRO" },
  });
  await prisma.video.create({
    data: { id: videoId, userId, filename: "c1.mp4", storagePath: `videos/${videoId}.mp4`, sizeBytes: BigInt(1), mimeType: "video/mp4" },
  });
  await prisma.connectedAccount.create({
    data: { id: accountId, userId, platform: "YOUTUBE", username: "c1", accessToken: "x", platformUserId: accountId },
  });
  await prisma.scheduledPost.create({
    data: {
      id: postId,
      userId,
      videoId,
      description: "c1",
      status: "SCHEDULED",
      // The state of a post handed to the org's assigned editor: out at the
      // editor, no cut back yet, and NOT autoEdit (so NOT_EDIT_GATED_WHERE
      // does not match it) and with no open paid EditRequest (so
      // NO_OPEN_PAID_EDIT_REQUEST_WHERE does not match it either).
      creativePhase: "EDITING",
      // The hand-off's claim clock: since 2026-10-13 this, not the column,
      // is what holds the row.
      editClaimDueAt: new Date(Date.now() + 24 * 60 * 60_000),
      editedVideoId: null,
      scheduledAt: new Date(Date.now() - 60 * 60_000), // an hour overdue
      targets: { create: [{ connectedAccountId: accountId, status: "SCHEDULED" }] },
    },
  });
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

describe("C1 rung 12: the overdue sweep re-enqueues a post the worker will always refuse", () => {
  it("the worker's hold predicate is truthy for this row (so every re-enqueue is refused)", async () => {
    const row = await prisma.scheduledPost.findUniqueOrThrow({
      where: { id: postId },
      select: { creativePhase: true, videoId: true, editedVideoId: true, editClaimDueAt: true },
    });
    expect(editorHoldReason(row)).toBe(
      "Held: this post is with your editor, so Ripple did not publish the raw clips. It will publish once the edited video is back.",
    );
  });

  it("three consecutive sweep ticks each re-enqueue it — the sweep never learns", async () => {
    const claimed: boolean[] = [];
    for (let i = 0; i < TICKS; i++) {
      const now = Date.now() + i * 60_000; // one minute per tick, injected
      const r = await recoverOverdueScheduledPosts(now);
      claimed.push(r.recoveredIds?.includes(postId) ?? false);
    }
    // The invariant: a post the worker is guaranteed to refuse must not be
    // re-enqueued once a minute for the length of an editor's turnaround.
    //
    // ⛳ MOVED TO THE RULING, 2026-09-06. This read `[true, false, false]` —
    // "recovered once, then never again" — but the fix is a DB-level exclusion
    // (`NOT_OUT_AT_EDITOR_WHERE` in `publishableWhere`), so the row is not
    // returned by the window read on ANY tick, including the first. That is
    // strictly stronger than the old expectation: the first re-enqueue was
    // itself one of the two WARN Activity rows this finding is about ("Re-
    // enqueued publish job … Publishing now.", which is false), and there is no
    // reason to write it once either. Nothing strands: EDITING is left by the
    // editor's FINISH, and the row re-enters the sweep on the next tick.
    expect(claimed).toEqual([false, false, false]);
  }, 60_000);
});
