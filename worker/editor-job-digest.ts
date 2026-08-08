/**
 * worker/editor-job-digest.ts — THE BATCHED "NEW JOBS WAITING" EMAIL.
 *
 * Owner, 2026-08-08: *"also make sure editors get email notifications too."*
 *
 * ═══ WHY THIS IS A CRON AND NOT AN EMAIL IN THE FAN-OUT ════════════════════
 * `notifyEditorsRequestAvailable` (lib/editor/notifications.ts) writes one
 * IN-APP row per (editor, request), immediately, INSIDE the creator's charged
 * submit — under a recipient cap, a concurrency cap and a wall-clock deadline,
 * all of which exist because that path is on the critical path of a paid
 * request. Adding an email to it would mean, per editor per request, a
 * `User.findUnique` plus an `EmailOutbox` insert on that same path. That is the
 * exact failure the original `skipEmail: true` was protecting against, named in
 * that module's docblock.
 *
 * It is also the wrong PRODUCT. One email per editor per request is how an
 * editor gets forty a day about jobs a colleague claimed ninety seconds later,
 * and how the sending domain collects the spam complaint that costs everyone
 * else their transactional mail.
 *
 * So the email half is BATCHED here: one message per editor per interval,
 * listing what actually arrived, with the deadline pressure the owner asked for
 * on 2026-08-08 (*"it should tell them how much time they have to edit it"*) on
 * each sampled job. The in-app notification stays instant and unchanged — an
 * editor watching the board still sees a job the second it lands.
 *
 * ═══ THE VOLUME CEILING, STATED IN NUMBERS ═════════════════════════════════
 * `DIGEST_INTERVAL_MS` is 4 hours and the cron runs on that boundary, so the
 * ABSOLUTE ceiling is 6 emails per editor per day — and that is reached only if
 * new work arrives in all six windows, because a window with nothing new sends
 * nothing at all. Two editors exist in production today, so the realistic figure
 * right now is 0–2 a day in total. The ceiling is what matters: it is a property
 * of the schedule, not of how busy the marketplace gets.
 *
 * THREE further reductions, each for its own reason:
 *   · `EditorProfile.emailOnNewJobs` — the opt-out. Editor-scoped rather than a
 *     `User.emailOn*` column so it is read by the query that resolves the
 *     recipient set anyway (see the column's own docblock).
 *   · AT-CAPACITY EDITORS ARE SKIPPED. An editor holding
 *     `EDITOR_MAX_ACTIVE_CLAIMS` jobs cannot claim anything, so inviting them to
 *     is a mail they can only be annoyed by. ⚠️ THIS IS SAFE ONLY BECAUSE THE
 *     DIGEST RECURS: it is a periodic snapshot, not a one-shot per-event
 *     message, so an editor who frees a slot is simply included in the next
 *     window and loses nothing. The IN-APP fan-out deliberately does NOT skip
 *     them, because its per-(request, editor) dedupe key means a suppressed
 *     notification is suppressed FOREVER — the two transports need opposite
 *     answers here and that asymmetry is the reason why.
 *   · A HARD PER-RUN CAP (`DIGEST_RECIPIENT_CAP`), the same defensive shape
 *     worker/post-milestone-emails.ts carries after the 2026-06-11 incident in
 *     which a 200-email run ate the Resend daily quota and starved
 *     transactional mail.
 *
 * ═══ IDEMPOTENT BY BUCKET, WITH NO NEW STATE ═══════════════════════════════
 * The window is a CLOSED, ALIGNED interval — `[bucketStart - interval,
 * bucketStart)` — computed from the clock, not from `now - interval`. So a tick
 * that fires late still covers EXACTLY its own window: no gap, and no overlap
 * that would let one request appear in two consecutive digests. The outbox
 * `messageKey` carries the bucket, so two replicas ticking the same window
 * produce one email (`enqueueEmail` is idempotent on the key) and no extra
 * column, table or cursor was needed to track "where did I get to".
 *
 * The one honest cost: if the worker is DOWN for a whole window, that window's
 * jobs never appear in a digest. They are not lost — the request stays
 * AVAILABLE for its full 24h claim window, the in-app notification already
 * fired, and the board shows it. A missed digest is a missed nudge, not a
 * missed job.
 *
 * ═══ FAIL-SOFT PER EDITOR ══════════════════════════════════════════════════
 * One editor whose scope read or enqueue throws is counted and skipped; the run
 * continues. A poisoned row must never stall a fan-out — that pattern has bitten
 * this repo before.
 *
 * NO PROVIDER CALL HAPPENS HERE. This inserts outbox rows; `worker/email-outbox.ts`
 * is the only thing that talks to Resend/SES.
 */
import { prisma } from "@/lib/prisma";
import { enqueueEmail } from "@/lib/email/outbox";
import { buildEditorJobDigestEmail } from "@/lib/email/editor-marketplace";
import { resolveMailableUser } from "@/lib/editor/request-emails";
import { editRequestScopeWhere, resolveEditorScope } from "@/lib/editor/scope";
import {
  EDITOR_MAX_ACTIVE_CLAIMS,
  countActiveClaims,
} from "@/lib/editor/capacity";
import { EDITOR_MARKETPLACE_PATH } from "@/lib/editor/notifications";
import { EDIT_REQUEST_STATUS } from "@/lib/editor/requests";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";

/**
 * The digest window. 4 hours ⇒ a hard ceiling of 6 emails per editor per day,
 * and a worst-case latency of 4h against a 24h claim window — comfortably
 * inside it, so a digested job is still claimable when the mail lands.
 *
 * ⚠️ THE CRON CADENCE IN worker/index.ts MUST MATCH THIS. They are two
 * expressions of one number (cron has no way to import a constant), so the
 * cron line names this constant in a comment and
 * `worker/__tests__/editor-job-digest.test.ts` asserts the schedule string
 * still divides the day into windows of this length.
 */
export const DIGEST_INTERVAL_MS = 4 * 60 * 60 * 1000;

/** Defensive per-run recipient cap. Overflow waits for the next window. */
export const DIGEST_RECIPIENT_CAP = 200;

/** How many jobs are named in the body before it becomes a wall of text. */
export const DIGEST_SAMPLE_COUNT = 3;

export interface EditorJobDigestSummary {
  /** Editors considered (active + opted in), after the cap. */
  readonly scanned: number;
  readonly emailed: number;
  /** The outbox already had this bucket's key — a replica race or a re-run. */
  readonly deduped: number;
  /** Nothing new in the window for this editor. */
  readonly skippedNoNewJobs: number;
  /** At EDITOR_MAX_ACTIVE_CLAIMS — could not claim anything anyway. */
  readonly skippedAtCapacity: number;
  /** No address, or a bounced/complained one. */
  readonly skippedUnmailable: number;
  /** Opted-in editors beyond DIGEST_RECIPIENT_CAP, deferred to the next window. */
  readonly overflow: number;
  readonly errors: number;
  /** The closed window this run covered, for the heartbeat message. */
  readonly windowStart: Date;
  readonly windowEnd: Date;
}

/**
 * The closed, aligned window a run at `now` is responsible for.
 *
 * PURE, and exported so the test can assert the no-gap/no-overlap property
 * directly rather than inferring it from a send count.
 */
export function digestWindow(
  now: Date,
  intervalMs: number = DIGEST_INTERVAL_MS,
): { start: Date; end: Date; bucketKey: string } {
  const end = new Date(Math.floor(now.getTime() / intervalMs) * intervalMs);
  const start = new Date(end.getTime() - intervalMs);
  return { start, end, bucketKey: end.toISOString() };
}

/**
 * The editor's acting org, resolved the SAME way `requireEditor()` does — the
 * OLDEST staff seat, `invitedAt` then `id`.
 *
 * Re-derived here rather than imported because lib/editor/auth.ts pulls
 * `next-auth` and `next/server`, neither of which may enter the worker. The tie
 * -break is copied exactly, so a multi-org editor's digest is scoped to the same
 * org their session would act as — a digest about work they cannot claim from
 * their own board would be worse than no digest.
 */
async function actingBrandIdFor(userId: string): Promise<string | null> {
  const seat = await prisma.brandTeamMember.findFirst({
    where: { userId, role: { in: [...EDITOR_STAFF_ROLES] } },
    orderBy: [{ invitedAt: "asc" }, { id: "asc" }],
    select: { brandId: true },
  });
  return seat?.brandId ?? null;
}

/**
 * Run one digest window. Safe to call concurrently with itself (the outbox
 * messageKey is the interlock) and safe to call late (the window is closed and
 * aligned, so a late tick covers exactly its own interval).
 */
export async function runEditorJobDigest(
  opts: { now?: Date; cap?: number } = {},
): Promise<EditorJobDigestSummary> {
  const now = opts.now ?? new Date();
  const cap = opts.cap ?? DIGEST_RECIPIENT_CAP;
  const { start, end, bucketKey } = digestWindow(now);

  const summary = {
    scanned: 0,
    emailed: 0,
    deduped: 0,
    skippedNoNewJobs: 0,
    skippedAtCapacity: 0,
    skippedUnmailable: 0,
    overflow: 0,
    errors: 0,
    windowStart: start,
    windowEnd: end,
  };

  // The recipient set AND the preference in ONE read — the whole reason the
  // opt-out lives on EditorProfile rather than on User.
  const candidates = await prisma.editorProfile.findMany({
    where: { active: true, emailOnNewJobs: true },
    select: { userId: true },
    orderBy: { grantedAt: "asc" },
    take: cap + 1,
  });
  if (candidates.length > cap) summary.overflow = candidates.length - cap;
  const targets = candidates.slice(0, cap);
  summary.scanned = targets.length;

  for (const { userId } of targets) {
    try {
      // ── SCOPE: exactly what this editor could claim. ──────────────────
      const scope = await resolveEditorScope(userId, await actingBrandIdFor(userId));
      const scopeWhere = editRequestScopeWhere(scope);
      // Reaches nothing ⇒ nothing to advertise. Never an unfiltered count.
      if (!scopeWhere) {
        summary.skippedNoNewJobs += 1;
        continue;
      }

      // ⚠️ COUNTED ON `createdAt` INSIDE THE CLOSED WINDOW, and only rows that
      // are STILL AVAILABLE. A job that landed and was claimed within the same
      // four hours is not news — the marketplace worked, and "3 new jobs" that
      // resolve to an empty board is the worst possible email.
      const newJobsWhere = {
        status: EDIT_REQUEST_STATUS.AVAILABLE,
        createdAt: { gte: start, lt: end },
        ...scopeWhere,
      };

      const [newJobs, totalWaiting, activeClaims] = await Promise.all([
        prisma.editRequest.count({ where: newJobsWhere }),
        prisma.editRequest.count({
          where: { status: EDIT_REQUEST_STATUS.AVAILABLE, ...scopeWhere },
        }),
        countActiveClaims(userId),
      ]);

      if (newJobs === 0) {
        summary.skippedNoNewJobs += 1;
        continue;
      }
      if (activeClaims >= EDITOR_MAX_ACTIVE_CLAIMS) {
        summary.skippedAtCapacity += 1;
        continue;
      }

      const user = await resolveMailableUser(userId);
      if (!user) {
        summary.skippedUnmailable += 1;
        continue;
      }

      const samples = await prisma.editRequest.findMany({
        where: newJobsWhere,
        select: {
          title: true,
          caption: true,
          deliveryDeadlineAt: true,
          creator: { select: { name: true } },
          scheduledPost: { select: { scheduledAt: true } },
        },
        // OLDEST FIRST, the same order the pool read uses
        // (lib/editor/request-queue.ts: "a marketplace must not let new work
        // jump the queue"). Sorting by the creator's scheduled time would read
        // as more useful, but `scheduledAt` is NULL for most requests and
        // relation-nested ordering gives no portable control over where those
        // nulls land — so the sample would silently be ordered by "has a
        // planner row" rather than by urgency. The per-job deadline sentence in
        // the body already carries the urgency; the ORDER matches the board the
        // editor is about to open.
        orderBy: { createdAt: "asc" },
        take: DIGEST_SAMPLE_COUNT,
      });

      const mail = buildEditorJobDigestEmail({
        editorName: user.name,
        newJobs,
        totalWaiting,
        activeClaims,
        maxActiveClaims: EDITOR_MAX_ACTIVE_CLAIMS,
        samples: samples.map((s) => ({
          title: s.title || s.caption || null,
          creatorName: s.creator?.name ?? null,
          clocks: {
            // AVAILABLE rows have no delivery deadline (it is set at claim and
            // cleared on return-to-pool), so the only live clock on an open job
            // is the creator's scheduled time — which is precisely the fact the
            // owner asked to surface before an editor decides to claim.
            deliveryDeadlineAt: s.deliveryDeadlineAt,
            scheduledAt: s.scheduledPost?.scheduledAt ?? null,
          },
        })),
        marketplacePath: EDITOR_MARKETPLACE_PATH,
        now,
      });

      const res = await enqueueEmail({
        // The bucket IS the idempotency key: two replicas ticking the same
        // window, or a redeploy re-running it, collapse to one row.
        messageKey: `editor-job-digest:${userId}:${bucketKey}`,
        to: user.email,
        subject: mail.subject,
        html: mail.html,
        // A digest is platform-initiated work on the editor's behalf — no single
        // creator's action caused it — so the EDITOR owns the cost.
        costOwnerUserId: userId,
      });
      if (res.deduped) summary.deduped += 1;
      else summary.emailed += 1;
    } catch (err) {
      summary.errors += 1;
      console.error(`[editor-job-digest] editor ${userId} failed:`, err);
    }
  }

  return summary;
}
