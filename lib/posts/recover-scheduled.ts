/**
 * Recovery for SCHEDULED posts whose BullMQ publish job is missing, mistimed,
 * or stale — the safety net the publish pipeline previously lacked.
 *
 * WHY THIS EXISTS
 * ───────────────
 * Publication is driven ENTIRELY by a per-post BullMQ delayed job: scheduling
 * a post calls `postQueue.add("publish-post", …, { delay, jobId })` and stores
 * that `jobId` on `ScheduledPost.publishJobId`. The worker never scans for due
 * posts on its own — it only runs when BullMQ delivers a job. That makes the
 * DB row and the queued job two separate facts that can drift apart:
 *
 *   - A DB-only re-slot (`updateMany` on `scheduledAt`, e.g. the post-#338
 *     repair of Jordan's Drive rows) changes the row's time but leaves the old
 *     delayed job pointing at the OLD time — or no job at all. The row sits
 *     SCHEDULED forever (or fires at the wrong time). This is exactly the
 *     "scheduled but won't post" report.
 *   - A Redis hiccup during the original enqueue can leave a `publishJobId`
 *     that references a job that was never actually created.
 *   - Redis eviction / a lost delayed set / a worker that was down across the
 *     fire time can drop the job.
 *
 * In every case the row stays SCHEDULED with no live job and never publishes.
 *
 * THE FIX
 * ───────
 * `recoverOverdueScheduledPosts` periodically finds SCHEDULED posts whose
 * `scheduledAt` is already past (beyond a short grace window) and re-enqueues a
 * fresh publish job via {@link reEnqueueScheduledPublish}. The same helper
 * backs the worker's "fired too early" guard, so the worker becomes the single
 * authority on WHEN a post publishes regardless of queue/DB time drift.
 *
 * DOUBLE-POST SAFETY (critical)
 * ─────────────────────────────
 * Re-enqueue is a compare-and-swap on `publishJobId`: we only claim a row whose
 * `publishJobId` STILL equals the value we observed, swapping it to a fresh id.
 * The worker's publish claim is itself gated on `publishJobId` (worker/index.ts
 * `updateMany … where: { publishJobId: post.publishJobId, status: … }`), so the
 * moment we swap the id, ANY older/in-flight job's claim returns `count === 0`
 * and aborts. Only the job whose id matches the current `publishJobId` can ever
 * publish — re-enqueuing can therefore never cause a duplicate post.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  postQueue,
  enqueuePostReminder,
  type PublishJobData,
} from "@/lib/queue";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { shouldSuppressUnchangedSetAlert } from "@/lib/alerts/unchanged-set-suppression";
import { hasActiveProductionMarker } from "@/lib/posts/active-production-marker";
// ⛔ Ripple V2 (spec Q4). PRO/MAX posts are handed to a staff-operated Google
// Sheet and a HUMAN publishes them; Ripple's own pipeline must never pick them
// up. This sweep is the single most dangerous place for that to go wrong: it
// finds any SCHEDULED row with a video and targets and re-enqueues a publish
// job WITHOUT consulting `resolvePublishDestination`, so without this filter a
// handed-off post is dragged back onto the publish queue within ~2 minutes and
// auto-publishes to the platforms. `NOT_HANDED_OFF_WHERE` is `publishHandoff:
// null` — the state of every row that exists today and of every LITE/FREE/ADMIN
// row forever — so adding it changes nothing for anyone but PRO/MAX.
import {
  NOT_HANDED_OFF_WHERE,
  resolvePublishDestination,
} from "@/lib/scheduling/destination";
// ⛔ Ripple V2 (owner 2026-08-04). A post whose creator asked for AUTO EDITING
// must not publish until the edit is delivered, attached, and approved — and,
// once those clear, must not publish at a time that has already gone by. This
// sweep is the single most dangerous place for that to go wrong, and unlike the
// handoff case it is not a theoretical risk: the composer's Plan path commits a
// videoless row that NEVER gets a publish job (`canEnqueue` requires a video),
// and `addDeliveredEditToPlanner` attaches the delivered cut without enqueuing
// anything. So THIS SWEEP IS THE ONLY THING THAT EVER PUSHES SUCH A ROW TOWARD
// PUBLISHING — it sees (SCHEDULED, past due, has video, has targets) and
// re-enqueues within ~2 minutes, which is exactly how an unapproved machine cut
// would reach the platforms. `NOT_EDIT_GATED_WHERE` is a `NOT EXISTS` over
// EditRequest.scheduledPostId (already indexed), and it is a no-op for every row
// with no auto-edit request — which is every row in production today.
import { NOT_EDIT_GATED_WHERE } from "@/lib/posts/edit-gates";

// Re-exported for existing importers (lib/drive/recover-targetless-shells.ts,
// scripts/cleanup-abandoned-shells.ts) — the implementation itself now lives
// in lib/posts/active-production-marker.ts (zero server imports) so task
// #129's client-safe planner display logic can reuse the SAME predicate
// without pulling this file's Prisma/BullMQ dependencies into a browser
// bundle. See that file for the function's docblock.
export { hasActiveProductionMarker };

/**
 * How far past `scheduledAt` a post must be before the sweep treats it as
 * overdue. Keeps the sweep from racing a normal delayed job that is about to
 * fire on its own (BullMQ fires at-or-after the delay, never early).
 */
export const OVERDUE_GRACE_MS = 2 * 60 * 1000;

/**
 * A publish job that fires more than this far BEFORE `scheduledAt` is treated
 * as mistimed (a stale job from a re-slot, or clock skew) and re-enqueued for
 * the correct time instead of publishing early. Generous enough that normal
 * BullMQ jitter never trips it.
 */
export const EARLY_REENQUEUE_BUFFER_MS = 60 * 1000;

/**
 * Don't auto-resurrect posts that are overdue by more than this — content that
 * stale is better surfaced for a human decision than silently published days
 * or weeks late. Overridable via SCHEDULED_RECOVERY_MAX_OVERDUE_DAYS.
 */
export const MAX_OVERDUE_MS = ((): number => {
  const days = Number(process.env.SCHEDULED_RECOVERY_MAX_OVERDUE_DAYS);
  return Number.isFinite(days) && days > 0
    ? days * 24 * 60 * 60 * 1000
    : 7 * 24 * 60 * 60 * 1000;
})();

/** Max rows one sweep tick processes (keeps a backlog from monopolizing a tick). */
const SWEEP_BATCH = 100;

/**
 * Bounded id sample folded into a stranded/abandoned alert's context. The
 * separate `count()` carries the TRUE total, so this cap never under-reports —
 * it only limits how many ids ride along for triage. Both alerts draw this sample
 * via {@link sampleBothEnds}, which splits the budget across BOTH ends of the age
 * range — the oldest half and the newest half — so a freshly stranded/abandoned
 * row (always the NEWEST member of an age-skewed, growing set) is never hidden
 * behind a wall of the twenty earliest-scheduled rows.
 */
const ALERT_SAMPLE_IDS = 20;

/**
 * The signals that mean a videoless/targetless SCHEDULED shell is MID-PIPELINE
 * rather than abandoned. Declared once because four predicates consume it (the
 * two awaiting-production buckets here, the abandoned bucket's negation, and
 * `buildAbandonedShellWhere` in scripts/cleanup-abandoned-shells.ts, which
 * CANCELS rows) and a marker present in three of them is a false positive that
 * cancels live work.
 *
 * ── WHY `creativePhase` IS IN THIS LIST (added 2026-07-26) ────────────────
 * The `SCHEDULED_SHELLS_ABANDONED` alert says the rows have "no sign of active
 * production". Measured against production on 2026-07-26, 5 of the 7 rows it
 * was firing on sat in `creativePhase` FILMING (3) or FEEDBACK (2) — a column
 * ONLY a human writes (the planner's phase dropdown / drag, or an explicit
 * `creativePhase` on POST /api/posts/draft; the worker writes only POSTED on
 * full publish and ERROR on partial). A creator who has dragged a row into
 * "Filming" has given the clearest possible sign of active production, and the
 * detector was not looking at it. Those rows are planner work in flight, not
 * partial-create junk.
 *
 * `NOT_STARTED` is the DEFAULT, so it is deliberately NOT a marker: it means
 * "nobody has touched this", which is exactly the abandoned case. The two
 * remaining production rows (both `NOT_STARTED`, both empty) stay alerted,
 * which is the correct, much quieter signal.
 */
const ACTIVE_PRODUCTION_MARKERS: Prisma.ScheduledPostWhereInput[] = [
  { campaignId: { not: null } },
  { ultraScriptDroppedAt: { not: null } },
  { script: { not: null } },
  { referenceVideoId: { not: null } },
  { creativePhase: { not: "NOT_STARTED" } },
];

// `hasActiveProductionMarker` — the in-memory twin of
// {@link ACTIVE_PRODUCTION_MARKERS} for callers that already have the row in
// hand (rather than building a Prisma `where`) — now lives in
// lib/posts/active-production-marker.ts (imported + re-exported above). It
// is exported so lib/drive/recover-targetless-shells.ts's target-less-shell
// sweep, scripts/cleanup-abandoned-shells.ts, and (task #129) the client-safe
// planner display logic all apply the SAME "is this row protected from
// destructive cleanup / legitimately mid-pipeline?" rule instead of each
// re-deriving its own copy that can silently drift from this one. Every
// Drive import carries a campaignId, so in practice this returns true for
// nearly every Drive-imported row — which is the point: a sweeper that
// deletes user content must not treat "campaign since deleted" as the ONLY
// signal and ignore script/referenceVideoId/creativePhase.

export interface RecoverResult {
  /** Overdue rows examined this tick (after the grace cutoff, before the cap). */
  scanned: number;
  /** Rows this tick claimed + re-enqueued. */
  reEnqueued: number;
  /**
   * ANCIENT + PUBLISHABLE: SCHEDULED rows overdue beyond MAX_OVERDUE_MS that the
   * worker COULD publish (non-null video AND >=1 target) but never will — a
   * finished, ready video the creator scheduled that is now stranded (a genuine,
   * private content loss). This is the TRUE total (a `count()`), NOT a capped
   * sample size. THIS is the count the SCHEDULED_POSTS_STRANDED alert fires on:
   * each needs a human decision (publish late or cancel).
   */
  skippedAncientPublishable: number;
  /**
   * ANCIENT + NOT PUBLISHABLE + STILL MID-PIPELINE: SCHEDULED rows overdue beyond
   * MAX_OVERDUE_MS with no video and/or no targets that ALSO carry an
   * active-production marker (see {@link ACTIVE_PRODUCTION_MARKERS}: campaignId /
   * ultraScriptDroppedAt / script / referenceVideoId / a creativePhase the
   * creator moved off NOT_STARTED) — Ultra script shells / planner grid slots
   * and in-flight planner rows that were never
   * finished but are legitimately mid-pipeline, NOT stranded content and NOT
   * abandoned. TRUE total (a `count()`). INFO-logged only, NEVER alerted — paging an
   * operator about unstarted script slots is the noise this split removes.
   * MARKERLESS ancient shells are excluded here: they are genuine abandoned rows and
   * fold into `skippedAbandoned` (whose window has no floor bound).
   */
  skippedAncientAwaitingProduction: number;
  /**
   * In-window overdue SCHEDULED rows with no video/targets that ARE awaiting
   * footage: Ultra script-drop slots (ultraScriptDroppedAt / script / reference
   * set — lib/ultra/script-drop.ts) and planner grid slots (campaignId set —
   * lib/posts/ensure-daily-rows.ts) are created videoless + targetless ON
   * PURPOSE. The worker can't publish them YET — not junk. INFO-surfaced,
   * never re-enqueued, never alerted.
   */
  skippedAwaitingProduction: number;
  /**
   * Overdue SCHEDULED shells the worker can never publish (videoless/targetless)
   * AND that carry NO sign of active production — the exact negation of
   * {@link ACTIVE_PRODUCTION_MARKERS}: no campaign, script, reference video, or
   * Ultra provenance, AND still sitting at the default `creativePhase`
   * NOT_STARTED. Genuine abandoned/partial-create rows. Spans
   * in-window AND ancient (`scheduledAt <= cutoff`, with NO lower floor bound) so
   * the WARN alert persists as long as the broken row does, instead of flipping to
   * RESOLVED the moment the row merely ages past the MAX_OVERDUE_MS floor. Surfaced
   * + alerted, never re-enqueued.
   */
  skippedAbandoned: number;
  /**
   * A FINISHED video attached but ZERO `PostTarget` rows — no destination
   * account, so the worker can never publish it and this sweep must never
   * re-enqueue it (the worker's `targets.length > 0` precondition would throw on
   * every retry). Distinct from BOTH neighbours: not "awaiting footage" (the
   * footage landed) and not an abandoned empty shell (there is real content).
   * TRUE total (a `count()`), age-unbounded (`lte: cutoff`, no floor) so the
   * alert persists as the row ages. WARN-alerted under
   * SCHEDULED_POSTS_TARGETLESS; ALERT-ONLY — we never invent a destination
   * account. Production 2026-07-30: 4 rows, all direct uploads, therefore also
   * invisible to the Drive-gated `recoverDriveTargetlessShells`.
   */
  skippedTargetlessWithVideo: number;
  /** Ids re-enqueued (for logging / alerting). */
  recoveredIds: string[];
}

/**
 * Compare-and-swap re-enqueue of a SCHEDULED post's publish job.
 *
 * Claims the row only if it is STILL `SCHEDULED` with the exact `publishJobId`
 * we observed, swapping in a fresh job id, then enqueues a `publish-post` job
 * to fire at `scheduledAt` (delay clamps to 0 when already past). Returns true
 * iff THIS call won the claim — a lost CAS (another tick/worker already moved
 * the row) returns false and enqueues nothing.
 *
 * `newJobId` is keyed on the post id + `now`, so a given post is re-enqueued at
 * most once per tick; a later tick (the worker still hasn't drained it) mints a
 * newer id, and the previous recovery job becomes a stale no-op via the
 * worker's publishJobId guard.
 */
export async function reEnqueueScheduledPublish(opts: {
  postId: string;
  expectedPublishJobId: string | null;
  scheduledAt: Date;
  now: number;
  reason: string;
}): Promise<boolean> {
  const { postId, expectedPublishJobId, scheduledAt, now, reason } = opts;
  const newJobId = `post-${postId}-recover-${now}`;

  // CAS: only claim a row still SCHEDULED with the publishJobId we saw. This is
  // what makes a duplicate post impossible — see the module docblock.
  const claim = await prisma.scheduledPost.updateMany({
    where: {
      id: postId,
      status: "SCHEDULED",
      publishJobId: expectedPublishJobId,
    },
    data: { publishJobId: newJobId },
  });
  if (claim.count === 0) return false;

  const delayMs = Math.max(0, scheduledAt.getTime() - now);
  await postQueue.add(
    "publish-post",
    { scheduledPostId: postId } satisfies PublishJobData,
    { delay: delayMs, jobId: newJobId },
  );
  // Re-arm the warm-up reminder (no-op when already inside the lead window,
  // i.e. for an overdue post firing now).
  await enqueuePostReminder(postId, scheduledAt, now).catch(() => {});

  await prisma.postLog
    .create({
      data: {
        scheduledPostId: postId,
        level: "WARN",
        message:
          `Re-enqueued publish job (${reason}). ` +
          (delayMs === 0
            ? "Publishing now."
            : `Will publish in ${Math.round(delayMs / 1000)}s.`),
      },
    })
    .catch(() => {});

  return true;
}

export interface BothEndsSample {
  /** Deduped ids, oldest-first, never more than `limit`. */
  sampleIds: string[];
  /** ISO timestamp of the OLDEST sampled row (null when the set is empty). */
  oldestScheduledAt: string | null;
  /** ISO timestamp of the NEWEST sampled row (null when the set is empty). */
  newestScheduledAt: string | null;
}

/**
 * Draw a bounded, age-representative id sample for an alert whose underlying set
 * is age-skewed and monotonically growing — the ancient-only STRANDED set (rows
 * enter as they cross the 7-day floor and never leave on their own) and the
 * age-unbounded ABANDONED set. Reading the oldest `limit` rows ALONE pins the
 * sample to the earliest-scheduled rows forever, so a row that becomes
 * stranded/abandoned TODAY — by definition the NEWEST member of the set — can
 * never appear while the `count()` silently climbs. Instead read BOTH ends: the
 * oldest half and the newest half, then dedupe by id (the two halves overlap and
 * collapse when fewer than `limit` rows exist).
 *
 * The caller's own `count()` carries the TRUE total, so a capped sample never
 * under-reports — `(+N more)` stays honest as `count - sampleIds.length`.
 * Returns the deduped ids plus the age spread of the SAMPLED rows, so triage sees
 * how old the oldest and newest surfaced rows are without a second DB round-trip.
 *
 * NOTE: the oldest + newest reads are two independent queries (not one
 * transaction), so under concurrent inserts/resolves the halves can reflect a row
 * that changed between them — acceptable for an informational sample (the count
 * is the authority). Odd `limit` gives the extra slot to the NEWEST end.
 */
export async function sampleBothEnds(
  where: Prisma.ScheduledPostWhereInput,
  limit: number,
): Promise<BothEndsSample> {
  const oldestTake = Math.floor(limit / 2);
  const newestTake = limit - oldestTake;
  const [oldestRows, newestRows] = await Promise.all([
    prisma.scheduledPost.findMany({
      where,
      // `id` is a secondary sort key: with >20 rows and tied `scheduledAt`
      // values (plausible for bulk partial-creates), Postgres would otherwise
      // return tied rows in unstable order tick-to-tick, churning the sampled
      // id set and defeating the unchanged-set suppression fingerprint (see
      // lib/alerts/unchanged-set-suppression.ts).
      orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
      take: oldestTake,
      select: { id: true, scheduledAt: true },
    }),
    prisma.scheduledPost.findMany({
      where,
      orderBy: [{ scheduledAt: "desc" }, { id: "desc" }],
      take: newestTake,
      select: { id: true, scheduledAt: true },
    }),
  ]);
  // Dedupe by id, preserving age order (oldest-first). A Map keeps the first
  // scheduledAt seen per id; the result can never exceed `limit`.
  const sampledById = new Map<string, Date>();
  for (const row of [...oldestRows, ...newestRows]) {
    if (!sampledById.has(row.id)) sampledById.set(row.id, row.scheduledAt);
  }
  const sampleIds = [...sampledById.keys()];
  const sampledTimes = [...sampledById.values()].map((d) => d.getTime());
  const oldestScheduledAt =
    sampledTimes.length > 0
      ? new Date(Math.min(...sampledTimes)).toISOString()
      : null;
  const newestScheduledAt =
    sampledTimes.length > 0
      ? new Date(Math.max(...sampledTimes)).toISOString()
      : null;
  return { sampleIds, oldestScheduledAt, newestScheduledAt };
}

/**
 * Find SCHEDULED posts whose time has passed (beyond the grace window) and
 * re-enqueue a publish job for each. Idempotent and safe to run on every
 * worker tick + at boot. Held posts are PENDING_APPROVAL (a different status)
 * and are never touched.
 */
export async function recoverOverdueScheduledPosts(
  now: number = Date.now(),
): Promise<RecoverResult> {
  const cutoff = new Date(now - OVERDUE_GRACE_MS);
  const floor = new Date(now - MAX_OVERDUE_MS);

  // Window the query to [floor, cutoff]: overdue but not ancient. The floor is
  // in the WHERE (not an in-loop filter) so a backlog of ancient rows can NEVER
  // occupy the SWEEP_BATCH cap and starve newer recoverable posts — every tick
  // sees the freshest 100 recoverable rows, oldest-first.
  //
  // PUBLISHABILITY: only re-enqueue posts the worker can actually publish — a
  // non-null video AND at least one target. Re-enqueuing a videoless/targetless
  // SCHEDULED shell (an abandoned/partial-create row) is pointless: the worker
  // throws its `videoId` / `targets.length > 0` preconditions, the job fails,
  // the row stays SCHEDULED, and the next tick re-enqueues it forever — a tight
  // loop that also spams publish-failure alerts. These shells were silently
  // stuck before this sweep existed; we leave them as-is (split + surfaced via
  // the awaiting-production vs abandoned counts below), not in an endless retry.
  //
  // NOT "always junk" (this used to claim a real post always has a video +
  // targets, so a skip never hit a genuine row — that was FALSE): Ultra
  // script-drop rows (lib/ultra/script-drop.ts) and planner grid slots
  // (lib/posts/ensure-daily-rows.ts) are created videoless AND targetless ON
  // PURPOSE — footage doesn't exist yet. They are skipped because the worker
  // cannot publish them YET, not because they are abandoned. The counts below
  // separate those "awaiting footage" rows (INFO) from genuine abandoned shells
  // (WARN + alert) so an operator draws the right conclusion.
  const publishableWhere = {
    status: "SCHEDULED" as const,
    scheduledAt: { lte: cutoff, gte: floor },
    videoId: { not: null },
    targets: { some: {} },
    // ⛔ THE LOAD-BEARING EXCLUSIONS. Without the first this query re-publishes
    // posts that were handed to staff; without the second it re-publishes an
    // auto-edited cut that no editor delivered and no human approved. See both
    // imports' comments.
    ...NOT_HANDED_OFF_WHERE,
    ...NOT_EDIT_GATED_WHERE,
  };
  const overdue = await prisma.scheduledPost.findMany({
    where: publishableWhere,
    orderBy: { scheduledAt: "asc" },
    take: SWEEP_BATCH,
    // ⛳ FOUR COLUMNS ADDED FOR THE RAIL RE-RESOLUTION BELOW. All scalars on a
    // row this query already reads — no extra query, no join.
    select: {
      id: true,
      publishJobId: true,
      scheduledAt: true,
      premiumRail: true,
      userId: true,
      videoId: true,
      campaignId: true,
    },
  });

  let reEnqueued = 0;
  const recoveredIds: string[] = [];
  const leftToThePartner: string[] = [];

  for (const post of overdue) {
    // ⛔ WHICH RAIL DOES THIS POST BELONG ON? ASK BEFORE PUBLISHING IT
    //    (2026-08-15). This sweep used to be RAIL-BLIND.
    //
    // `NOT_HANDED_OFF_WHERE` is `publishHandoff: null` — and that is EXACTLY the
    // state of a boosted row whose Sheet handoff never landed (the marker write
    // itself failed, or `refundUnplaceableScheduledPost`'s best-effort refund
    // was swallowed by its own catch, leaving the row CHARGED). So the creator
    // paid 0.5 credits per platform for a video hand-posted from a real device,
    // the handoff failed, and this sweep put it on the free API rail ~2 minutes
    // later. The exclusion was never a rail check; it only ever meant "no marker
    // was written", which is not the same question.
    //
    // ⛳ RE-RESOLVE, DO NOT EXCLUDE — the decision, stated so it is not undone.
    // `premiumRail: false` on the query above is one line and it is WRONG: a
    // premium row legitimately downgrades all the time (plan lapsed, campaign
    // un-boosted, Sheet unconfigured — the majority state on any deployment
    // without a Sheet), and `recoverPendingSheetHandoffs`
    // (lib/sheets/handoff-recovery.ts) owns ONLY the `SHEET_PENDING` set. A
    // `publishHandoff: null` premium row excluded here would belong to NOBODY —
    // trading a wrong publish for a silent content loss, which is worse.
    //
    // So it asks the ONE shared predicate every other re-enqueue site asks
    // (`app/api/posts/[id]/route.ts`'s reschedule path, the approval path).
    // `EXTERNAL_SHEET` ⇒ this post is still the partner's; leave it alone. It is
    // not dropped on the floor: the row keeps ageing and lands in
    // `skippedAncientPublishable` past the floor, which is the STRANDED alert —
    // a human then decides to place it or cancel-and-refund it, the same
    // terminal owner `handoff-recovery.ts` hands its unplaceable rows to.
    //
    // ⚠️ ONLY FOR A PREMIUM ROW. `resolvePublishRouting` returns AUTO_PUBLISH on
    // its first line for any post that did not opt in, so the answer cannot
    // change for the overwhelming majority — and every row in production today
    // is `premiumRail: false`. Asking anyway would put a user (and campaign)
    // read on every overdue post in the product to re-derive a constant.
    // No plan is threaded: this sweep has no session, so
    // `resolvePublishDestination` reloads it from the row — the fail-CLOSED
    // fallback its own docblock documents for exactly this caller shape.
    if (post.premiumRail) {
      const destination = await resolvePublishDestination({
        origin: "RECOVERY_SWEEP",
        userId: post.userId,
        hasVideo: Boolean(post.videoId),
        willPublish: true,
        premiumRail: post.premiumRail,
        campaignId: post.campaignId,
      });
      if (destination === "EXTERNAL_SHEET") {
        leftToThePartner.push(post.id);
        continue;
      }
    }

    const won = await reEnqueueScheduledPublish({
      postId: post.id,
      expectedPublishJobId: post.publishJobId,
      scheduledAt: post.scheduledAt,
      now,
      reason: "overdue recovery sweep",
    });
    if (won) {
      reEnqueued += 1;
      recoveredIds.push(post.id);
    }
  }

  if (reEnqueued > 0) {
    console.log(
      `[scheduled-recovery] re-enqueued ${reEnqueued} overdue SCHEDULED post(s): ${recoveredIds.join(", ")}`,
    );
  }

  if (leftToThePartner.length > 0) {
    // WARN, not INFO: an overdue boosted post with no handoff marker is a post
    // the creator has PAID for and nobody has delivered. Publishing it here
    // would be free fulfilment; saying nothing would be silence over money.
    //
    // ⛳ AND DELIBERATELY STILL A LOG, NOT AN ALERT (2026-08-16 — considered and
    // declined). Every row in this set is TRANSIENT BY DESIGN: it is overdue but
    // still inside MAX_OVERDUE_MS, and the sweep re-evaluates it every 60s, so a
    // Sheet that comes back, a plan that renews, or a campaign that is
    // re-boosted clears it with nobody involved. Alerting per tick on a set that
    // heals itself is how a digest becomes noise. Past the floor the SAME rows
    // land in `skippedAncientPublishable` — the STRANDED alert, which this
    // change raises to ERROR precisely so they now reach the owner's inbox
    // instead of an admin page. Adding a code here would fire on the same posts
    // twice under two names.
    //
    // ⚠️ WHAT IS LEFT IS LATENCY, NOT SILENCE. The gap between "paid, undelivered
    // and stuck" and the first email is up to MAX_OVERDUE_MS (7d by default,
    // SCHEDULED_RECOVERY_MAX_OVERDUE_DAYS). Closing it is a THRESHOLD change —
    // alert once a post has been in this set for N consecutive sweeps — not a
    // new signal, and it needs its own ALERT_CODES entry in lib/alerts/registry.
    // ponytail: log-only, worth an alert if this line is ever seen with a
    // non-trivial count in production.
    console.warn(
      `[scheduled-recovery] left ${leftToThePartner.length} overdue BOOSTED post(s) ` +
        `alone — they still resolve to the partner rail and must not be published ` +
        `on the API rail after the creator paid for hand-posting: ` +
        `${leftToThePartner.join(", ")}`,
    );
  }

  // ── Non-recoverable buckets — surfaced + alerted, NEVER auto-published ─────
  // Three distinct conditions the sweep must make VISIBLE. Before this each was
  // a bare console line no operator ever saw (D2). None of these is re-enqueued.

  // (1) ANCIENT — overdue beyond MAX_OVERDUE_MS. Deliberately NOT auto-published:
  // content that stale needs a human decision, not a silent late post (see the
  // module docblock — that stance is KEPT). The ancient set splits THREE ways, and
  // each part means something different to an operator:
  //   - PUBLISHABLE (non-null video AND >=1 target): a finished, ready video the
  //     creator scheduled that will now never auto-publish — a genuine, private
  //     content loss. THIS is what the STRANDED alert must page on. (Counted here.)
  //   - AWAITING PRODUCTION (videoless/targetless AND carrying an active-production
  //     marker — campaign, script, reference, or Ultra provenance): Ultra script
  //     shells / planner grid slots that were never finished but ARE legitimately
  //     mid-pipeline. INFO-logged only, never alerted. (Counted here.)
  //   - ABANDONED, MARKERLESS (videoless/targetless AND no marker at all): a genuine
  //     partial-create. NOT counted here — it folds into the age-unbounded
  //     `skippedAbandoned` count below (window `lte: cutoff`, spanning in-window AND
  //     ancient), so an abandoned shell keeps its WARN alert as it ages past the
  //     floor instead of silently flipping to RESOLVED just because it got old.
  // Both counts here are TRUE `count()`s; the bounded sample only ever feeds the
  // alert context (D3 — never the count). Publishable and awaiting-with-marker are
  // mutually exclusive (video+targets vs videoless/targetless), and together with
  // the ancient markerless rows owned by `skippedAbandoned` they exhaust the ancient
  // set with no row counted twice.
  const ancientPublishableWhere = {
    status: "SCHEDULED" as const,
    scheduledAt: { lt: floor },
    videoId: { not: null },
    targets: { some: {} },
    // Alert-only, but still excluded: a handed-off post sitting past the floor
    // is NOT "stranded content that will never auto-publish" — it was never
    // going to auto-publish, by design. Paging an operator with the STRANDED
    // message would send them to publish it a second time.
    ...NOT_HANDED_OFF_WHERE,
    // Same argument, and the consequence is sharper. The STRANDED alert's own
    // message tells an operator the row "needs a human decision (publish late or
    // cancel)" — and "publish late" is EXACTLY what an auto-edit hold exists to
    // prevent. An edit-gated row is not stranded content: it is a post whose
    // creator has already been told (lib/posts/edit-gate-sweep.ts) and whose
    // decision is theirs, not an operator's. It is counted separately below.
    ...NOT_EDIT_GATED_WHERE,
  };
  const skippedAncientPublishable = await prisma.scheduledPost.count({
    where: ancientPublishableWhere,
  });
  const skippedAncientAwaitingProduction = await prisma.scheduledPost.count({
    where: {
      status: "SCHEDULED",
      scheduledAt: { lt: floor },
      AND: [
        // `videoId: null` ALONE — see the in-window bucket below for why the
        // old `OR [videoId null, targets none]` was wrong here.
        { videoId: null },
        { OR: ACTIVE_PRODUCTION_MARKERS },
      ],
    },
  });
  const overdueDays = Math.round(MAX_OVERDUE_MS / (24 * 60 * 60 * 1000));
  if (skippedAncientPublishable > 0) {
    // Both-ends sample: the ancient-publishable set is ancient-only and
    // monotonically growing, so a post that becomes stranded TODAY is its NEWEST
    // member — an oldest-first `take` would bury it forever (see sampleBothEnds).
    const { sampleIds, oldestScheduledAt, newestScheduledAt } =
      await sampleBothEnds(ancientPublishableWhere, ALERT_SAMPLE_IDS);
    console.warn(
      `[scheduled-recovery] ${skippedAncientPublishable} PUBLISHABLE SCHEDULED post(s) (video + targets) ` +
        `overdue by more than ${overdueDays}d — NOT auto-published (stale; needs manual review). ` +
        `Sample (oldest+newest, ${sampleIds.length} of ${skippedAncientPublishable}): ${sampleIds.join(", ")}` +
        (skippedAncientPublishable > sampleIds.length
          ? ` (+${skippedAncientPublishable - sampleIds.length} more)`
          : ""),
    );
    await recordAlert({
      // ⛳ ERROR, NOT WARN (2026-08-16). The bucket comment above already says
      // this alert "must page on" a genuine content loss — and WARN pages
      // NOBODY: `runHealthAlertDigest` (lib/health/digest.ts) queries CRITICAL
      // and ERROR only, so a WARN is a row an admin has to go and find. Every
      // row counted here is a finished video the creator scheduled that will
      // now never publish, and on the boosted rail one whose credits were
      // ALREADY TAKEN (see `leftToThePartner` above — those rows age into
      // exactly this bucket). Money moved backwards and nobody was told.
      //
      // Volume is unchanged: the (source, code) fingerprint still collapses a
      // persistent backlog into occurrenceCount, and the digest re-notifies an
      // open ERROR at most once per DIGEST_RENOTIFY_MS.
      //
      // ⚠️ ITS TWO NEIGHBOURS STAY WARN ON PURPOSE. SCHEDULED_SHELLS_ABANDONED
      // and SCHEDULED_POSTS_TARGETLESS are backlog hygiene — no charge has
      // fallen on either. Do not "make them consistent"; the split IS the
      // signal, and widening it is how the digest becomes noise nobody reads.
      severity: "ERROR",
      source: ALERT_SOURCES.CRON_SCHEDULED_RECOVERY,
      code: ALERT_CODES.SCHEDULED_POSTS_STRANDED,
      message:
        `${skippedAncientPublishable} publishable SCHEDULED post(s) (finished video + targets) overdue by ` +
        `more than ${overdueDays}d were NOT auto-published — each needs a human decision (publish late or cancel).`,
      context: {
        count: skippedAncientPublishable,
        overdueDays,
        sampleIds,
        oldestScheduledAt,
        newestScheduledAt,
      },
    });
  } else {
    // Cleared → close any open incident so a later recurrence reopens fresh
    // (recordAlert's ON CONFLICT bumps reopenCount). Idempotent no-op when
    // nothing is open — mirrors lib/ultra/late-rollover.ts's D3 lifecycle.
    await resolveAlert({
      source: ALERT_SOURCES.CRON_SCHEDULED_RECOVERY,
      code: ALERT_CODES.SCHEDULED_POSTS_STRANDED,
    });
  }
  // Ancient videoless/targetless shells that STILL carry an active-production
  // marker (Ultra script slots / planner grid rows) are mid-pipeline work, not
  // stranded content — INFO only, NEVER alerted (that is the noise this split
  // removes). Markerless ancient shells are NOT counted here; they are genuine
  // abandoned rows and fold into `skippedAbandoned` below.
  if (skippedAncientAwaitingProduction > 0) {
    console.log(
      `[scheduled-recovery] ${skippedAncientAwaitingProduction} SCHEDULED shell(s) overdue by more than ` +
        `${overdueDays}d have no video/targets but still carry a live campaign/script/reference/Ultra marker ` +
        `(Ultra script slots / planner grid rows) — mid-pipeline work, not stranded content; not alerted.`,
    );
  }

  // (2) AWAITING PRODUCTION — in-window videoless/targetless rows that carry a
  // sign of active production: an Ultra script-drop marker (ultraScriptDroppedAt),
  // a written script, a linked reference video, or a live campaignId (planner
  // grid slots). The worker can't publish them YET; this is EXPECTED, so it is an
  // INFO log, NEVER an alert.
  //
  // `videoId: null` ALONE, NOT the old `OR [videoId null, targets none]`. That OR
  // also swallowed rows whose footage had ALREADY LANDED but had no destination
  // account, and then INFO-logged them as "awaiting footage … no video/targets
  // yet" — a false statement about a row holding a finished video, and the reason
  // the 2026-07-30 incident produced no operator signal for 15 hours. Those rows
  // now have their own bucket + WARN alert below.
  const skippedAwaitingProduction = await prisma.scheduledPost.count({
    where: {
      status: "SCHEDULED",
      scheduledAt: { lte: cutoff, gte: floor },
      AND: [{ videoId: null }, { OR: ACTIVE_PRODUCTION_MARKERS }],
    },
  });
  if (skippedAwaitingProduction > 0) {
    console.log(
      `[scheduled-recovery] ${skippedAwaitingProduction} overdue SCHEDULED post(s) are awaiting footage ` +
        `(Ultra script slots / planner grid rows) — no video/targets yet, correctly not published.`,
    );
  }

  // (3) ABANDONED — videoless/targetless shells with NONE of the awaiting-production
  // signals (no campaign, script, reference, or Ultra provenance): genuine
  // partial-create/abandoned rows. WARN + a single aggregate alert. Only THESE may be
  // called "likely abandoned".
  //
  // The window here is `lte: cutoff` with NO lower `floor` bound ON PURPOSE. An
  // abandoned shell is abandoned regardless of age, so the SAME broken row must keep
  // its alert as it crosses the MAX_OVERDUE_MS floor. Clamping this to `gte: floor`
  // (as the in-window awaiting/publishable buckets are) made `skippedAbandoned` drop
  // to 0 the moment the row aged past the floor, firing resolveAlert and telling the
  // operator the problem went away — it hadn't; only the row's age changed. Spanning
  // in-window AND ancient makes the alert persist until the row is genuinely gone.
  // (Ancient markerless rows therefore live HERE, not in
  // `skippedAncientAwaitingProduction`, which now requires a marker.) One WARN alert,
  // not two: the operator's action — investigate/delete the partial-create — is the
  // same whether the shell is 3 days or 30 days old, and the message claims no time
  // window, so folding in-window + ancient into one count stays truthful.
  // Exact negation of ACTIVE_PRODUCTION_MARKERS — every marker absent. The
  // `creativePhase: "NOT_STARTED"` clause is what stopped this bucket from
  // claiming a row a creator has moved into FILMING/EDITING/FEEDBACK has "no
  // sign of active production"; see the constant's docblock for the production
  // measurement behind it.
  //
  // `videoId: null` ALONE (was `OR [videoId null, targets none]`): an ABANDONED
  // partial-create is an EMPTY shell. A row holding a real, finished video is not
  // abandoned content — it is a finished video missing a destination account, and
  // calling it "no video/targets" in a WARN alert was factually wrong (production
  // 2026-07-30: this alert's live row, occurrenceCount 2,444, named a post that
  // held a video). Those rows are owned by the targetless bucket below.
  const abandonedSampleWhere = {
    status: "SCHEDULED" as const,
    scheduledAt: { lte: cutoff },
    videoId: null,
    campaignId: null,
    ultraScriptDroppedAt: null,
    script: null,
    referenceVideoId: null,
    creativePhase: "NOT_STARTED" as const,
  };
  const skippedAbandoned = await prisma.scheduledPost.count({
    where: abandonedSampleWhere,
  });
  if (skippedAbandoned > 0) {
    // Both-ends sample: the count spans all ages (`lte: cutoff`, no floor), so a
    // single oldest-first `take` would let ~20 ancient shells occupy the sample
    // forever and hide a shell abandoned TODAY — the sample IS the actionable
    // content of this alert (see sampleBothEnds). The `count()` above carries the
    // TRUE total, so `(+N more)` stays honest.
    const { sampleIds, oldestScheduledAt, newestScheduledAt } =
      await sampleBothEnds(abandonedSampleWhere, ALERT_SAMPLE_IDS);

    // Unchanged-set suppression (health-sweep finding 7): the sweep runs every
    // ~60s and this same broken set of shells doesn't change tick-to-tick, so
    // without this check the alert fires ~1,440 times/day for NOTHING new
    // (production measured 1,752+ occurrences for 17 unchanged rows).
    //
    // Fingerprint input = the bounded both-ends SAMPLE ids (already fetched
    // above, no extra query) + the TRUE count. This deliberately reuses
    // `sampleBothEnds`'s existing "count is authoritative, sample is bounded"
    // design rather than issuing a THIRD findMany for the full id list: the
    // production case this fixes (17 abandoned shells) fits entirely inside
    // the 20-id sample, so it is exactly represented. The gap this leaves
    // (documented, not hidden): if the TRUE set exceeds ALERT_SAMPLE_IDS and a
    // member OUTSIDE the sampled ids is simultaneously replaced by a different
    // one outside the sample (net-same count, net-same sampled ids), that
    // swap would go undetected and this tick would be (wrongly) suppressed —
    // a narrow edge case only possible once the abandoned backlog is already
    // large. Re-alerts immediately on any change the sample OR the count can
    // see, or every 24h as a heartbeat regardless — see
    // lib/alerts/unchanged-set-suppression.ts.
    const suppressDecision = await shouldSuppressUnchangedSetAlert({
      source: ALERT_SOURCES.CRON_SCHEDULED_RECOVERY,
      code: ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
      ids: [...sampleIds, `count:${skippedAbandoned}`],
      now,
    });

    if (!suppressDecision.suppress) {
      console.warn(
        `[scheduled-recovery] ${skippedAbandoned} overdue SCHEDULED shell(s) with no video/targets and no ` +
          `campaign/script/reference and still in the NOT_STARTED creative phase — likely abandoned ` +
          `drafts, not publishable. Sample (oldest+newest, ` +
          `${sampleIds.length} of ${skippedAbandoned}): ${sampleIds.join(", ")}` +
          (skippedAbandoned > sampleIds.length ? ` (+${skippedAbandoned - sampleIds.length} more)` : ""),
      );
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.CRON_SCHEDULED_RECOVERY,
        code: ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
        message:
          `${skippedAbandoned} overdue SCHEDULED shell(s) have no video/targets and no sign of active ` +
          `production (no campaign, script, reference video, Ultra provenance, or creative-phase ` +
          `movement — still NOT_STARTED) — likely abandoned.`,
        context: {
          count: skippedAbandoned,
          sampleIds,
          oldestScheduledAt,
          newestScheduledAt,
          setFingerprint: suppressDecision.setFingerprint,
        },
      });
    }
  } else {
    await resolveAlert({
      source: ALERT_SOURCES.CRON_SCHEDULED_RECOVERY,
      code: ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    });
  }

  // (4) TARGETLESS WITH VIDEO — a FINISHED video attached, ZERO PostTarget rows.
  // The 2026-07-30 incident class. Neither this sweep nor the Drive sweeper can
  // heal it, and until now NOTHING alerted on it:
  //   - this sweep's re-enqueue requires `targets: { some: {} }` (correctly — the
  //     worker throws its `targets.length > 0` precondition, and
  //     `reEnqueueScheduledPublish` clamps a past `scheduledAt` to delayMs 0, so
  //     re-enqueuing would fail the job in a tight loop forever), and
  //   - `recoverDriveTargetlessShells` (lib/drive/recover-targetless-shells.ts),
  //     written for EXACTLY this row shape, is gated on
  //     `video: { driveFileId: { not: null } }` — Drive imports only. A direct
  //     upload is invisible to it, and it could not rebuild targets for one
  //     anyway (there is no DriveWatchFolder to seed `postToAccountIds` from).
  // So this bucket is ALERT-ONLY by design: we must never invent a destination
  // account on the creator's behalf. What it buys is the signal that was missing
  // — an operator (or the creator, prompted) can add the accounts and reschedule.
  //
  // Window is `lte: cutoff` with NO `gte: floor`, matching ABANDONED: the row is
  // just as unpublishable at 30 days as at 15 hours, so the alert must persist
  // rather than flip to RESOLVED merely because the row aged past the floor.
  const targetlessWithVideoWhere = {
    status: "SCHEDULED" as const,
    scheduledAt: { lte: cutoff },
    videoId: { not: null },
    targets: { none: {} },
    // A handed-off row cannot be targetless (the destination resolver only
    // routes rows that are being enqueued WITH a video), but exclude it anyway:
    // this bucket's whole message is "it can never publish on its own", which is
    // the intended state for a handoff and not an incident.
    ...NOT_HANDED_OFF_WHERE,
  };
  const skippedTargetlessWithVideo = await prisma.scheduledPost.count({
    where: targetlessWithVideoWhere,
  });
  if (skippedTargetlessWithVideo > 0) {
    // Both-ends sample: the set is age-skewed and grows, so a row that becomes
    // targetless TODAY is its NEWEST member and an oldest-first `take` would bury
    // it (see sampleBothEnds). The `count()` above is the TRUE total.
    const { sampleIds, oldestScheduledAt, newestScheduledAt } =
      await sampleBothEnds(targetlessWithVideoWhere, ALERT_SAMPLE_IDS);

    // Same unchanged-set suppression the ABANDONED bucket uses: this set does not
    // change tick-to-tick and the sweep runs every ~60s, so without it a single
    // stuck row would alert ~1,440 times/day.
    const suppressDecision = await shouldSuppressUnchangedSetAlert({
      source: ALERT_SOURCES.CRON_SCHEDULED_RECOVERY,
      code: ALERT_CODES.SCHEDULED_POSTS_TARGETLESS,
      ids: [...sampleIds, `count:${skippedTargetlessWithVideo}`],
      now,
    });

    if (!suppressDecision.suppress) {
      console.warn(
        `[scheduled-recovery] ${skippedTargetlessWithVideo} overdue SCHEDULED post(s) have a FINISHED video ` +
          `attached but ZERO publish targets — no destination account, so they can never publish and are ` +
          `NOT re-enqueued. Each needs an account added (then a reschedule) or cancelling. ` +
          `Sample (oldest+newest, ${sampleIds.length} of ${skippedTargetlessWithVideo}): ${sampleIds.join(", ")}` +
          (skippedTargetlessWithVideo > sampleIds.length
            ? ` (+${skippedTargetlessWithVideo - sampleIds.length} more)`
            : ""),
      );
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.CRON_SCHEDULED_RECOVERY,
        code: ALERT_CODES.SCHEDULED_POSTS_TARGETLESS,
        message:
          `${skippedTargetlessWithVideo} overdue SCHEDULED post(s) have a finished video attached but ZERO ` +
          `publish targets (no destination account) — they can never publish on their own. Each needs an ` +
          `account added and a reschedule, or cancelling.`,
        context: {
          count: skippedTargetlessWithVideo,
          sampleIds,
          oldestScheduledAt,
          newestScheduledAt,
          setFingerprint: suppressDecision.setFingerprint,
        },
      });
    }
  } else {
    await resolveAlert({
      source: ALERT_SOURCES.CRON_SCHEDULED_RECOVERY,
      code: ALERT_CODES.SCHEDULED_POSTS_TARGETLESS,
    });
  }

  return {
    scanned: overdue.length,
    reEnqueued,
    skippedAncientPublishable,
    skippedAncientAwaitingProduction,
    skippedAwaitingProduction,
    skippedAbandoned,
    skippedTargetlessWithVideo,
    recoveredIds,
  };
}
