/**
 * lib/editor/notifications.ts — THE Q12.4 TWO-WAY NOTIFICATIONS.
 *
 * Owner spec Q12.4, verbatim: "the creator and also the editor should get
 * notified when they get videos and stuff and when the editing is done."
 *
 * Five messages, in-app only:
 *   1. EDITOR_REQUEST_AVAILABLE — fanned out to every editor in scope when a
 *      request enters the pool (and again when the Q14 sweep re-offers one).
 *   2. EDITOR_REQUEST_CLAIMED   — to the editor who WON the claim race. This is
 *      the claim CONFIRMATION: after a race, "I clicked and the row vanished for
 *      everyone else" is exactly the moment a person needs to be told which of
 *      the two of them actually got the job.
 *   3. EDIT_REQUEST_DELIVERED   — to the creator, "your edit is ready".
 *   4. EDIT_REQUEST_CANCELLED   — to the creator, on either Q14 timeout.
 *   5. EDIT_REQUEST_RETURNED_TO_POOL — to the creator, when an abandoned claim
 *      puts their job back in the pool instead of cancelling it (owner decision
 *      2026-08-03). ⚠️ The type string is FREE-FORM (`Notification.type` is a
 *      String column with no enum and no UI switch — the inbox renders
 *      title/body/linkUrl generically), so adding one needs no migration.
 *
 * ═══ EMAIL — THE FOLLOW-UP, BUILT (owner, 2026-08-08) ══════════════════════
 * *"implement notifications for each step"* / *"also make sure editors get email
 * notifications too"*. The follow-up this docblock used to flag is now shipped,
 * and — this is the part that matters — it did NOT ship by flipping `skipEmail`.
 *
 * ⚠️ `skipEmail: true` IS STILL ON EVERY `createNotification` CALL BELOW, AND
 * MUST STAY. It switches off `createNotification`'s GENERIC email path
 * (lib/notification-service.ts: one shell — eyebrow, title, body, "View
 * details" — for every notification type in the product). That path was never
 * the missing feature; it was the hazard. Turning it on would have shipped
 * unreviewed copy to every editor on every request AND put a `User.findUnique`
 * plus an outbox write per recipient INSIDE the creator's charged submit, which
 * is precisely what the original opt-out was protecting.
 *
 * The real templates live in lib/email/editor-marketplace.ts and are enqueued
 * through the durable outbox by lib/editor/request-emails.ts. Two rules govern
 * where each one is called from:
 *
 *   1:1 MESSAGES (claim confirmed, an editor claimed your request, your edit is
 *      ready, back in the pool, cancelled + refunded, post held, needs
 *      rescheduling) are enqueued INLINE, right here, next to their inbox row.
 *      Each is exactly ONE recipient and ONE outbox insert, on an event that
 *      already does several writes — the latency argument does not apply to a
 *      constant.
 *
 *   THE FAN-OUT IS NOT. `notifyEditorsRequestAvailable` writes to EVERY editor
 *      in scope, and doing the email work inline (a `User.findUnique` + an
 *      outbox insert per editor) would put it on the critical path of a PAID
 *      creator request. So the email half runs from a SEPARATE, near-real-time
 *      worker tick instead — worker/editor-job-notify.ts, one message per
 *      (job, editor) pair, gated on `EditorProfile.emailOnNewJobs` (owner,
 *      2026-08-14: "an email for every job", "make it opt out" — this
 *      REPLACED an earlier 4-hourly BATCHED digest that also lived off this
 *      path). So the in-app fan-out below stays exactly as fast as it was: no
 *      email work of any kind happens on the creator's request path.
 *
 * Every email call is `.catch`-ed and every function in lib/editor/request-emails.ts
 * is non-throwing by construction, so the failure-isolation property asserted
 * below extends to mail unchanged.
 *
 * ═══ THE FAN-OUT IS BOUNDED THREE WAYS, AND CANNOT FAIL A REQUEST ══════════
 * Q12.2 sends a request to ALL editors, and `createEditRequest` charges the
 * creator 4 credits. An unbounded `Promise.all` over the editor population would
 * therefore put an O(editors) burst of DB writes on the critical path of a PAID
 * request — the exact shape that turns a growing marketplace into a slow, then
 * failing, submit button.
 *
 *   1. RECIPIENT CAP  — at most `EDITOR_FANOUT_MAX_RECIPIENTS` editors are
 *      notified per request. Beyond that the fan-out reports `truncated` rather
 *      than growing without limit.
 *   2. CONCURRENCY CAP — writes go out in chunks of `EDITOR_FANOUT_CONCURRENCY`,
 *      never all at once. 200 simultaneous writes would exhaust the Prisma
 *      connection pool and stall UNRELATED queries in the same process; 8 at a
 *      time cannot.
 *   3. WALL-CLOCK DEADLINE — the whole fan-out is abandoned after
 *      `EDITOR_FANOUT_DEADLINE_MS`. Bounding the rounds is not enough on its own:
 *      one hung write would otherwise hold the request open indefinitely.
 *
 * ═══ INLINE-vs-DEFERRED: DELIBERATELY INLINE, AND WHY ══════════════════════
 * These run INLINE (awaited after the transaction commits), not fire-and-forget.
 * A bare `void notify()` in a Next.js route handler is not "deferred" — it is
 * "maybe never": the serverless invocation can be frozen the moment the response
 * is written, so the writes silently vanish, and they vanish MOST OFTEN under
 * load, which is when the notification matters. Since the three bounds above cap
 * the added latency at a known ceiling, awaiting a bounded fan-out is strictly
 * better than firing an unbounded one into a process that may not survive.
 *
 * A real deferral would need a durable queue (the `Outbox`/worker rail). That is
 * the right long-term home and is flagged as a follow-up — but it is a new
 * transport, not something to smuggle in behind a `void`.
 *
 * ═══ FAILURE MODE: A NOTIFICATION CAN NEVER ROLL BACK A REQUEST ════════════
 * Structurally, not by convention:
 *   - every call site invokes these AFTER its `$transaction` has committed, so
 *     there is no open transaction left to roll back;
 *   - `createNotification` is already best-effort (it returns `ok: false`, it
 *     does not throw) and each call is additionally `.catch()`-ed;
 *   - each function here returns a RESULT and never throws — `runBounded` has no
 *     rejecting path.
 * `lib/editor/__tests__/marketplace-notifications.test.ts` proves it by making
 * every notification write throw and asserting the request still commits, is
 * still charged, and is still claimable.
 *
 * lib-only + WORKER-SAFE: Prisma + lib/notification-service only. The Q14 sweep
 * runs in the Railway worker and re-offers requests through here, so this module
 * must never import next/*, next-auth, or lib/plan.ts.
 */
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notification-service";
import {
  editorsInScopeForRequest,
  EDITOR_SCOPE_FANOUT_READ_LIMIT,
} from "@/lib/editor/scope";
import {
  EDIT_GATE_EXPLANATION,
  EDIT_GATE_LABEL,
  EDIT_GATE_RESCHEDULE_EXPLANATION,
  type EditGateId,
} from "@/lib/posts/edit-gates";
import {
  EDITOR_HOLD_OPEN_REQUEST_EXPLANATION,
  EDITOR_HOLD_OPEN_REQUEST_LABEL,
  EDITOR_HOLD_OPEN_REQUEST_TITLE,
} from "@/lib/posts/editor-hold";
import { EDITOR_MAX_ACTIVE_CLAIMS } from "@/lib/editor/capacity";
import { editorPayCreditsLabel } from "@/lib/editor/earnings";
import type { CreatorRequestCancelledCause } from "@/lib/email/editor-marketplace";
import {
  sendCreatorPostHeldEmail,
  sendCreatorPostRescheduleEmail,
  sendCreatorRequestCancelledEmail,
  sendCreatorRequestClaimedEmail,
  sendCreatorRequestDeliveredEmail,
  sendCreatorRequestReturnedEmail,
  sendEditorClaimConfirmedEmail,
  sendEditorClaimReturnedEmail,
  sendEditorRevisionRequestedEmail,
} from "@/lib/editor/request-emails";

/**
 * The deep link every editor-facing marketplace notification points at.
 * Single constant so the notification and the page can never drift — a dead
 * notification link is worse than no notification.
 */
export const EDITOR_MARKETPLACE_PATH = "/editor/marketplace";

/**
 * WHERE AN EDITOR LANDS FOR A JOB THEY ALREADY HOLD.
 *
 * ⚠️ NOT `EDITOR_MARKETPLACE_PATH`, AND THE TWO ARE NOT INTERCHANGEABLE.
 * `/editor/marketplace` renders the OPEN POOL only (`EditorMarketplaceView` →
 * `EditorMarketplaceBoard`). The CLAIMED and DELIVERED rows moved to
 * `/editor/jobs`, which is the surface that mounts `EditorClaimedJobsPanel` /
 * `EditorDeliveredJobsPanel` (see components/editing/EditorJobsView.tsx).
 *
 * So "You claimed this edit" and "Changes requested on your cut" — both about a
 * job the recipient HOLDS — pointed at a page on which that job, by
 * construction, does not appear, under an email button reading "Open the job".
 * Every notification about the OPEN POOL ("New edit request available",
 * "Your claim was returned") still points at the marketplace, because that IS
 * where those jobs are.
 *
 * Same single-constant discipline as above: a dead notification link is worse
 * than no notification.
 */
export const EDITOR_JOBS_PATH = "/editor/jobs";

/**
 * WHERE A CREATOR LANDS FROM A REQUEST NOTIFICATION.
 *
 * ⚠️ THIS USED TO BE THE STANDALONE `/editing` BOARD, AND IS NOT ANY MORE.
 * Owner, 2026-08-08: *"editing shouldnt be it's own page. this should be built
 * into the plan post flow and also the auto poster slideout when I click on a
 * row."* Editing now lives on the planner row, so a notification about a
 * request must open THE ROW — the surface where the creator can actually see
 * the delivery and put it on the post. `/editing` survives only as a redirect
 * for the links already sitting in inboxes (app/editing/page.tsx).
 *
 * The fallback matters as much as the deep link: requests raised from the old
 * board have no `scheduledPostId` (there was no planner row yet — Q12.6 minted
 * one LATER, from the delivered video), so those notifications can only point
 * at an owner-scoped request detail. Do not synthesize a planner row for a link.
 */
export const CREATOR_PLANNER_PATH = "/posts/create?tab=planner";

/**
 * Open its planner row when present, otherwise its owner-scoped request detail.
 * A deleted request has neither destination and falls back to the planner.
 *
 * PURE — no Prisma, no `next/*` — so the worker-side sweep
 * (lib/editor/request-sweep.ts) and the route handlers build the identical URL,
 * and so it is testable without a database.
 */
export function creatorEditRequestLink(
  scheduledPostId: string | null | undefined,
  editRequestId?: string | null,
): string {
  const id = scheduledPostId?.trim();
  return id
    ? `/posts/create?tab=planner&post=${encodeURIComponent(id)}`
    : editRequestId?.trim()
      ? `/editing/requests/${encodeURIComponent(editRequestId.trim())}`
      : CREATOR_PLANNER_PATH;
}

/**
 * Where a creator lands from a PUBLISH-HOLD notification: the post itself, not
 * the editing board. A held post's next action (add the edit, chase the
 * approval, pick a new time) all happen on the post — sending them to /editing
 * would be a link to the wrong half of the problem.
 */
export const CREATOR_POST_PATH_PREFIX = "/posts/";

/**
 * ⚠️ ALL THREE ARE BOUNDS, NOT TUNING KNOBS. Raising one without re-reading the
 * docblock above re-opens the failure it closes.
 */
/**
 * DERIVED from the scope module's read limit, not declared independently. The
 * read there takes `LIMIT + 1` precisely so this cap can detect truncation; two
 * separate literals that must stay exactly one apart is how a bounded read
 * quietly stops covering the cap it exists to serve.
 */
export const EDITOR_FANOUT_MAX_RECIPIENTS = EDITOR_SCOPE_FANOUT_READ_LIMIT - 1;
export const EDITOR_FANOUT_CONCURRENCY = 8;
export const EDITOR_FANOUT_DEADLINE_MS = 3_000;

export interface EditorFanoutResult {
  /** Recipients we actually tried to write, after the cap. */
  readonly attempted: number;
  /** Writes that reported success (a dedupe counts as success — it means the
   *  editor has already been told). */
  readonly delivered: number;
  /** Writes that failed or threw. Reported, never fatal. */
  readonly failed: number;
  /** TRUE ⇒ more editors were in scope than the cap allows. */
  readonly truncated: boolean;
  /** TRUE ⇒ the wall-clock deadline stopped the fan-out early. */
  readonly timedOut: boolean;
}

const EMPTY_FANOUT: EditorFanoutResult = Object.freeze({
  attempted: 0,
  delivered: 0,
  failed: 0,
  truncated: false,
  timedOut: false,
});

/**
 * Run `task` over `items` in bounded chunks, under a wall-clock deadline.
 *
 * NEVER REJECTS. A task that throws is counted as a failure; a deadline that
 * expires stops further chunks and marks the run `timedOut`. In-flight writes
 * from the abandoned chunk are not cancelled (a DB write cannot be) — we simply
 * stop WAITING for them, which is the property the caller needs.
 */
async function runBounded<T>(
  items: readonly T[],
  task: (item: T) => Promise<boolean>,
  opts: { concurrency: number; deadlineMs: number },
): Promise<{ delivered: number; failed: number; timedOut: boolean }> {
  let delivered = 0;
  let failed = 0;
  let timedOut = false;
  const startedAt = Date.now();

  for (let i = 0; i < items.length; i += opts.concurrency) {
    const remaining = opts.deadlineMs - (Date.now() - startedAt);
    if (remaining <= 0) {
      timedOut = true;
      break;
    }

    const chunk = items.slice(i, i + opts.concurrency);
    const chunkRun = Promise.all(
      chunk.map(async (item) => {
        try {
          return await task(item);
        } catch {
          return false;
        }
      }),
    );

    // The deadline race. The timer is ALWAYS cleared — a dangling timer is the
    // teardown-error class that makes a green suite exit 1.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), remaining);
    });

    let outcome: boolean[] | null;
    try {
      outcome = await Promise.race([chunkRun, deadline]);
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (outcome === null) {
      timedOut = true;
      // Do not let the abandoned chunk surface as an unhandled rejection.
      void chunkRun.catch(() => {});
      break;
    }

    for (const ok of outcome) {
      if (ok) delivered += 1;
      else failed += 1;
    }
  }

  return { delivered, failed, timedOut };
}

/**
 * Q12.4 + Q12.2 — "The video is sent to all the editors."
 *
 * ═══ THE RECIPIENT SET ═════════════════════════════════════════════════════
 * Exactly `editorsInScopeForRequest(brandId)` (lib/editor/scope.ts): every
 * ACTIVE GLOBAL editor, plus the request org's brand editor seats that also hold
 * an ACTIVE `EditorProfile`. That is the SAME population the pool READ and the
 * claim CAS admit — so nobody is ever notified about work they cannot take, and
 * nobody who can take it is left uninformed. Deriving a second, looser recipient
 * list here is the bug this deliberately does not have.
 *
 * Inactive and unprovisioned editors are NOT recipients: marketplace
 * participation is an admin grant (Q15), so a legacy per-creator editor who was
 * never provisioned is not spammed.
 */
export async function notifyEditorsRequestAvailable(
  editRequestId: string,
  brandId: string | null,
  label: string,
): Promise<EditorFanoutResult> {
  let recipients: string[];
  try {
    recipients = await editorsInScopeForRequest(brandId);
  } catch {
    // Even resolving the audience must not be able to fail a paid request.
    return EMPTY_FANOUT;
  }

  const truncated = recipients.length > EDITOR_FANOUT_MAX_RECIPIENTS;
  const targets = truncated
    ? recipients.slice(0, EDITOR_FANOUT_MAX_RECIPIENTS)
    : recipients;

  const body = truncate(label, 140);
  const { delivered, failed, timedOut } = await runBounded(
    targets,
    async (userId) => {
      const res = await createNotification({
        userId,
        type: "EDITOR_REQUEST_AVAILABLE",
        title: "New edit request available",
        body,
        linkUrl: EDITOR_MARKETPLACE_PATH,
        // Per (request, editor) — a re-offer after a Q14 return-to-pool can
        // never spam the same editor twice for the same request.
        dedupeKey: `editor-request-available:${editRequestId}:${userId}`,
        skipEmail: true,
      });
      return res.ok;
    },
    {
      concurrency: EDITOR_FANOUT_CONCURRENCY,
      deadlineMs: EDITOR_FANOUT_DEADLINE_MS,
    },
  );

  return { attempted: targets.length, delivered, failed, truncated, timedOut };
}

/**
 * Q12.4 — the CLAIM CONFIRMATION, to the winner of the race.
 *
 * Q12.2 makes claiming a race that exactly one editor wins. The loser is told
 * synchronously (409, on screen). The WINNER needs the durable half: an inbox
 * row that says the job is theirs, with a link to it — because the pool row they
 * clicked has by then moved out of the "available" list entirely.
 */
export async function notifyEditorClaimConfirmed(
  editRequestId: string,
  editorUserId: string,
  opts: { activeClaims?: number } = {},
): Promise<boolean> {
  try {
    const row = await prisma.editRequest.findUnique({
      where: { id: editRequestId },
      select: { title: true, caption: true, deliveryDeadlineAt: true },
    });
    // No row ⇒ nothing to confirm. Sending "you claimed this" for a request that
    // does not exist would produce an inbox item whose link goes nowhere.
    if (!row) return false;
    const label = row.title || row.caption || "an edit request";
    const due = row.deliveryDeadlineAt
      ? ` Deliver it by ${formatDeadline(row.deliveryDeadlineAt)}.`
      : "";
    const res = await createNotification({
      userId: editorUserId,
      type: "EDITOR_REQUEST_CLAIMED",
      title: "You claimed this edit",
      body: truncate(`${label} is yours to edit.${due}`, 200),
      // The job is theirs now, so it lives on /editor/jobs — see the constant.
      linkUrl: EDITOR_JOBS_PATH,
      dedupeKey: `editor-request-claimed:${editRequestId}:${editorUserId}`,
      skipEmail: true,
    });
    // The EMAIL half. `activeClaims` comes from the claim transaction (which
    // counted it under the advisory lock) rather than being re-queried here —
    // a second COUNT(*) would both cost a query and be able to disagree with
    // the number the claim actually enforced against.
    //
    // Passed through UNDEFENDED: a caller with no count makes the email omit
    // the capacity sentence entirely. Defaulting to the max here would tell an
    // editor "that's your limit" on their very first job.
    await sendEditorClaimConfirmedEmail({
      editRequestId,
      editorUserId,
      activeClaims: opts.activeClaims,
      maxActiveClaims: EDITOR_MAX_ACTIVE_CLAIMS,
      // The email's button says "Open the job" — so send it to the jobs page.
      marketplacePath: EDITOR_JOBS_PATH,
    }).catch(() => undefined);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * ⚠️ THE EDITOR-SIDE MESSAGE THAT EXISTED IN NO TRANSPORT.
 *
 * When `sweepAbandonedClaims` (lib/editor/request-sweep.ts) takes an abandoned
 * claim back, it told the CREATOR and re-offered the job to the whole POOL — and
 * said NOTHING to the editor whose job it had just been. From their seat the row
 * silently disappeared from "Your active jobs" between two page loads.
 *
 * Two reasons that is not acceptable, and neither is cosmetic:
 *   1. an editor who is mid-edit and an hour past the deadline keeps working on
 *      something that is no longer theirs;
 *   2. with the 6-job cap now in force, losing a claim CHANGES THEIR CAPACITY.
 *      A slot silently opening (or a job silently vanishing) is exactly the kind
 *      of unexplained state change that makes a limit feel arbitrary.
 *
 * `reclaimStamp` is the delivery deadline that just expired — the same instant
 * the sweep matched on. It is what makes the key unique per claim-and-lose
 * cycle: the same editor may claim, lose, re-claim and lose the same request,
 * and those are two events that must both be delivered.
 */
/**
 * WHY the editor lost the claim — and the pay attached to it.
 *
 * ⚠️ THESE ARE NOT THE SAME EMAIL. "The clock ran out", "the creator chose
 * refund", "the creator chose re-pool" and "you handed it back" all forfeit
 * the same $3.50, and until 2026-08-15 they all read as "your claim expired"
 * with no money in the sentence. An editor who lost pay through no fault of
 * their own (`CLOCK` / `LATE_AUTO_REFUND`) must not read the same words as
 * one who chose to give the job back.
 */
export type EditorClaimReturnedCause =
  | "CLOCK"
  | "CREATOR_REPOOL"
  | "CREATOR_REFUND"
  | "VOLUNTARY"
  | "ADMIN";

export async function notifyEditorClaimReturned(
  editRequestId: string,
  editorUserId: string,
  label: string,
  opts: {
    cancelled: boolean;
    reclaimStamp: number;
    cause?: EditorClaimReturnedCause;
    forfeitedCredits?: string;
  },
): Promise<boolean> {
  const cause = opts.cause ?? "CLOCK";
  const pay = opts.forfeitedCredits ?? editorPayCreditsLabel();
  const forfeit = ` You forfeit $${pay} of pay on this job.`;
  const { title, body } = editorClaimReturnedCopy(label, {
    cancelled: opts.cancelled,
    cause,
    forfeit,
  });
  try {
    const res = await createNotification({
      userId: editorUserId,
      type:
        cause === "VOLUNTARY"
          ? "EDITOR_REQUEST_RELEASED"
          : opts.cancelled
            ? "EDITOR_REQUEST_LAPSED_CANCELLED"
            : "EDITOR_REQUEST_LAPSED_REOPENED",
      title,
      body: truncate(body, 280),
      linkUrl: EDITOR_MARKETPLACE_PATH,
      dedupeKey: `editor-request-lapsed:${editRequestId}:${editorUserId}:${opts.reclaimStamp}`,
      skipEmail: true,
    });
    await sendEditorClaimReturnedEmail({
      editRequestId,
      editorUserId,
      title: label,
      cancelled: opts.cancelled,
      cause,
      forfeitedCredits: pay,
      reclaimStamp: opts.reclaimStamp,
      marketplacePath: EDITOR_MARKETPLACE_PATH,
    }).catch(() => undefined);
    return res.ok;
  } catch {
    return false;
  }
}

function editorClaimReturnedCopy(
  label: string,
  opts: {
    cancelled: boolean;
    cause: EditorClaimReturnedCause;
    forfeit: string;
  },
): { title: string; body: string } {
  switch (opts.cause) {
    case "VOLUNTARY":
      return {
        title: "You handed this job back",
        body: `You released ${label} to the pool.${opts.forfeit} This frees one of your active job slots.`,
      };
    case "CREATOR_REFUND":
      return {
        title: "The creator cancelled this job",
        body: `The creator cancelled ${label} after you missed the deadline.${opts.forfeit} This frees one of your active job slots.`,
      };
    case "CREATOR_REPOOL":
      return {
        title: "The creator sent this job back to the pool",
        body: `The creator re-opened ${label} after you missed the deadline.${opts.forfeit} You can claim it again, but so can anyone else. This frees one of your active job slots.`,
      };
    case "ADMIN":
      return {
        title: "Ripple took this job back",
        body: `Ripple sent ${label} back to the pool after you flagged a revision.${opts.forfeit} You can claim it again, but so can anyone else. This frees one of your active job slots.`,
      };
    case "CLOCK":
      return {
        title: opts.cancelled
          ? "Your claim expired: the job was cancelled"
          : "Your claim expired: the job went back to the pool",
        // ⚠️ "It had already been re-offered once" USED TO BE HERE, AND IT WAS
        // NEVER TRUE — editing-assignment-05. This sentence is only ever
        // reached from `sweepAbandonedClaims`, and that sweep does not re-offer
        // anything: `returnedToPool` is a hard-coded 0 and has been since
        // 2026-08-15, when re-pooling a late job became the CREATOR's choice
        // (`repoolLateEditRequest`). So the editor was told a re-offer had
        // happened on a request whose `reclaimCount` was 0 and which nobody had
        // ever seen but them. What actually happened is the grace period after
        // the deadline ran out with no delivery and no creator decision.
        body: opts.cancelled
          ? `The delivery window on ${label} ran out, and the creator did not ask for it to be re-opened, so it was cancelled and they were refunded.${opts.forfeit} This frees one of your active job slots.`
          : `The delivery window on ${label} ran out, so it is back in the pool for another editor.${opts.forfeit} You can claim it again, but so can anyone else. This frees one of your active job slots.`,
      };
    default: {
      const _exhaustive: never = opts.cause;
      return _exhaustive;
    }
  }
}

/**
 * "THE CREATOR ASKED FOR CHANGES" — the remake alert (owner, 2026-08-14:
 * *"revisions dont cost money for editors so yes unlimited free revisions"*).
 *
 * ⚠️ THE `emailOnNewJobs` OPT-OUT DOES NOT APPLY HERE, AND MUST NOT BE ADDED.
 * That flag gates exactly one sender — `sendEditorJobAvailableEmail`, the
 * fan-out advertising work nobody has taken yet. This is a 1:1 message about a
 * job the recipient ALREADY HOLDS and whose clock is running again, which puts
 * it in the same class as `notifyEditorClaimConfirmed` and
 * `notifyEditorClaimReturned`. Neither of those consults the flag, and gating
 * this one on it would let an editor opt out of learning that their delivered
 * work was rejected.
 *
 * `revisionNumber` is what makes the dedupe key unique per round. There is no
 * cap on rounds, so "the creator asked for changes" is an event that can
 * legitimately recur on the same request indefinitely; keying on the request
 * alone would deliver round 2 and silently swallow every round after it.
 *
 * A null `editorUserId` is a real state (the row's editor account was deleted —
 * `EditRequest.editor` is SetNull), and it is a no-op rather than a failure:
 * there is nobody to tell, and the revision is still recorded.
 */
export async function notifyEditorRevisionRequested(
  editRequestId: string,
  editorUserId: string | null,
  opts: {
    revisionNumber: number;
    note: string;
    deliveryDeadlineAt: Date | null;
  },
): Promise<boolean> {
  if (!editorUserId) return false;
  try {
    const row = await prisma.editRequest.findUnique({
      where: { id: editRequestId },
      select: {
        title: true,
        caption: true,
        creatorUserId: true,
        creator: { select: { name: true } },
      },
    });
    if (!row) return false;
    const label = row.title || row.caption || "an edit request";
    const res = await createNotification({
      userId: editorUserId,
      type: "EDITOR_REVISION_REQUESTED",
      title: "Changes requested on your cut",
      // The creator's own words, so the editor can act without opening
      // anything. Truncated for the inbox row; the email carries it in full.
      body: truncate(`${label}: ${opts.note}`, 200),
      // Back on their plate, so back to /editor/jobs — see the constant.
      linkUrl: EDITOR_JOBS_PATH,
      dedupeKey: `editor-revision-requested:${editRequestId}:${opts.revisionNumber}`,
      skipEmail: true,
    });
    // The in-app notification above is EDITOR-directed and always fires. Only
    // the email is skipped when the creator is gone: its `creatorUserId` is the
    // cost-attribution owner of the send, and there is no owner to bill a
    // detached request to. Unreachable in practice — requesting a revision
    // needs a live creator session — but this is the arm that would silently
    // attribute a send to a null user if it ever became reachable.
    if (!row.creatorUserId) return res.ok;
    await sendEditorRevisionRequestedEmail({
      editRequestId,
      editorUserId,
      creatorUserId: row.creatorUserId,
      creatorName: row.creator?.name ?? null,
      title: label,
      revisionNumber: opts.revisionNumber,
      note: opts.note,
      deliveryDeadlineAt: opts.deliveryDeadlineAt,
      // The email's button says "Open the job" — so send it to the jobs page.
      marketplacePath: EDITOR_JOBS_PATH,
    }).catch(() => undefined);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * "AN EDITOR PICKED UP YOUR REQUEST" — the creator's half of the claim, and the
 * gap the owner's *"implement notifications for each step"* names.
 *
 * Between paying 4 credits and receiving a cut, a creator could wait the full
 * 24h claim window plus the full delivery window with NO signal at all —
 * during which a working marketplace and a broken one look identical. The one
 * fact that resolves it is "somebody took it, and here is when it is due", so
 * that is what this says, in both transports.
 */
export async function notifyCreatorRequestClaimed(
  editRequestId: string,
): Promise<boolean> {
  try {
    const row = await prisma.editRequest.findUnique({
      where: { id: editRequestId },
      select: {
        creatorUserId: true,
        title: true,
        caption: true,
        scheduledPostId: true,
        deliveryDeadlineAt: true,
      },
    });
    // No creator means they deleted their account and the request detached.
    // There is nobody to tell, so this is a clean "not sent", not an error.
    if (!row?.creatorUserId) return false;
    const label = row.title || row.caption || "your edit request";
    const due = row.deliveryDeadlineAt
      ? ` They have until ${formatDeadline(row.deliveryDeadlineAt)} to deliver.`
      : "";
    const linkUrl = creatorEditRequestLink(row.scheduledPostId, editRequestId);
    const res = await createNotification({
      userId: row.creatorUserId,
      type: "EDIT_REQUEST_CLAIMED",
      title: "An editor picked up your request",
      body: truncate(`${label} is being edited now.${due}`, 200),
      linkUrl,
      // A request can be claimed, returned to the pool, and claimed again. The
      // delivery deadline is reset on every fresh claim, so it is what keeps
      // the second claim from being deduped away as a repeat of the first.
      dedupeKey: `edit-request-claimed:${editRequestId}:${row.deliveryDeadlineAt?.getTime() ?? 0}`,
      skipEmail: true,
    });
    await sendCreatorRequestClaimedEmail({ editRequestId, linkPath: linkUrl }).catch(
      () => undefined,
    );
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Q12.4's creator half — "notified... when the editing is done."
 *
 * This did not exist anywhere in the repo before the marketplace: every
 * `EDITOR_*` notification type was editor-directed and the ULTRA pool's submit
 * path sent nothing at all.
 */
export async function notifyCreatorRequestDelivered(
  editRequestId: string,
): Promise<boolean> {
  try {
    const row = await prisma.editRequest.findUnique({
      where: { id: editRequestId },
      select: {
        creatorUserId: true,
        title: true,
        caption: true,
        // The planner row this request was raised from — what turns this
        // notification into a link that opens the thing it is about.
        scheduledPostId: true,
        // ⚠️ WHICH ROUND THIS IS — see the dedupe key below.
        _count: { select: { revisions: true } },
      },
    });
    // Detached request — the creator is gone, so there is nobody to notify.
    if (!row?.creatorUserId) return false;
    const res = await createNotification({
      userId: row.creatorUserId,
      type: "EDIT_REQUEST_DELIVERED",
      title: "Your edited video is ready",
      body: truncate(
        row.title || row.caption || "Your edit request has been delivered.",
        140,
      ),
      linkUrl: creatorEditRequestLink(row.scheduledPostId, editRequestId),
      // ⚠️ PER (REQUEST, REVISION ROUND), NOT PER REQUEST. Delivery is NOT
      // terminal on this rail: revisions are unlimited and free (owner,
      // 2026-08-14 — quoted at prisma/schema.prisma) and the flow is deliver →
      // the creator asks for a change → the SAME editor delivers again, with
      // `deliverEditRequest` calling this on every delivery.
      // `Notification.dedupeKey` is globally `@unique`, so a request-scoped key
      // swallowed the second and every later delivery — silence on the one
      // transition the creator is actively waiting for. The revision COUNT is
      // the round number: it is incremented by the same transaction that flips
      // the request back to CLAIMED, so it has already moved by the time the
      // re-delivery reaches here. The sibling named rail keys its delivery the
      // same way (`editor-delivery:<post>:<revisionCount>`), and the e-mail key
      // in ./request-emails.ts moves with this one — the two must agree about
      // how many times this happened.
      dedupeKey: `edit-request-delivered:${editRequestId}:${row._count?.revisions ?? 0}`,
      skipEmail: true,
    });
    // The email the owner named explicitly: "is there notifications for editing
    // job finished for the creator to their email".
    await sendCreatorRequestDeliveredEmail({
      editRequestId,
      linkPath: creatorEditRequestLink(row.scheduledPostId, editRequestId),
    }).catch(() => undefined);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Q14's other creator half — owner decision 2026-08-03: "the creator must be
 * TOLD it was re-added to the pool." An abandoned claim's FIRST timeout
 * strike (`sweepAbandonedClaims`'s not-out-of-chances branch,
 * lib/editor/request-sweep.ts) returns the request to AVAILABLE and re-offers
 * it to editors via `notifyEditorsRequestAvailable` — but until this, the
 * creator whose job silently went back to the pool heard nothing at all. No
 * credits move here (nothing was cancelled — Q14's OTHER creator message,
 * `notifyCreatorRequestCancelled`, owns that); this is purely informational.
 */
/**
 * WHY the job went back to the pool, from the CREATOR's seat.
 *
 * ⚠️ FOUR EVENTS, NOT ONE — editing-assignment-02. Until this existed there was
 * ONE body for every caller and it said *"The editor who claimed X didn't
 * deliver in time, so it's been reopened"*. That sentence is FALSE on three of
 * the four paths: an editor who hands a job back twenty seconds after claiming
 * it has missed nothing, an admin re-pooling an escalation is not a missed
 * deadline either, and a creator who re-opened the job themselves is being told
 * about their own decision as though it were news about the editor. A message
 * that misdescribes why something happened is worse than no message.
 */
export type CreatorReturnedToPoolCause =
  /** The editor handed it back with a reason (`releaseEditRequestByEditor`). */
  | "EDITOR_RELEASE"
  /** An admin re-pooled an escalation (`repoolAdminEditEscalation`). */
  | "ADMIN_REPOOL"
  /** The creator chose re-pool over a refund (`repoolLateEditRequest`). */
  | "CREATOR_REPOOL"
  /** A missed delivery deadline put it back. The historical default. */
  | "DEADLINE";

function creatorReturnedToPoolBody(
  label: string,
  cause: CreatorReturnedToPoolCause,
): string {
  switch (cause) {
    case "EDITOR_RELEASE":
      return `The editor who had ${label} handed it back, so it's been reopened for another editor to pick up.`;
    case "ADMIN_REPOOL":
      return `Ripple reopened ${label} for another editor to pick up.`;
    case "CREATOR_REPOOL":
      return `You reopened ${label} for another editor to pick up.`;
    case "DEADLINE":
      return `The editor who claimed ${label} didn't deliver in time, so it's been reopened for another editor to pick up.`;
    default: {
      const _exhaustive: never = cause;
      return _exhaustive;
    }
  }
}

export async function notifyCreatorRequestReturnedToPool(
  editRequestId: string,
  creatorUserId: string,
  opts: {
    cause?: CreatorReturnedToPoolCause;
    /**
     * What makes this RETURN distinct from the last one — editing-assignment-03.
     *
     * ⚠️ `reclaimCount` ALONE IS NOT ENOUGH, and the module used to think it
     * was. That column only moves when the ABANDON SWEEP re-offers a job, and
     * the sweep stopped re-offering in 2026-08-15; a voluntary release and an
     * admin repool deliberately leave it where it is
     * (`releaseEditRequestByEditor`'s own docblock says so and gives the
     * reason). So every return on one request derived the SAME key
     * `…:<id>:0`, `Notification.dedupeKey` is globally `@unique`, and the
     * SECOND return — after an admin repool, say, when the next editor also
     * hands it back — wrote no notification and no outbox row at all. This
     * function's docblock already named that exact failure as the bug it had
     * fixed; it had fixed only the sweep's half of it.
     *
     * The caller passes what distinguishes ITS event, the same way
     * `notifyEditorClaimReturned` takes `reclaimStamp`: the actor plus the
     * moment. Omitted keeps the historical key byte-for-byte.
     */
    actorUserId?: string | null;
    eventStamp?: number;
  } = {},
): Promise<boolean> {
  try {
    const row = await prisma.editRequest.findUnique({
      where: { id: editRequestId },
      // ⚠️ `reclaimCount` IS PART OF THE DEDUPE KEY NOW — see below.
      select: {
        title: true,
        caption: true,
        scheduledPostId: true,
        reclaimCount: true,
        creditsCharged: true,
      },
    });
    if (!row) return false;
    const label = row.title || row.caption || "your edit request";
    const res = await createNotification({
      userId: creatorUserId,
      type: "EDIT_REQUEST_RETURNED_TO_POOL",
      title: "Your edit request is back in the pool",
      body: truncate(
        creatorReturnedToPoolBody(label, opts.cause ?? "DEADLINE"),
        200,
      ),
      linkUrl: creatorEditRequestLink(row.scheduledPostId, editRequestId),
      // ⚠️ PER (REQUEST, RECLAIM ATTEMPT) — AND IT HAD TO BECOME SO ON 2026-08-15.
      //
      // This key used to be request-scoped, and the justification was that "Q14
      // caps this at ONE reclaim (EDIT_REQUEST_MAX_RECLAIMS = 1) before a
      // request is cancelled outright, so a request-scoped key can never
      // collide across two distinct return-to-pool events for the same row."
      //
      // THAT CAP IS GONE. Re-pooling a late job is now the CREATOR's choice
      // (`repoolLateEditRequest`) and is deliberately uncapped — they may hand
      // one job to a third editor. With the old key the SECOND "your job is
      // back in the pool" would have been deduped into silence, and the creator
      // would be told nothing about a decision they had just made. The old
      // comment named this exact fix as the alternative; it is now the design.
      // ⚠️ AND THE EVENT DISCRIMINATOR — editing-assignment-03. See `opts`.
      dedupeKey: [
        "edit-request-returned-to-pool",
        editRequestId,
        row.reclaimCount,
        ...(opts.eventStamp !== undefined || opts.actorUserId
          ? [opts.cause ?? "DEADLINE", opts.actorUserId ?? "-", opts.eventStamp ?? 0]
          : []),
      ].join(":"),
      skipEmail: true,
    });
    await sendCreatorRequestReturnedEmail({
      editRequestId,
      creatorUserId,
      title: label,
      linkPath: creatorEditRequestLink(row.scheduledPostId, editRequestId),
      reclaimCount: row.reclaimCount,
      creditsCharged: row.creditsCharged,
    }).catch(() => undefined);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Q14 — the request was cancelled and the credits went back.
 *
 * ⚠️ THE THREE OUTCOMES GET DIFFERENT COPY. "Nobody claimed it", "an editor
 * took it and never delivered" and "you withdrew it yourself" are different
 * events with different implications for whether the creator should try again,
 * and collapsing them into one message is the same mistake the UI is required
 * not to make.
 *
 * ⚠️ `CREATOR` IS THE 2026-08-15 ADDITION AND IT CLOSES A SILENT REFUND.
 * `cancelEditRequestByCreator` refunded 4 credits and notified NOBODY — the one
 * refunding path in this module that reached no transport at all. It gets its
 * own cause rather than borrowing `CLAIM_TIMEOUT` because the borrowed copy
 * ("no editor picked this up in time") is simply false about a job the creator
 * pulled back themselves, and a message that misdescribes why money moved is
 * worse than the silence it replaces.
 */
export async function notifyCreatorRequestCancelled(
  editRequestId: string,
  creatorUserId: string,
  refundedCredits: number,
  cause: CreatorRequestCancelledCause = "CLAIM_TIMEOUT",
): Promise<boolean> {
  const refundClause =
    refundedCredits > 0
      ? ` ${refundedCredits} credit${refundedCredits === 1 ? "" : "s"} went back to your balance.`
      : "";
  const body =
    cause === "CREATOR"
      ? `You withdrew this request before any editor claimed it.${refundClause}`
      : cause === "DELIVERY_TIMEOUT"
        ? `The editor who claimed this didn't deliver in time, so it was cancelled.${refundClause}`
        : `No editor picked this up in time, so it was cancelled.${refundClause}`;

  try {
    // ONE point read, for the deep link only. Deliberately NOT a new parameter:
    // a caller that forgets to pass the planner row degrades the link silently
    // (it still resolves, just to the planner instead of the row), and a
    // silently-worse link is exactly the class of defect this whole change is
    // fixing. `creatorUserId` still arrives as an argument — the sweep already
    // holds it and the notification must go out even if this read comes back
    // empty, so the fallback is the planner.
    const row = await prisma.editRequest.findUnique({
      where: { id: editRequestId },
      // `title`/`caption` ride along for the EMAIL's subject line. They are NOT
      // used by the in-app body, which deliberately keeps its two-cause copy
      // label-free — adding a title there would change an assertion the Q14
      // tests make about the two outcomes reading differently.
      select: { scheduledPostId: true, title: true, caption: true },
    });
    const res = await createNotification({
      userId: creatorUserId,
      type: "EDIT_REQUEST_CANCELLED",
      title:
        cause === "CREATOR"
          ? refundedCredits > 0
            ? "Edit request withdrawn, and refunded"
            : "Edit request withdrawn"
          : cause === "DELIVERY_TIMEOUT"
            ? "Edit request cancelled: editor didn't deliver"
            : "Edit request cancelled: nobody claimed it",
      body,
      linkUrl: creatorEditRequestLink(row?.scheduledPostId, row ? editRequestId : null),
      dedupeKey: `edit-request-cancelled:${editRequestId}`,
      skipEmail: true,
    });
    await sendCreatorRequestCancelledEmail({
      editRequestId,
      creatorUserId,
      // The point read above is link-only and may legitimately come back empty
      // (the row can be gone by the time the sweep notifies); the template's own
      // fallback label covers it rather than this inventing one.
      title: row?.title || row?.caption || null,
      refundedCredits,
      cause,
      linkPath: creatorEditRequestLink(row?.scheduledPostId, row ? editRequestId : null),
    }).catch(() => undefined);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * ═══ THE AUTO-EDIT PUBLISH HOLD — "your post did not go out, and here is why"
 *
 * Owner, 2026-08-04: a post whose auto-edit gates are unmet must STOP at its
 * scheduled time. The other half of that instruction is this function, and it
 * is not optional: a post that silently fails to publish is indistinguishable
 * from a post that vanished, and the creator's next move (re-upload? complain?
 * post it manually?) depends entirely on WHICH step is blocking.
 *
 * ⚠️ THE DEDUPE KEY CARRIES THE GATE, AND THAT IS THE WHOLE DESIGN. The hold is
 * re-evaluated on every sweep tick, so a per-post key would tell the creator
 * once and then go quiet forever — including when the situation CHANGES ("the
 * editor delivered, now it's waiting on approval"), which is exactly the moment
 * they need a new message. Keying on (post, gate) means:
 *   • the SAME unmet gate is announced exactly once, however many ticks pass;
 *   • a DIFFERENT unmet gate is a new, genuinely informative message.
 * There are three gates, so this is bounded at three messages per post for the
 * entire hold, plus one when it clears.
 *
 * Best-effort and non-throwing, like every function in this module: a
 * notification failure must never be able to change what the publish pipeline
 * does.
 */
export async function notifyCreatorPostHeldByEditGate(
  scheduledPostId: string,
  creatorUserId: string,
  gate: EditGateId,
): Promise<boolean> {
  try {
    const res = await createNotification({
      userId: creatorUserId,
      type: "POST_HELD_EDIT_GATE",
      title: `Post on hold: ${EDIT_GATE_LABEL[gate].toLowerCase()}`,
      body: truncate(EDIT_GATE_EXPLANATION[gate], 200),
      linkUrl: `${CREATOR_POST_PATH_PREFIX}${scheduledPostId}`,
      dedupeKey: `post-held-edit-gate:${scheduledPostId}:${gate}`,
      skipEmail: true,
    });
    await sendCreatorPostHeldEmail({
      scheduledPostId,
      creatorUserId,
      gate,
      gateLabel: EDIT_GATE_LABEL[gate],
      gateExplanation: EDIT_GATE_EXPLANATION[gate],
      linkPath: `${CREATOR_POST_PATH_PREFIX}${scheduledPostId}`,
    }).catch(() => undefined);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * ═══ THE RIPPLE-POOL PUBLISH HOLD — the same promise, on the other rail ════
 *
 * editing-assignment-14. A planner row sent to the Ripple pool is held from
 * publishing while the paid job is AVAILABLE or CLAIMED (reason 3 in
 * lib/posts/editor-hold.ts). The owner's rule for a hold does not care which
 * rail produced it: a hold nobody is told about is indistinguishable from the
 * post disappearing, so this is the pool rail's half of that instruction.
 *
 * ⚠️ THE TYPE IS REUSED, DELIBERATELY. `POST_HELD_EDIT_GATE` appears in exactly
 * one place in production code (the sibling above) — `Notification.type` is a
 * free-form String column with no enum and no UI switch, and no registry maps
 * it — so reusing it needs no migration and renders identically in the inbox.
 *
 * ⚠️ THE DEDUPE KEY IS PER-JOB, NOT PER-STATUS AND NOT PER-POST.
 *
 * NOT per-status, and that half is the opposite of the gate sibling on purpose:
 * the gate key carries the gate because the three gates have three DIFFERENT
 * sentences, so a change of gate is genuinely new information. AVAILABLE and
 * CLAIMED share ONE sentence — the creator's next move is the same in both — so
 * a second message on the status change would say nothing new.
 *
 * NOT per-post either, and the first draft's per-post key was a real defect
 * (2026-09-05 review). `createNotification` dedupes PERMANENTLY (a P2002 on the
 * unique `dedupeKey`, lib/notification-service.ts) and the outbox collapses on
 * `messageKey`, while `app/api/posts/[id]/route.ts` carries `spentAttempts`
 * precisely so a creator whose pool job was cancelled or timed out can send the
 * SAME row again. On that second send the post was held again and the creator
 * got NOTHING — no inbox message, no email, only a WARN PostLog. The owner's
 * rule ("a hold nobody is told about is indistinguishable from the post
 * disappearing") was broken for every hold after the first.
 * `edit-request-returned-to-pool:${id}:${reclaimCount}` above already carries
 * an id for the identical reason.
 *
 * `editRequestId` is nullable only because {@link openPaidEditRequestId} is
 * total; a null falls back to the per-post key, which is the pre-existing
 * behaviour and still better than silence.
 *
 * The title is a LITERAL constant, not `label.toLowerCase()`: lower-casing this
 * label would print "waiting on ripple editors" and lower-case the brand name.
 * The EMAIL had exactly that bug — `buildCreatorPostHeldEmail` lower-cased the
 * whole label — fixed at the template (lib/email/editor-marketplace.ts).
 *
 * Best-effort and non-throwing, like every function in this module.
 */
export async function notifyCreatorPostHeldByOpenEditRequest(
  scheduledPostId: string,
  creatorUserId: string,
  editRequestId: string | null = null,
): Promise<boolean> {
  // ONE suffix, both channels: the inbox dedupe key and the outbox message key
  // must partition the same way or the creator gets the email and not the
  // in-app message (or the reverse) on their second hold.
  const jobSuffix = editRequestId ? `:${editRequestId}` : "";
  try {
    const res = await createNotification({
      userId: creatorUserId,
      type: "POST_HELD_EDIT_GATE",
      title: EDITOR_HOLD_OPEN_REQUEST_TITLE,
      body: truncate(EDITOR_HOLD_OPEN_REQUEST_EXPLANATION, 200),
      linkUrl: `${CREATOR_POST_PATH_PREFIX}${scheduledPostId}`,
      dedupeKey: `post-held-open-edit-request:${scheduledPostId}${jobSuffix}`,
      skipEmail: true,
    });
    await sendCreatorPostHeldEmail({
      scheduledPostId,
      creatorUserId,
      gate: `OPEN_EDIT_REQUEST${jobSuffix}`,
      gateLabel: EDITOR_HOLD_OPEN_REQUEST_LABEL,
      gateExplanation: EDITOR_HOLD_OPEN_REQUEST_EXPLANATION,
      linkPath: `${CREATOR_POST_PATH_PREFIX}${scheduledPostId}`,
    }).catch(() => undefined);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Owner, verbatim: *"once both gates clear the user should be asked to
 * reschedule post."*
 *
 * The deliberate NON-action that makes this necessary: when the gates clear on
 * a post whose time has already passed, nothing auto-publishes it. Posting a
 * "9am" video at 4pm is its own harm, so the pipeline stops and the DECISION
 * goes back to the creator. That handover only works if they are told it is
 * theirs to make — otherwise "we deliberately did not publish" and "we lost
 * your post" look identical from the outside.
 *
 * Per-POST dedupe (not per-gate): there is exactly one such moment per post.
 */
export async function notifyCreatorPostNeedsReschedule(
  scheduledPostId: string,
  creatorUserId: string,
): Promise<boolean> {
  try {
    const res = await createNotification({
      userId: creatorUserId,
      type: "POST_NEEDS_RESCHEDULE",
      title: "Your edited post needs a new time",
      body: truncate(EDIT_GATE_RESCHEDULE_EXPLANATION, 200),
      linkUrl: `${CREATOR_POST_PATH_PREFIX}${scheduledPostId}`,
      dedupeKey: `post-needs-reschedule:${scheduledPostId}`,
      skipEmail: true,
    });
    await sendCreatorPostRescheduleEmail({
      scheduledPostId,
      creatorUserId,
      explanation: EDIT_GATE_RESCHEDULE_EXPLANATION,
      linkPath: `${CREATOR_POST_PATH_PREFIX}${scheduledPostId}`,
    }).catch(() => undefined);
    return res.ok;
  } catch {
    return false;
  }
}

function truncate(value: string, max: number): string {
  const s = value.trim();
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function formatDeadline(d: Date): string {
  try {
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  } catch {
    return d.toISOString().slice(0, 10);
  }
}
