import { isLegacyPublishTransport } from "@/lib/swello/publish-transport";
/**
 * Shared scheduling layer — the "THIS POST WILL PUBLISH" chokepoint.
 *
 * Collapses the THREE hand-rolled, byte-identical enqueue sequences that
 * previously lived at:
 *   • `app/api/posts/route.ts`                  (creator create)
 *   • `app/api/videos/from-drive-batch/route.ts` (Drive batch import)
 *   • `worker/index.ts` (`dispatchDriveImportedPost`)  (Drive watch auto-post)
 *
 * Each was:
 *     const jobId = `post-${post.id}-${Date.now()}`;
 *     await prisma.scheduledPost.update({ where: { id }, data: { publishJobId: jobId } });
 *     const delayMs = Math.max(0, scheduledAt.getTime() - Date.now());
 *     await postQueue.add("publish-post", { scheduledPostId: id }, { delay: delayMs, jobId });
 *     await enqueuePostReminder(id, scheduledAt);
 *     await scheduleVaWarmupRemindersForUltraPost(id, scheduledAt, userId);
 *
 * See `./types.ts` for the worker-boundary and no-barrel rules.
 *
 * ── WHAT IS *NOT* MIGRATED ONTO THIS FUNCTION, AND WHY ────────────────────
 * There are eight `publishJobId` mint + `postQueue.add` sites in total. Only
 * the three above share this shape. The other five each differ in a
 * load-bearing way and were deliberately LEFT ALONE — folding them in would
 * be a behaviour change disguised as deduplication:
 *
 *   • `reEnqueueScheduledPublish` (`lib/posts/recover-scheduled.ts`) — uses a
 *     COMPARE-AND-SET `updateMany` (not a blind `update`) as its claim, mints
 *     a differently-shaped `post-<id>-recover-<now>` id, takes `now` as a
 *     parameter instead of calling `Date.now()`, SWALLOWS a reminder failure
 *     (`.catch(() => {})`), and writes a WARN `PostLog`. It is also the one
 *     helper that was already shared (3 callers).
 *   • `app/api/posts/[id]/route.ts` release-from-hold and reschedule — the
 *     mint happens INSIDE a `SELECT … FOR UPDATE` transaction, folded into
 *     the same write as the status flip, with an explicit rollback on enqueue
 *     failure.
 *   • `lib/messaging/index.ts` brand-approve — an atomic
 *     `PENDING_APPROVAL → SCHEDULED` claim that mints the job in the claim
 *     itself, with a rollback `updateMany` if the enqueue throws.
 *   • `lib/ultra/dispatch.ts` — mints inside the transaction, enqueues after
 *     commit, and deliberately does NOT unwind on enqueue failure.
 *
 * ── ORDERING AND FAILURE SEMANTICS ARE PRESERVED EXACTLY ──────────────────
 * `Date.now()` is still called TWICE, in the same order (once for the job id,
 * once for the delay). `enqueuePostReminder` is still awaited WITHOUT a
 * `.catch`, so a Redis blip still throws — at all three call sites that
 * rejection was, and still is, caught by the caller's own surrounding
 * `try`/`catch`, after the publish job has already been enqueued. The VA
 * warmup step still runs last, after the reminder.
 */
import { prisma } from "@/lib/prisma";
import { postQueue, enqueuePostReminder } from "@/lib/queue";
import type { PublishJobData } from "@/lib/queue";
import { writeScheduledPostToHandoffSheet } from "@/lib/sheets/handoff-writer";
import type { HandoffFailureKind } from "@/lib/sheets/handoff-writer";
import {
  resolvePublishDestination,
  SHEET_HANDOFF_CLAIM_DATA,
} from "./destination";
import {
  recordScheduledPostPublishable,
  refundUnplaceableScheduledPost,
} from "./hooks";
import type { ScheduleIntent } from "./types";
import { submitReadySwelloPost, type SwelloReadyPostResult } from "@/lib/swello/ready-post";
import { selectSwelloTransportInTx, SWELLO_PENDING_TRANSPORT } from "@/lib/swello/transport-selection";

/** What was actually enqueued. Returned so callers/tests can assert on it. */
export interface EnqueuedPublishJob {
  postId: string;
  /**
   * The versioned `publishJobId` now persisted on the row.
   *
   * `null` when the post was HANDED OFF to the staff Sheet instead of enqueued
   * (spec Q4, PRO/MAX). Null on purpose rather than a fake id: the worker's
   * publish claim is `job.id === post.publishJobId`, so a handed-off row that
   * never receives a job id can never be claimed by the publish pipeline even
   * if a stale job for it somehow existed.
   */
  jobId: string | null;
  scheduledAt: Date;
  /** BullMQ delay actually used — clamped to 0 for an already-past time. `null` when handed off. */
  delayMs: number | null;
  /** Which rail took the post. `EXTERNAL_SHEET` means no publish job exists. */
  destination: "PUBLISH_QUEUE" | "EXTERNAL_SHEET" | "SWELLO";
  swello?: SwelloReadyPostResult;
}

/**
 * The staff-Sheet handoff failed AFTER the durable marker was persisted.
 *
 * ⚠️ READ THE POST-CONDITION BEFORE "FIXING" A CALLER THAT CATCHES THIS. When
 * this throws, the row is `publishHandoff = SHEET_PENDING`: it is excluded from
 * every recovery sweep and has NO publish job, so it will NOT auto-publish. It
 * is also NOT in the Sheet, so no human knows about it YET.
 *
 * ═══ THAT STATE IS NOW OWNED, WHICH IT WAS NOT WHEN THIS CLASS WAS WRITTEN ══
 * The original docblock here described the marked-but-unwritten row as
 * "deliberate and SAFE" and stopped there. It was safe in the sense that
 * mattered most — nothing double-publishes — but it was not OWNED: no sweep
 * looked for it, nothing alerted, and spec Q10 forbids telling the creator a
 * human is involved, so the post never went out and nobody was told. That was
 * defect D1.
 *
 * `recoverPendingSheetHandoffs` (lib/sheets/handoff-recovery.ts) now owns this
 * set: it retries the append IDEMPOTENTLY (reading the sheet's identity columns
 * first, so a lost response cannot become a duplicate row a human posts twice)
 * and alerts on whatever it cannot place. So the correct caller reaction to
 * this error is to SURFACE IT and leave the row alone.
 *
 * The one thing a caller must NEVER do in response is clear `publishHandoff` or
 * mint a `publishJobId` to "unstick" the post. Beyond contradicting spec Q4, it
 * is unsound: a failed `values:append` is not proof that nothing was appended
 * (a timeout at our 8s ceiling looks identical to a request Google never saw),
 * so clearing the marker can put the post on the publish queue while its row is
 * already sitting in front of staff.
 */
export class ExternalSheetHandoffError extends Error {
  readonly kind: HandoffFailureKind;
  readonly postId: string;
  /** Env var names, for `NOT_CONFIGURED` only. */
  readonly missing: readonly string[];

  constructor(
    postId: string,
    kind: HandoffFailureKind,
    message: string,
    missing: readonly string[] = [],
  ) {
    super(message);
    this.name = "ExternalSheetHandoffError";
    this.kind = kind;
    this.postId = postId;
    this.missing = missing;
  }
}

export interface EnqueueScheduledPublishArgs {
  postId: string;
  /**
   * The time the post should go live. For a VA-grid-managed row this is the
   * SNAPPED slot, not the raw client-requested time — the caller resolves that
   * before calling.
   */
  scheduledAt: Date;
  intent: ScheduleIntent;
  /**
   * Side effects that must run AFTER the publish job is enqueued but which
   * cannot live inside this module.
   *
   * ⚠️ TOMBSTONE (2026-08-08): **NO PRODUCTION CALLER PASSES THIS TODAY.**
   * Every body it ever carried was the in-app VA-warmup tail — VA reminders
   * plus `mintWarmupTasks` — and that product, including
   * `lib/va/warmup-reminder.ts`, was deleted with it. This docblock used to
   * describe those three call sites in the present tense; it was the only
   * live description of a product that no longer exists, which is exactly the
   * comment/code disagreement the no-warmup rule exists to catch. Grep is the
   * proof: `afterEnqueue` appears in this file, in `hooks.ts` comments, in a
   * `worker/index.ts` tombstone and in tests, and nowhere else.
   *
   * ⛳ THE SEAM STAYS, AND ITS REASON IS ARCHITECTURAL, NOT HISTORICAL. This
   * layer must stay worker-safe: `worker/index.ts` depends on it, so anything
   * it imports that reaches `next/server` or `next-auth` drags Next.js into
   * the worker bundle. The original offender was `lib/va/warmup-reminder.ts`,
   * which reached `@/lib/plan` in one hop. The NEXT Next-coupled tail somebody
   * needs after an enqueue must come through this parameter for the same
   * reason; removing it turns that into a production bundle failure instead of
   * a red test. Guarded by `lib/scheduling/__tests__/import-boundary.test.ts`,
   * whose docblock carries the full argument.
   *
   * Injection also preserves per-caller differences instead of normalising
   * them, which is why it is a callback rather than a flag.
   *
   * A rejection propagates, matching the pre-refactor code where these calls
   * were awaited inline.
   */
  afterEnqueue?: (job: EnqueuedPublishJob) => Promise<void>;
}

/**
 * Mint a versioned `publishJobId`, persist it, and enqueue the delayed
 * `publish-post` job — the single switch that makes a post publishable.
 *
 * The `publishJobId` write must land BEFORE the queue add: the worker refuses
 * any job whose `job.id` does not match the row's stored `publishJobId`, so
 * the reverse order would let a zero-delay job lose the race and abort.
 */
export async function enqueueScheduledPublish(
  args: EnqueueScheduledPublishArgs,
): Promise<EnqueuedPublishJob> {
  const { postId, scheduledAt, intent, afterEnqueue } = args;
  const owner = await prisma.scheduledPost.findUnique({ where: { id: postId }, select: { publishTransport: true, premiumRail: true, publishHandoff: true, publishJobId: true, targets: { where: explicitSwelloIntentWhere, select: { swelloUseAccountDefaults: true, igFacebookCrosspost: true }, take: 1 } } });
  const alreadySwello = owner?.publishTransport === "SWELLO" || owner?.publishTransport === SWELLO_PENDING_TRANSPORT;
  const selectedSwello = alreadySwello || (owner && isLegacyPublishTransport(owner) &&
    (owner.premiumRail || process.env.SWELLO_SCHEDULE_DISPATCH_ENABLED === "true" || owner.targets?.some(hasExplicitSwelloIntent)) &&
    await prisma.$transaction(tx => selectSwelloTransportInTx(tx, { scheduledPostId: postId, userId: intent.userId })));
  if (selectedSwello) {
    // Outside all legacy charge/compensation blocks. A disabled, blocked, or
    // uncertain Swello result NEVER falls through to a second publishing rail.
    let swello: SwelloReadyPostResult;
    try {
      swello = await submitReadySwelloPost({ scheduledPostId: postId, userId: intent.userId });
    } catch {
      // The selected marker already excludes legacy recovery. Preserve that
      // ownership and surface uncertainty instead of a generic success body.
      swello = { status: "BLOCKED", reason: "PERSISTENCE_UNCONFIRMED" };
    }
    return { postId, scheduledAt, jobId: null, delayMs: null, destination: "SWELLO", swello };
  }
  if (owner === null) {
    // Creation may already have paid before this post was deleted. Preserve
    // legacy missing-post compensation without creating a new debit.
    const destination = await resolvePublishDestination(intent);
    await refundUnplaceableScheduledPost(intent, postId, destination);
    throw new Error("Post was removed before publishing could be enqueued.");
  }
  if (!owner || !isLegacyPublishTransport(owner)) throw new LegacyTransportRefusal();
  if (owner.targets?.some(hasExplicitSwelloIntent)) throw new LegacyTransportRefusal();
  // Selection can lose a race or refuse an incomplete row. A new Boosted post
  // must still never acquire a Sheet/queue owner; existing handoffs keep theirs.
  if (owner.premiumRail && !owner.publishHandoff && !owner.publishJobId) throw new LegacyTransportRefusal();

  // ⛳ ONE RESOLUTION — IT DECIDES THE RAIL *AND* THE PRICE.
  //
  // Destination seam (see ./destination.ts). This single call is now the ONLY
  // place premium-ness is derived on this path: its verdict is handed to the
  // charge below, to the split further down, and to the compensating refund, so
  // "went to the partner" and "paid for the partner" are literally the same
  // value rather than two derivations that agreed most of the time.
  //
  // Nothing has been minted, queued or appended at this line, so resolving
  // first costs nothing and changes no ordering that matters.
  const destination = await resolvePublishDestination(intent);

  // ⛳ CREDIT SEAM — STILL BEFORE EVERY WRITE AND BOTH RAILS.
  //
  // This is the last point at which a post is still unpublishable, and that is
  // exactly why the charge goes here: `recordScheduledPostPublishable` throws
  // `ScheduleCreditsRefusedError` on an insufficient balance, and at this line
  // nothing has been minted, nothing has been queued and no Sheet row exists —
  // so the refusal leaves the post precisely as it was. Move it below either
  // branch and a refused post is already on a rail.
  //
  // ⚠️ IT NO LONGER NEEDS TO RUN ABOVE THE DESTINATION *RESOLUTION* — it needs
  // to run above the destination's DELIVERY, which it still does. Charging only
  // one rail would make the metered tiers the free ones; passing the resolved
  // destination is what makes the seam charge exactly the rail that is about to
  // be used.
  //
  // For a post already charged at creation this returns having written nothing
  // (see the docblock on extension point 3), so the three call sites that
  // create-and-then-enqueue pay exactly one credit in total.
  await recordScheduledPostPublishable(intent, postId, destination);

  // ⛳ THE CHARGE ABOVE HAS COMMITTED. Everything below can still throw, and the
  // callers treat an enqueue failure as NON-FATAL (they keep the row and return
  // success), so without this guard a creator pays for a post that reached
  // neither rail.
  //
  // ⚠️ "NEITHER RAIL" IS LITERAL, AND IT IS CHECKED AGAINST THE ROW. A failure
  // AFTER `handOffToExternalSheet` persisted `SHEET_PENDING` is not one of these
  // cases: the marker is written first exactly so the handoff stays recoverable,
  // and `recoverPendingSheetHandoffs` then places the post for real. Refunding
  // there paid for a post the partner went on to deliver, and nothing could
  // re-charge it. `refundUnplaceableScheduledPost` reads `publishHandoff` and
  // declines — see its body.
  try {
    if (destination === "EXTERNAL_SHEET") {
      return await handOffToExternalSheet({ postId, scheduledAt, afterEnqueue });
    }

    // Versioned job id. This is what makes a stale delayed job harmless: the
    // worker compares `job.id` against the row's stored `publishJobId` and
    // aborts on a mismatch.
    const jobId = `post-${postId}-${Date.now()}`;
    const claim = await prisma.scheduledPost.updateMany({
      where: { id: postId, publishTransport: null, targets: { none: explicitSwelloIntentWhere } },
      data: { publishJobId: jobId },
    });
    if (claim.count !== 1) await refuseLostLegacyClaim(postId);

    const delayMs = Math.max(0, scheduledAt.getTime() - Date.now());
    await postQueue.add(
      "publish-post",
      { scheduledPostId: postId } satisfies PublishJobData,
      { delay: delayMs, jobId },
    );

    // Warm-up reminder ~5 min before go-live (no-ops if the post is sooner than
    // that). NOT wrapped in `.catch` — see the module docblock.
    await enqueuePostReminder(postId, scheduledAt);

    const job: EnqueuedPublishJob = {
      postId,
      jobId,
      scheduledAt,
      delayMs,
      destination: "PUBLISH_QUEUE",
    };
    if (afterEnqueue) await afterEnqueue(job);
    return job;
  } catch (err) {
    // Compensate, then rethrow UNCHANGED so every existing caller's catch sees
    // exactly the error it saw before. The refund never throws.
    if (!(err instanceof LegacyTransportRefusal)) await refundUnplaceableScheduledPost(intent, postId, destination);
    throw err;
  }
}

/**
 * SPEC Q4 DELIVERY PATH — hand a PRO/MAX post to the staff Sheet.
 *
 * ═══ THE ORDERING IS THE SAFETY ARGUMENT. DO NOT REORDER IT. ═══════════════
 * 1. PERSIST `publishHandoff = SHEET_PENDING` FIRST, before anything that can
 *    fail. From this instant the row is excluded from `recoverOverdueScheduledPosts`,
 *    `recoverDriveTargetlessShells` and the worker's publish claim (all of which
 *    filter on `NOT_HANDED_OFF_WHERE`). Until this write lands, the row is an
 *    ordinary overdue SCHEDULED post with a video and targets, and the recovery
 *    sweep will re-enqueue it within ~2 minutes and publish it.
 * 2. THEN write the Sheet. A failure here leaves a marked-but-unwritten row:
 *    invisible to staff, but also unpublishable. That is the recoverable
 *    direction. The reverse order (write, then mark) risks a row that is in the
 *    Sheet AND on the publish queue — a human posts it, and so does the worker.
 *    "Recoverable" is now literal rather than aspirational:
 *    `recoverPendingSheetHandoffs` (lib/sheets/handoff-recovery.ts) sweeps this
 *    exact state, re-appends idempotently, and alerts on what it cannot place.
 * 3. NO `publishJobId` IS EVER MINTED. Both halves of the double-post guard
 *    therefore hold: the sweeps skip the row, and even a hand-crafted stale job
 *    fails the worker's `job.id === post.publishJobId` claim against NULL.
 *
 * `afterEnqueue` still runs on success — the seam behaves the same on this rail
 * as on the queue rail, so a tail injected here is not silently skipped when a
 * human presses publish instead of the worker. It carries no production body
 * today; see its docblock on {@link EnqueueScheduledPublishArgs}.
 *
 * `enqueuePostReminder` is deliberately NOT called here. That reminder exists
 * to fire ~5 minutes before a QUEUED publish job; with no job there is nothing
 * for it to precede, and enqueueing it would put a Redis job on a post the
 * publish pipeline must never touch.
 */
async function handOffToExternalSheet(args: {
  postId: string;
  scheduledAt: Date;
  afterEnqueue?: (job: EnqueuedPublishJob) => Promise<void>;
}): Promise<EnqueuedPublishJob> {
  const { postId, scheduledAt, afterEnqueue } = args;

  // (1) The durable, sweep-excluding marker. Must be the first write.
  // `SHEET_HANDOFF_CLAIM_DATA` (./destination.ts) is the ONE place the three
  // columns of that marker are written down — shared with the four job-minting
  // paths that also have to be able to say "a human owns this post".
  const claim = await prisma.scheduledPost.updateMany({
    where: { id: postId, publishTransport: null, targets: { none: explicitSwelloIntentWhere } },
    data: { ...SHEET_HANDOFF_CLAIM_DATA },
  });
  if (claim.count !== 1) await refuseLostLegacyClaim(postId);

  // (2) The Sheet row. Structured result, never a throw, so the failure kind
  // survives to the error below instead of being flattened to a message.
  const written = await writeScheduledPostToHandoffSheet(postId);
  if (!written.ok) {
    throw new ExternalSheetHandoffError(
      postId,
      written.kind,
      written.error,
      written.missing ?? [],
    );
  }

  const job: EnqueuedPublishJob = {
    postId,
    jobId: null,
    scheduledAt,
    delayMs: null,
    destination: "EXTERNAL_SHEET",
  };
  if (afterEnqueue) await afterEnqueue(job);
  return job;
}

class LegacyTransportRefusal extends Error {
  constructor() { super("Post no longer belongs to legacy publishing."); this.name = "LegacyTransportRefusal"; }
}

/** A missing legacy post is refundable; a new/unknown owner is not. */
async function refuseLostLegacyClaim(postId: string): Promise<never> {
  let owner;
  try {
    owner = await prisma.scheduledPost.findUnique({
      where: { id: postId }, select: { publishTransport: true },
    });
  } catch {
    // An unreadable row is never proof that its funds are free to refund.
    throw new LegacyTransportRefusal();
  }
  if (owner === null) throw new Error("Post was removed before publishing could be enqueued.");
  throw new LegacyTransportRefusal();
}
import { explicitSwelloIntentWhere, hasExplicitSwelloIntent } from "@/lib/swello/instagram-settings";
