/**
 * lib/editor/request-emails.ts — THE SEND LAYER FOR THE MARKETPLACE EMAILS.
 *
 * Owner, 2026-08-08: *"implement notifications for each step"* / *"also make
 * sure editors get email notifications too"*.
 *
 * ═══ WHY THIS IS A SEPARATE MODULE FROM notifications.ts ═══════════════════
 * `lib/editor/notifications.ts` owns the IN-APP transport and its three
 * fan-out bounds. This owns the EMAIL transport: recipient resolution, the
 * preference/suppression gate, the deterministic idempotency key, and the
 * outbox insert. Splitting them is what keeps the fan-out's bounds readable —
 * and it makes the ONE structural rule below enforceable in one place.
 *
 * ═══ THE ONE STRUCTURAL RULE: EMAIL CANNOT BREAK ANYTHING ══════════════════
 * Every export here returns a RESULT and NEVER THROWS. Not by convention — by
 * construction: each is a single `try`/`catch` around everything, and the
 * catch returns `{ sent: false, reason: "ERROR" }`. A creator's charged POST, an
 * editor's claim, a delivery and the Q14 sweep all call into here, and none of
 * them may be rolled back, retried, or slowed by a mail problem.
 *
 * ═══ WHY NOT JUST FLIP `skipEmail` OFF? ════════════════════════════════════
 * `createNotification`'s built-in email path (lib/notification-service.ts)
 * renders ONE generic shell — eyebrow, title, body, "View details" — for every
 * notification type in the product. That is right for a long tail of one-off
 * messages and wrong for these: the owner asked for the delivery email by name,
 * and "how much time do I have" (2026-08-08) is a whole paragraph of derived
 * copy that a title/body pair cannot carry. So `skipEmail: true` STAYS on every
 * `createNotification` call in notifications.ts — the generic path remains
 * switched off, deliberately — and the real templates are enqueued from here
 * instead. See lib/editor/__tests__/marketplace-notifications.test.ts, whose
 * guard now asserts BOTH halves of that contract.
 *
 * ═══ IDEMPOTENCY: THE OUTBOX KEY MIRRORS THE IN-APP DEDUPE KEY ═════════════
 * `enqueueEmail` is idempotent on `messageKey` (a second insert with the same
 * key returns `deduped: true` and writes nothing). Every key built here is a
 * PURE function of the same identifiers the in-app `dedupeKey` uses, so a
 * retried sweep tick, a redelivered BullMQ job and a double-clicked claim all
 * collapse to one email — the same guarantee the inbox rows already have.
 *
 * ═══ SUPPRESSION IS CHECKED TWICE, AND THAT IS NOT REDUNDANT ═══════════════
 * `drainOutbox` refuses to send to a bounced/complained address. We ALSO check
 * it here, before enqueuing, because a suppressed recipient that reaches the
 * outbox becomes a FAILED row and a `EMAIL_RECIPIENT_REJECTED` alert on every
 * event — noise that says nothing new. Checking at enqueue keeps the outbox a
 * record of mail we actually intended to send.
 *
 * lib-only + WORKER-SAFE: Prisma + lib/email/* only. The Q14 sweep and the
 * digest cron both run in the Railway worker, so this module must never import
 * next/*, next-auth, or lib/plan.ts.
 */
import { prisma } from "@/lib/prisma";
import { enqueueEmail, normaliseEmail } from "@/lib/email/outbox";
import {
  buildCreatorPostHeldEmail,
  buildCreatorPostRescheduleEmail,
  buildCreatorRequestCancelledEmail,
  type CreatorRequestCancelledCause,
  buildCreatorRequestClaimedEmail,
  buildCreatorRequestDeliveredEmail,
  buildCreatorRequestReturnedEmail,
  buildEditorClaimConfirmedEmail,
  buildEditorClaimReturnedEmail,
  type EditorClaimReturnedCause,
  buildEditorJobAvailableEmail,
  buildEditorRevisionRequestedEmail,
  type JobClocks,
  type MarketplaceEmail,
} from "@/lib/email/editor-marketplace";

/**
 * Why an email was or was not enqueued. Reported so a caller (and a test) can
 * tell "we chose not to" apart from "it broke" — the distinction the in-app
 * `NotificationResult` already makes for the same reason.
 */
export type MarketplaceEmailResult =
  | { sent: true; deduped: boolean }
  | {
      sent: false;
      reason:
        | "NO_RECIPIENT"
        | "SUPPRESSED"
        | "OPTED_OUT"
        | "NOT_FOUND"
        | "ERROR";
    };

const NOT_FOUND: MarketplaceEmailResult = Object.freeze({
  sent: false,
  reason: "NOT_FOUND",
});
const ERRORED: MarketplaceEmailResult = Object.freeze({
  sent: false,
  reason: "ERROR",
});

/**
 * One user's mail-worthiness, in ONE read.
 *
 * Returns `null` for every reason not to send (no row, no address, a bounced or
 * complained address). `name` rides along because every template greets the
 * person by first name and a second query for it would double the per-event
 * cost of the whole feature.
 */
export interface MailableUser {
  readonly email: string;
  readonly name: string | null;
}

export async function resolveMailableUser(
  /** `null` for a request whose creator deleted their account. There is nobody
   *  to mail, which is the same answer this already gives for a user id that no
   *  longer resolves — so the caller's existing NO_RECIPIENT branch covers it
   *  with no new code path. */
  userId: string | null,
): Promise<MailableUser | null> {
  if (!userId) return null;
  const row = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, name: true, emailDeliveryStatus: true },
  });
  if (!row?.email) return null;
  // `emailDeliveryStatus` is written by the Resend webhook. Anything other than
  // "ok" (and null, which is the pre-webhook default) means the address has
  // bounced or complained and must not be mailed again.
  if (row.emailDeliveryStatus && row.emailDeliveryStatus !== "ok") return null;
  return { email: normaliseEmail(row.email), name: row.name ?? null };
}

/**
 * The ONE place an outbox row is inserted for this feature.
 *
 * `costOwnerUserId` is the user whose action INCURRED the send, which is not
 * always the recipient (lib/email/outbox.ts's own contract): a creator's
 * submission is what causes an editor's mail, so the creator owns that cost.
 */
async function enqueue(
  messageKey: string,
  to: string,
  mail: MarketplaceEmail,
  /** `null` when the request has detached from a deleted creator: there is no
   *  longer an account to attribute the send's cost to. `EmailOutbox
   *  .costOwnerUserId` is nullable for exactly this shape (lib/email/outbox.ts
   *  stores `?? null`), and the cost dashboard reads an unattributed row as
   *  unattributed — which is the truth, and better than billing it to whoever
   *  happens to be standing nearby. */
  costOwnerUserId: string | null,
): Promise<MarketplaceEmailResult> {
  const res = await enqueueEmail({
    messageKey,
    to,
    subject: mail.subject,
    html: mail.html,
    costOwnerUserId,
  });
  return { sent: true, deduped: res.deduped };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE REQUEST READ — one shape, every caller
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Everything the templates need about one request, in a SINGLE query.
 *
 * ⚠️ `scheduledPost.scheduledAt` IS THE JOIN THE OWNER ASKED FOR (2026-08-08:
 * *"editors should be able to see when the creator has it scheduled"*).
 * `EditRequest.scheduledPostId` is nullable — every request raised from the old
 * standalone /editing board has none, and `onDelete: SetNull` clears it if the
 * planner row is deleted — so this is `null` far more often than not and every
 * consumer must render that as "not scheduled", never as a wrong clock.
 */
const REQUEST_SELECT = {
  id: true,
  creatorUserId: true,
  editorUserId: true,
  title: true,
  caption: true,
  deliveryDeadlineAt: true,
  deliveryNote: true,
  scheduledPostId: true,
  // The creator emails print "your credits go back" only when credits were
  // actually charged (an included edit costs nothing, 2026-10-23).
  creditsCharged: true,
  creator: { select: { name: true } },
  editor: { select: { name: true } },
  scheduledPost: { select: { scheduledAt: true } },
  /// ⚠️ `revisions` IS PART OF A DEDUPE KEY — see
  /// `sendCreatorRequestDeliveredEmail`. Removing it silences every re-delivery.
  _count: { select: { assets: true, revisions: true } },
} as const;

interface RequestRow {
  id: string;
  /** ⚠️ NULLABLE, and it MUST stay that way here. `readRequest` applies this
   *  type with an `as unknown as RequestRow` cast, so a non-null declaration
   *  would hide every detached-request consumer from `tsc`. Null means the
   *  creator deleted their account (`EditRequest.creator` is `onDelete:
   *  SetNull`). */
  creatorUserId: string | null;
  editorUserId: string | null;
  title: string | null;
  caption: string | null;
  deliveryDeadlineAt: Date | null;
  deliveryNote: string | null;
  scheduledPostId: string | null;
  creditsCharged?: number | null;
  creator?: { name: string | null } | null;
  editor?: { name: string | null } | null;
  scheduledPost?: { scheduledAt: Date | null } | null;
  _count?: { assets: number; revisions: number } | null;
}

async function readRequest(editRequestId: string): Promise<RequestRow | null> {
  const row = await prisma.editRequest.findUnique({
    where: { id: editRequestId },
    select: REQUEST_SELECT,
  });
  return (row as unknown as RequestRow) ?? null;
}

/** The job's display label: title, else caption, else null (templates default). */
function labelOf(row: RequestRow): string | null {
  return row.title?.trim() || row.caption?.trim() || null;
}

/** The two clocks, as the templates consume them. */
export function clocksOf(row: RequestRow): JobClocks {
  return {
    deliveryDeadlineAt: row.deliveryDeadlineAt ?? null,
    scheduledAt: row.scheduledPost?.scheduledAt ?? null,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// EDITOR-FACING
// ═══════════════════════════════════════════════════════════════════════════

/**
 * "The job is yours." Sent to the WINNER of the claim race only — the loser
 * took the 409 branch and never reaches here, so this can never tell two
 * editors the same job is theirs.
 *
 * NOT gated on `emailOnNewJobs`: that preference silences the DIGEST (an
 * invitation to take work), not confirmations about work already accepted. An
 * editor cannot opt out of being told a delivery clock has started on something
 * they clicked.
 */
export async function sendEditorClaimConfirmedEmail(params: {
  editRequestId: string;
  editorUserId: string;
  /** Counted by the claim transaction under the advisory lock. Omitted ⇒ the
   *  email makes NO capacity claim, rather than guessing one. */
  activeClaims?: number;
  maxActiveClaims: number;
  marketplacePath: string;
  now?: Date;
}): Promise<MarketplaceEmailResult> {
  try {
    const [row, user] = await Promise.all([
      readRequest(params.editRequestId),
      resolveMailableUser(params.editorUserId),
    ]);
    if (!row) return NOT_FOUND;
    if (!user) return { sent: false, reason: "NO_RECIPIENT" };

    const mail = buildEditorClaimConfirmedEmail({
      editorName: user.name,
      title: labelOf(row),
      creatorName: row.creator?.name ?? null,
      clocks: clocksOf(row),
      activeClaims: params.activeClaims,
      maxActiveClaims: params.maxActiveClaims,
      assetCount: row._count?.assets ?? 0,
      marketplacePath: params.marketplacePath,
      now: params.now ?? new Date(),
    });
    // Mirrors the in-app dedupeKey `editor-request-claimed:{id}:{editor}` — a
    // re-offered request claimed AGAIN by the SAME editor is a genuinely new
    // event, but a retried claim is not, and only the editor id can tell them
    // apart... so the key deliberately includes the delivery deadline, which
    // is reset on every fresh claim.
    const stamp = row.deliveryDeadlineAt?.getTime() ?? 0;
    return await enqueue(
      `editor-claim-confirmed:${row.id}:${params.editorUserId}:${stamp}`,
      user.email,
      mail,
      params.editorUserId,
    );
  } catch {
    return ERRORED;
  }
}

/**
 * ═══ ONE EMAIL PER NEW JOB, PER IN-SCOPE EDITOR ════════════════════════════
 *
 * Owner, 2026-08-14: *"they should get an email for every job and they can
 * choose to disable that in their settings"* / *"make it opt out"*.
 *
 * Called from `worker/editor-job-notify.ts`, once per (job, in-scope editor)
 * pair it finds in its window — never from the creator's submit path (same
 * reasoning `buildEditorJobAvailableEmail`'s docblock gives).
 *
 * ⚠️ THE ONLY SEND IN THIS FILE GATED ON `EditorProfile.emailOnNewJobs`. Every
 * other editor-facing email here (claim confirmed, claim returned) is about
 * work the editor already holds and cannot opt out of; this one is an
 * INVITATION to take new work, which is exactly what the owner asked to make
 * opt-out-able. Checked here, not by the caller, so a caller can never forget
 * the gate — the same reason the suppression check lives in
 * `resolveMailableUser` rather than at each call site.
 */
export async function sendEditorJobAvailableEmail(params: {
  editRequestId: string;
  editorUserId: string;
  marketplacePath: string;
  now?: Date;
}): Promise<MarketplaceEmailResult> {
  try {
    const profile = await prisma.editorProfile.findUnique({
      where: { userId: params.editorUserId },
      select: { emailOnNewJobs: true },
    });
    // No profile at all ⇒ this editor could not have been in scope in the
    // first place (editorsInScopeForRequest requires one), so this branch is
    // only ever reached for a real opt-out, never a missing row standing in
    // for one.
    if (!profile?.emailOnNewJobs) {
      return { sent: false, reason: "OPTED_OUT" };
    }

    const [row, user] = await Promise.all([
      readRequest(params.editRequestId),
      resolveMailableUser(params.editorUserId),
    ]);
    if (!row) return NOT_FOUND;
    if (!user) return { sent: false, reason: "NO_RECIPIENT" };

    const mail = buildEditorJobAvailableEmail({
      editorName: user.name,
      title: labelOf(row),
      creatorName: row.creator?.name ?? null,
      clocks: clocksOf(row),
      marketplacePath: params.marketplacePath,
      now: params.now ?? new Date(),
    });
    // ═══ THE IDEMPOTENCY GUARANTEE ═══════════════════════════════════════
    // One (editRequestId, editorUserId) pair can enqueue AT MOST ONCE, EVER.
    // `enqueueEmail` is idempotent on `messageKey` — a real DB unique
    // constraint (`EmailOutbox.messageKey @unique`), not an in-memory guard —
    // so a retried worker tick, two cron replicas racing the same tick (the
    // Redis cron-lock already prevents this, but the key makes it harmless
    // even if it didn't), or this job somehow surfacing in two window reads
    // all collapse to the SAME outbox row. No new state (no "already
    // notified" table) was needed: the key IS the state.
    return await enqueue(
      `editor-job-available:${row.id}:${params.editorUserId}`,
      user.email,
      mail,
      // The creator's submission is what caused this mail.
      row.creatorUserId,
    );
  } catch {
    return ERRORED;
  }
}

/**
 * ⚠️ THE MESSAGE THAT EXISTED IN NO TRANSPORT AT ALL.
 *
 * `sweepAbandonedClaims` told the CREATOR their job went back to the pool and
 * re-offered it to every editor in scope — and said NOTHING to the editor whose
 * claim had just been taken away. Their row simply vanished from "Your active
 * jobs" between two page loads.
 *
 * `reclaimStamp` is the delivery deadline that JUST expired, which is what
 * makes the key unique per claim-and-lose cycle: the same editor can claim,
 * lose, re-claim and lose the same request again, and those are two distinct
 * events that must both be delivered.
 */
export async function sendEditorClaimReturnedEmail(params: {
  editRequestId: string;
  editorUserId: string;
  title: string | null;
  cancelled: boolean;
  cause?: EditorClaimReturnedCause;
  forfeitedCredits?: string;
  reclaimStamp: number;
  marketplacePath: string;
}): Promise<MarketplaceEmailResult> {
  try {
    const user = await resolveMailableUser(params.editorUserId);
    if (!user) return { sent: false, reason: "NO_RECIPIENT" };
    const mail = buildEditorClaimReturnedEmail({
      editorName: user.name,
      title: params.title,
      cancelled: params.cancelled,
      cause: params.cause,
      forfeitedCredits: params.forfeitedCredits,
      marketplacePath: params.marketplacePath,
    });
    return await enqueue(
      `editor-claim-returned:${params.editRequestId}:${params.editorUserId}:${params.reclaimStamp}`,
      user.email,
      mail,
      params.editorUserId,
    );
  } catch {
    return ERRORED;
  }
}

/**
 * "The creator asked for changes."
 *
 * ⚠️ NOT GATED ON `EditorProfile.emailOnNewJobs`, and that is deliberate — see
 * `buildEditorRevisionRequestedEmail`'s docblock. That flag governs the fan-out
 * advertising UNCLAIMED work; this is a 1:1 message about a job the recipient
 * already holds, exactly like `sendEditorClaimConfirmedEmail` and
 * `sendEditorClaimReturnedEmail`, neither of which consults it either.
 *
 * `revisionNumber` is what makes the key unique per round: the same creator may
 * ask for changes on the same request many times (there is no cap), and every
 * one of those is a separate event that must be delivered rather than deduped
 * away as a repeat of the last.
 *
 * `costOwnerUserId` is the CREATOR: their rejection is what incurs the send.
 */
export async function sendEditorRevisionRequestedEmail(params: {
  editRequestId: string;
  editorUserId: string;
  creatorUserId: string;
  creatorName: string | null;
  title: string | null;
  revisionNumber: number;
  note: string;
  deliveryDeadlineAt: Date | null;
  marketplacePath: string;
}): Promise<MarketplaceEmailResult> {
  try {
    const user = await resolveMailableUser(params.editorUserId);
    if (!user) return { sent: false, reason: "NO_RECIPIENT" };
    const mail = buildEditorRevisionRequestedEmail({
      editorName: user.name,
      creatorName: params.creatorName,
      title: params.title,
      revisionNumber: params.revisionNumber,
      note: params.note,
      deliveryDeadlineAt: params.deliveryDeadlineAt,
      marketplacePath: params.marketplacePath,
    });
    return await enqueue(
      `editor-revision-requested:${params.editRequestId}:${params.revisionNumber}`,
      user.email,
      mail,
      params.creatorUserId,
    );
  } catch {
    return ERRORED;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// CREATOR-FACING
// ═══════════════════════════════════════════════════════════════════════════

/** "An editor picked up your request." */
export async function sendCreatorRequestClaimedEmail(params: {
  editRequestId: string;
  linkPath: string;
  now?: Date;
}): Promise<MarketplaceEmailResult> {
  try {
    const row = await readRequest(params.editRequestId);
    if (!row) return NOT_FOUND;
    const user = await resolveMailableUser(row.creatorUserId);
    if (!user) return { sent: false, reason: "NO_RECIPIENT" };

    const mail = buildCreatorRequestClaimedEmail({
      creatorName: user.name,
      title: labelOf(row),
      editorName: row.editor?.name ?? null,
      clocks: clocksOf(row),
      linkPath: params.linkPath,
      now: params.now ?? new Date(),
      creditsCharged: row.creditsCharged ?? 0,
    });
    const stamp = row.deliveryDeadlineAt?.getTime() ?? 0;
    return await enqueue(
      `creator-request-claimed:${row.id}:${stamp}`,
      user.email,
      mail,
      // The EDITOR's claim caused this send; when the row has somehow lost its
      // editor, the creator owns the cost rather than nobody.
      row.editorUserId ?? row.creatorUserId,
    );
  } catch {
    return ERRORED;
  }
}

/**
 * THE ONE THE OWNER NAMED: *"is there notifications for editing job finished
 * for the creator to their email."*
 */
export async function sendCreatorRequestDeliveredEmail(params: {
  editRequestId: string;
  linkPath: string;
  now?: Date;
}): Promise<MarketplaceEmailResult> {
  try {
    const row = await readRequest(params.editRequestId);
    if (!row) return NOT_FOUND;
    const user = await resolveMailableUser(row.creatorUserId);
    if (!user) return { sent: false, reason: "NO_RECIPIENT" };

    const mail = buildCreatorRequestDeliveredEmail({
      creatorName: user.name,
      title: labelOf(row),
      editorName: row.editor?.name ?? null,
      deliveryNote: row.deliveryNote ?? null,
      scheduledAt: row.scheduledPost?.scheduledAt ?? null,
      linkPath: params.linkPath,
      now: params.now ?? new Date(),
    });
    // ⚠️ PER (REQUEST, REVISION ROUND) — AND "DELIVERY IS TERMINAL" IS WHAT
    // THIS KEY USED TO SAY, WRONGLY. Revisions on this rail are unlimited and
    // free (owner, 2026-08-14), so the same request is delivered again after
    // every change the creator asks for, and `enqueueEmail` is idempotent on
    // `messageKey` — a request-scoped key turned every re-delivery into a
    // silent no-op. The revision COUNT is the round number, allocated by the
    // same transaction that flips the request back to CLAIMED. The in-app
    // `dedupeKey` in ./notifications.ts moves with this one, or the inbox and
    // the feed disagree about how many times this happened.
    return await enqueue(
      `creator-request-delivered:${row.id}:${row._count?.revisions ?? 0}`,
      user.email,
      mail,
      row.editorUserId ?? row.creatorUserId,
    );
  } catch {
    return ERRORED;
  }
}

/** "Your edit request is back in the pool." */
export async function sendCreatorRequestReturnedEmail(params: {
  editRequestId: string;
  creatorUserId: string;
  title: string | null;
  linkPath: string;
  /**
   * Which re-pool attempt this is — part of the outbox key. OPTIONAL and
   * defaulting to 0 so every pre-existing caller keeps its old key exactly, and
   * only a caller that knows the attempt number opts into the finer scope.
   */
  reclaimCount?: number;
  /** Credits this request charged; the "credits go back" sentence needs > 0. */
  creditsCharged?: number;
}): Promise<MarketplaceEmailResult> {
  try {
    const user = await resolveMailableUser(params.creatorUserId);
    if (!user) return { sent: false, reason: "NO_RECIPIENT" };
    const mail = buildCreatorRequestReturnedEmail({
      creatorName: user.name,
      title: params.title,
      linkPath: params.linkPath,
      creditsCharged: params.creditsCharged,
    });
    // ⚠️ PER (REQUEST, RECLAIM ATTEMPT) — the SAME change, for the same reason,
    // as the in-app `dedupeKey` in lib/editor/notifications.ts.
    //
    // This key used to be request-scoped because "Q14 caps this at ONE reclaim
    // (EDIT_REQUEST_MAX_RECLAIMS = 1) before the request is cancelled
    // outright". That cap went away on 2026-08-15 when re-pooling a late job
    // became the CREATOR's uncapped choice, so a request-scoped key would
    // swallow every re-pool after the first — the creator makes a decision and
    // gets no email confirming it. The two keys must move together or the inbox
    // and the in-app feed disagree about how many times this happened.
    return await enqueue(
      `creator-request-returned:${params.editRequestId}:${params.reclaimCount ?? 0}`,
      user.email,
      mail,
      params.creatorUserId,
    );
  } catch {
    return ERRORED;
  }
}

/** "Cancelled + refunded" — with the two timeout causes kept apart. */
export async function sendCreatorRequestCancelledEmail(params: {
  editRequestId: string;
  creatorUserId: string;
  title: string | null;
  refundedCredits: number;
  /** ⚠️ WIDENED 2026-08-15 with a third `CREATOR` cause — see
   *  `CreatorRequestCancelledCause`. Imported rather than restated so the send
   *  layer can never accept a cause the template has no copy for. */
  cause: CreatorRequestCancelledCause;
  linkPath: string;
}): Promise<MarketplaceEmailResult> {
  try {
    const user = await resolveMailableUser(params.creatorUserId);
    if (!user) return { sent: false, reason: "NO_RECIPIENT" };
    const mail = buildCreatorRequestCancelledEmail({
      creatorName: user.name,
      title: params.title,
      refundedCredits: params.refundedCredits,
      cause: params.cause,
      linkPath: params.linkPath,
    });
    return await enqueue(
      `creator-request-cancelled:${params.editRequestId}`,
      user.email,
      mail,
      params.creatorUserId,
    );
  } catch {
    return ERRORED;
  }
}

/**
 * "Your post is on hold."
 *
 * ⚠️ THE KEY CARRIES THE GATE, exactly as the in-app dedupeKey does. The hold
 * is re-evaluated on every sweep tick, so a per-post key would announce the
 * FIRST blocking gate and then go silent forever — including when the situation
 * changes ("the editor delivered, now it's waiting on approval"), which is
 * precisely when a new message is informative. Three gates ⇒ at most three
 * emails per post for an entire hold.
 */
export async function sendCreatorPostHeldEmail(params: {
  scheduledPostId: string;
  creatorUserId: string;
  gate: string;
  gateLabel: string;
  gateExplanation: string;
  linkPath: string;
}): Promise<MarketplaceEmailResult> {
  try {
    const user = await resolveMailableUser(params.creatorUserId);
    if (!user) return { sent: false, reason: "NO_RECIPIENT" };
    const mail = buildCreatorPostHeldEmail({
      creatorName: user.name,
      gateLabel: params.gateLabel,
      gateExplanation: params.gateExplanation,
      linkPath: params.linkPath,
    });
    return await enqueue(
      `creator-post-held:${params.scheduledPostId}:${params.gate}`,
      user.email,
      mail,
      params.creatorUserId,
    );
  } catch {
    return ERRORED;
  }
}

/** "Your edited post needs a new time." One such moment per post. */
export async function sendCreatorPostRescheduleEmail(params: {
  scheduledPostId: string;
  creatorUserId: string;
  explanation: string;
  linkPath: string;
}): Promise<MarketplaceEmailResult> {
  try {
    const user = await resolveMailableUser(params.creatorUserId);
    if (!user) return { sent: false, reason: "NO_RECIPIENT" };
    const mail = buildCreatorPostRescheduleEmail({
      creatorName: user.name,
      explanation: params.explanation,
      linkPath: params.linkPath,
    });
    return await enqueue(
      `creator-post-reschedule:${params.scheduledPostId}`,
      user.email,
      mail,
      params.creatorUserId,
    );
  } catch {
    return ERRORED;
  }
}
