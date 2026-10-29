import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { enqueueEmail } from "@/lib/email/outbox";
import { appUrl } from "@/lib/email/app-url";
import {
  emailShell,
  emailEyebrow,
  emailHeading,
  emailParagraph,
  emailButton,
  emailFootnote,
} from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";
import { creatorAlertTypeForNotification } from "@/lib/alerts/alert-routing";
import { autoPingCreatorAlert } from "@/lib/alerts/auto-ping";

// ─── Stage inputs / results ────────────────────────────────────────────────

export interface InAppNotificationInput {
  userId: string;
  type: string;
  title: string;
  body: string;
  linkUrl?: string;
  dedupeKey?: string;
}

export interface InAppNotificationResult {
  ok: boolean;
  notificationId?: string;
  error?: string;
  deduped?: boolean;
}

export interface NotificationEmailInput {
  userId: string;
  notificationId: string;
  type: string;
  title: string;
  body: string;
  linkUrl?: string;
}

export interface NotificationEmailResult {
  emailError?: string;
}

export interface CreatorAlertPingInput {
  userId: string;
  type: string;
  title: string;
  body: string;
  linkUrl?: string;
  orgId?: string;
}

interface CreateNotificationParams extends InAppNotificationInput {
  skipEmail?: boolean;
}

/**
 * Result of attempting to create a notification. Notifications are
 * best-effort by design — callers should NOT fail their own flow on
 * `ok === false`. The return value exists so callers (and monitoring)
 * can see when delivery silently failed instead of everything appearing
 * to succeed.
 *
 * `ok === true`  → DB row was created (the email side-channel may still have
 *                  failed to ENQUEUE; check `emailError`).
 * `ok === false` → DB write itself failed; the notification was NOT
 *                  persisted. `error` has the reason.
 *
 * Email delivery itself is the outbox worker's job (retries + provider
 * fallback + its own alerting) — `emailError` only reports an enqueue
 * failure, not a delivery failure.
 */
export interface NotificationResult {
  ok: boolean;
  notificationId?: string;
  error?: string;
  emailError?: string;
  /** True when a dedupeKey collision made this an idempotent no-op. */
  deduped?: boolean;
}

// ─── Stage 1: in-app inbox row ─────────────────────────────────────────────

export async function createInAppNotification(
  params: InAppNotificationInput,
): Promise<InAppNotificationResult> {
  const { userId, type, title, body, linkUrl, dedupeKey } = params;
  try {
    // Long-running sweeps revisit the same key every tick. Prisma logs a
    // P2002 before our catch can classify it, so avoid the expected collision.
    // The unique constraint below still resolves concurrent first writers.
    if (dedupeKey) {
      const existing = await prisma.notification.findUnique({
        where: { dedupeKey },
        select: { id: true },
      });
      if (existing) return { ok: true, deduped: true };
    }
    const created = await prisma.notification.create({
      data: { userId, type, title, body, linkUrl, dedupeKey },
      select: { id: true },
    });
    return { ok: true, notificationId: created.id };
  } catch (err) {
    const uniqueTarget =
      typeof err === "object" && err !== null
        ? (err as { meta?: { target?: unknown } }).meta?.target
        : undefined;
    if (
      dedupeKey &&
      typeof err === "object" &&
      err !== null &&
      (err as { code?: string }).code === "P2002" &&
      // Prisma versions and test doubles may omit target. A known different
      // unique constraint is a real DB failure, even with a supplied key.
      (uniqueTarget == null ||
        (Array.isArray(uniqueTarget)
          ? uniqueTarget.includes("dedupeKey")
          : String(uniqueTarget).includes("dedupeKey")))
    ) {
      return { ok: true, deduped: true };
    }
    const message = err instanceof Error ? err.message : "unknown error";
    console.error(
      `[notification-service] DB write failed type=${type} userId=${userId} err=${message}`,
    );
    return { ok: false, error: message };
  }
}

// ─── Stage 2: email side-channel (outbox) ──────────────────────────────────

export async function maybeEnqueueNotificationEmail(
  params: NotificationEmailInput,
): Promise<NotificationEmailResult> {
  const { userId, notificationId, type, title, body, linkUrl } = params;
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (user?.email) {
      await enqueueNotificationEmail(
        notificationId,
        user.email,
        title,
        body,
        linkUrl,
      );
    }
  } catch (emailErr) {
    const emailError =
      emailErr instanceof Error ? emailErr.message : "unknown error";
    console.error(
      `[notification-service] Email enqueue failed type=${type} userId=${userId} err=${emailError}`,
    );
    return { emailError };
  }
  return {};
}

// ─── Stage 3: creator-directed Discord auto-ping ───────────────────────────

export async function maybePingCreatorAlert(
  params: CreatorAlertPingInput,
): Promise<void> {
  const creatorAlertType = creatorAlertTypeForNotification(params.type);
  if (!creatorAlertType) return;
  await autoPingCreatorAlert({
    recipientUserId: params.userId,
    orgId: params.orgId,
    alertType: creatorAlertType,
    title: params.title,
    body: params.body,
    linkUrl: params.linkUrl,
  }).catch(() => {});
}

// ─── Legacy wrapper: inbox + email only (no Discord / WIN) ─────────────────

export async function createNotification(
  params: CreateNotificationParams,
): Promise<NotificationResult> {
  const { skipEmail, type, userId, title, body, linkUrl, dedupeKey } = params;
  const inbox = await createInAppNotification({
    userId, type, title, body, linkUrl, dedupeKey,
  });
  if (!inbox.ok || inbox.deduped) return inbox;
  if (skipEmail || !inbox.notificationId) {
    return { ok: true, notificationId: inbox.notificationId };
  }
  const email = await maybeEnqueueNotificationEmail({
    userId,
    notificationId: inbox.notificationId,
    type,
    title,
    body,
    linkUrl,
  });
  return {
    ok: true,
    notificationId: inbox.notificationId,
    ...(email.emailError ? { emailError: email.emailError } : {}),
  };
}

interface PayoutNotifyParams {
  userId: string;
  amount: number;
  currency?: string;
  brandName?: string;
  creatorName?: string;
  reason?: string;
  linkUrl?: string;
  /** Reserved for future org-scoped payout metadata; not used for Discord auto-ping. */
  brandId?: string;
}

function formatAmount(amount: number, currency: string): string {
  // Use USD-style formatting for USD; otherwise append the currency code.
  if (currency === "USD") return `$${amount.toFixed(2)}`;
  return `${amount.toFixed(2)} ${currency}`;
}

export async function notifyPayoutSent(
  params: PayoutNotifyParams,
): Promise<NotificationResult> {
  const brand = params.brandName ?? "the brand";
  const title = "Payout on the way";
  const body = `Your payout of ${formatAmount(params.amount, params.currency ?? "USD")} from ${brand} is on the way!`;
  const linkUrl = params.linkUrl ?? "/finances";
  const inbox = await createInAppNotification({
    userId: params.userId, type: "PAYOUT_SENT", title, body, linkUrl,
  });
  let emailError: string | undefined;
  if (inbox.ok && !inbox.deduped && inbox.notificationId) {
    const email = await maybeEnqueueNotificationEmail({
      userId: params.userId, notificationId: inbox.notificationId,
      type: "PAYOUT_SENT", title, body, linkUrl,
    });
    emailError = email.emailError;
  }
  if (!inbox.ok) return inbox;
  return {
    ok: true,
    notificationId: inbox.notificationId,
    deduped: inbox.deduped,
    ...(emailError ? { emailError } : {}),
  };
}

export async function notifyPayoutConfirmed(
  params: PayoutNotifyParams,
): Promise<NotificationResult> {
  const brand = params.brandName ?? "the brand";
  const title = "Payout delivered";
  const body = `Your payout of ${formatAmount(params.amount, params.currency ?? "USD")} from ${brand} has been delivered.`;
  const linkUrl = params.linkUrl ?? "/finances";
  const inbox = await createInAppNotification({
    userId: params.userId, type: "PAYOUT_CONFIRMED", title, body, linkUrl,
  });
  if (!inbox.ok || inbox.deduped || !inbox.notificationId) return inbox;
  const email = await maybeEnqueueNotificationEmail({
    userId: params.userId, notificationId: inbox.notificationId,
    type: "PAYOUT_CONFIRMED", title, body, linkUrl,
  });
  return {
    ok: true,
    notificationId: inbox.notificationId,
    ...(email.emailError ? { emailError: email.emailError } : {}),
  };
}


export async function notifyPayoutInfoReminder(params: {
  userId: string;
  brandName?: string;
  amount: number;
  currency?: string;
  linkUrl?: string;
  dedupeKey: string;
}): Promise<NotificationResult> {
  const brand = params.brandName ?? "a brand";
  const title = "Add your payout details";
  const body =
    `${brand} is ready to pay you ${formatAmount(params.amount, params.currency ?? "USD")}. ` +
    "Add your PayPal or Wise details so they can send it.";
  const linkUrl = params.linkUrl ?? "/settings";
  const inbox = await createInAppNotification({
    userId: params.userId,
    type: "PAYOUT_INFO_REMINDER",
    title,
    body,
    linkUrl,
    dedupeKey: params.dedupeKey,
  });
  if (!inbox.ok || inbox.deduped || !inbox.notificationId) return inbox;
  const email = await maybeEnqueueNotificationEmail({
    userId: params.userId,
    notificationId: inbox.notificationId,
    type: "PAYOUT_INFO_REMINDER",
    title,
    body,
    linkUrl,
  });
  return {
    ok: true,
    notificationId: inbox.notificationId,
    ...(email.emailError ? { emailError: email.emailError } : {}),
  };
}

export async function notifyPayoutFailed(
  params: PayoutNotifyParams,
): Promise<NotificationResult> {
  const creator = params.creatorName ?? "the creator";
  const reason = params.reason ?? "Unknown error";
  const title = "Payout failed";
  const body = `Payout to ${creator} failed: ${reason}`;
  const linkUrl = params.linkUrl ?? "/brand/payments";
  const inbox = await createInAppNotification({
    userId: params.userId, type: "PAYOUT_FAILED", title, body, linkUrl,
  });
  if (!inbox.ok || inbox.deduped || !inbox.notificationId) return inbox;
  const email = await maybeEnqueueNotificationEmail({
    userId: params.userId, notificationId: inbox.notificationId,
    type: "PAYOUT_FAILED", title, body, linkUrl,
  });
  return {
    ok: true,
    notificationId: inbox.notificationId,
    ...(email.emailError ? { emailError: email.emailError } : {}),
  };
}

// ─── Post / warm-up inbox notifications ───────────────────────────────────
// These events already email the user via the publish worker's email-outbox,
// so they create the in-app inbox row ONLY (skipEmail) — no duplicate email.

interface PostNotifyParams {
  userId: string;
  postId: string;
  /**
   * Optional per-event idempotency marker (Notification.dedupeKey is @unique,
   * so a repeat with the same key is a no-op instead of a second inbox row).
   * lib/posts/publish-outcome-effects.ts passes `post-published:<postId>` /
   * `post-failed:<postId>` because a post can now settle from EITHER the
   * publish job or the recovery recompute, and both call the same effects.
   * Omitted by ad-hoc callers, which keeps the old always-insert behaviour.
   */
  dedupeKey?: string;
}

export async function notifyPostPublished(
  params: PostNotifyParams & { platforms?: readonly string[] },
): Promise<NotificationResult> {
  const list = params.platforms?.filter(Boolean) ?? [];
  const where = list.length ? ` to ${list.join(", ")}` : "";
  return createInAppNotification({
    userId: params.userId,
    type: "POST_PUBLISHED",
    title: "Post published",
    body: `Your post just went live${where}.`,
    linkUrl: `/posts/${params.postId}`,
    ...(params.dedupeKey ? { dedupeKey: params.dedupeKey } : {}),
  });
}

export async function notifyPostFailed(
  params: PostNotifyParams & { reason?: string; partial?: boolean },
): Promise<NotificationResult> {
  const lead = params.partial ? "Your post only partially published" : "Your post failed to publish";
  return createInAppNotification({
    userId: params.userId,
    type: "POST_FAILED",
    title: params.partial ? "Post partially published" : "Post failed to publish",
    body: params.reason ? `${lead}: ${params.reason}` : `${lead}. Open it to retry.`,
    linkUrl: `/posts/${params.postId}`,
    ...(params.dedupeKey ? { dedupeKey: params.dedupeKey } : {}),
  });
}

/**
 * The TikTok active-creator cap auto-retry exhausted its bounded budget
 * (~12.5h of escalating replays, see lib/posts/cap-retry.ts) and the target is
 * left FAILED. The cap limits how many DISTINCT creators may post through
 * Ripple's TikTok app in a 24h window — it is shared, it is not the creator's
 * account, and it is lifted by RIPPLE requesting a quota increase, not by the
 * creator waiting or clicking Retry. The copy therefore never tells them to
 * "try again later". In-app inbox only — informational, not urgent.
 *
 * Deduped per target so the sweep's give-up branch and retryPublishTarget's
 * exhausted branch (now that the manual Retry button is reachable on a capped
 * target) can both call this without stacking inbox entries.
 */
export async function notifyCapRetryGaveUp(
  params: PostNotifyParams & { targetId?: string },
): Promise<NotificationResult> {
  return createInAppNotification({
    userId: params.userId,
    type: "POST_FAILED",
    title: "TikTok post couldn't be published",
    body:
      "Ripple retried your TikTok post automatically, but TikTok's cap on how many " +
      "creators can post through Ripple's TikTok app stayed full. Nothing is wrong " +
      "with your account or your video. Ripple has to raise that cap with TikTok.",
    linkUrl: `/posts/${params.postId}`,
    dedupeKey: `publish-cap-gaveup:${params.targetId ?? params.postId}`,
  });
}

/**
 * The transient-error (5xx / network) publish auto-retry exhausted its budget
 * and the target is left FAILED. The creator already got the initial failure
 * email; this is the "we kept retrying and the provider kept failing" follow-
 * up so they know it won't self-heal. Dedupe-keyed per target so the manual
 * Retry button hitting the same exhausted budget can't spam the inbox.
 * In-app inbox only — the message is informational, not urgent.
 */
export async function notifyPublishAutoRetryGaveUp(
  params: PostNotifyParams & { targetId: string },
): Promise<NotificationResult> {
  return createInAppNotification({
    userId: params.userId,
    type: "POST_FAILED",
    title: "Post couldn't be published after automatic retries",
    body:
      "We retried this post automatically after a temporary publishing outage, " +
      "but it kept failing. Open the post to retry manually.",
    linkUrl: `/posts/${params.postId}`,
    dedupeKey: `publish-transient-gaveup:${params.targetId}`,
  });
}

export async function notifyWarmupReminder(
  params: PostNotifyParams & { accountCount: number },
): Promise<NotificationResult> {
  const n = params.accountCount;
  return createInAppNotification({
    userId: params.userId,
    type: "WARMUP_REMINDER",
    title: "Warm up: your post goes live soon",
    body: `Warm up ${n} account${n === 1 ? "" : "s"} now (scroll & engage for a few minutes) so your post performs better when it publishes.`,
    linkUrl: `/posts/${params.postId}`,
  });
}

// ─── Roadmap / to-do reminder inbox rows ──────────────────────────────────
// The daily community sweeps (worker/roadmap-reminder-emails.ts +
// worker/creator-todo-reminders.ts) ALREADY send the member email directly via
// the outbox. These helpers add the matching in-app inbox row ONLY (skipEmail)
// so the two channels stay unified. Both carry a dedupeKey so a sweep re-run (or
// a crash between the email enqueue and the client stamp) never double-writes
// the row. Overdue/due are distinct keys; the to-do key carries dueDay so moving
// a deadline (which re-fires the email) also re-fires a fresh inbox row.

const DAY_MS = 86_400_000;

export async function notifyRoadmapStepReminder(params: {
  userId: string;
  stepId: string;
  stepTitle: string;
  overdue: boolean;
  /** The roadmap's owning community/brand id — scopes the Discord auto-ping. */
  orgId?: string;
}): Promise<NotificationResult> {
  const { userId, stepId, stepTitle, overdue, orgId } = params;
  const type = overdue ? "ROADMAP_STEP_OVERDUE" : "ROADMAP_STEP_DUE";
  const title = overdue ? "Roadmap step overdue" : "Roadmap step due today";
  const body = overdue
    ? `"${stepTitle}" is past due. Open your roadmap to complete it.`
    : `"${stepTitle}" is due today. Open your roadmap to complete it.`;
  const linkUrl = "/community/roadmap";
  const inbox = await createInAppNotification({
    userId, type, title, body, linkUrl,
    dedupeKey: `roadmap-${overdue ? "overdue" : "due"}:${stepId}:${userId}`,
  });
  if (inbox.ok && !inbox.deduped) {
    await maybePingCreatorAlert({ userId, type, orgId, title, body, linkUrl });
  }
  return inbox;
}

export async function notifyTodoReminder(params: {
  userId: string;
  todoId: string;
  dueDay: number;
  title: string;
  overdue: boolean;
  /** The to-do's owning community/brand id — scopes the Discord auto-ping. */
  orgId?: string;
}): Promise<NotificationResult> {
  const { userId, todoId, dueDay, title, overdue, orgId } = params;
  const type = overdue ? "TODO_OVERDUE" : "TODO_DUE";
  const notifTitle = overdue ? "To-do overdue" : "To-do due today";
  const body = overdue
    ? `Your to-do "${title}" is past due. Open your dashboard to complete it.`
    : `Your to-do "${title}" is due today. Open your dashboard to complete it.`;
  const linkUrl = "/community/dashboard";
  const inbox = await createInAppNotification({
    userId, type, title: notifTitle, body, linkUrl,
    dedupeKey: `todo-${overdue ? "overdue" : "due"}:${todoId}:${dueDay}`,
  });
  if (inbox.ok && !inbox.deduped) {
    await maybePingCreatorAlert({
      userId, type, orgId, title: notifTitle, body, linkUrl,
    });
  }
  return inbox;
}


export async function notifyWeeklyGoalReminder(params: {
  userId: string; goalId: string; dueDay: number; title: string; overdue: boolean;
  /**
   * The goal's ASSIGNING community/brand id — scopes the Discord auto-ping,
   * exactly as `notifyTodoReminder` above does.
   *
   * ⛳ WITHOUT IT THE TOGGLE COULD NEVER FIRE. `autoPingCreatorAlert` returns 0
   * on its very first line when `orgId` is missing ("FAIL SAFE: without a
   * source org we don't know which org's Discord this alert belongs to"), so a
   * community leader who switched "ping weekly goals" on watched every sibling
   * alert type work and this one silently do nothing. `WeeklyGoal.brandId`
   * already exists and the sweep already filters on it — it just was not
   * threaded through. Undefined for a creator's OWN personal goal (brandId
   * null), which belongs to no org and correctly pings nowhere.
   */
  orgId?: string;
}): Promise<NotificationResult> {
  const { userId, goalId, dueDay, title, overdue, orgId } = params;
  const type = overdue ? "WEEKLY_GOAL_OVERDUE" : "WEEKLY_GOAL_DUE";
  const notifTitle = overdue ? "Weekly goal overdue" : "Weekly goal due today";
  const body = overdue ? `Your weekly goal "${title}" is past due. Open your dashboard to complete it.` : `Your weekly goal "${title}" is due today. Open your dashboard to complete it.`;
  const linkUrl = "/dashboard";
  const inbox = await createInAppNotification({ userId, type, title: notifTitle, body, linkUrl, dedupeKey: `weeklygoal-${overdue ? "overdue" : "due"}:${goalId}:${dueDay}` });
  if (inbox.ok && !inbox.deduped) await maybePingCreatorAlert({ userId, type, orgId, title: notifTitle, body, linkUrl });
  return inbox;
}

/**
 * A finished, ready post that missed its slot by more than
 * `MAX_OVERDUE_MS` (7 days) and will therefore NEVER auto-publish.
 *
 * ⛳ THE OTHER HALF OF `SCHEDULED_POSTS_STRANDED`. `recoverOverdueScheduledPosts`
 * deliberately refuses to publish content that stale — "each needs a human
 * decision (publish late or cancel)" — and it asked that decision of an
 * OPERATOR, through a SystemAlert, while the person whose video it is was told
 * nothing on any surface: the post detail still read SCHEDULED with a date
 * eight days in the past, and the planner still filed it under "UP NEXT".
 *
 * Dedupe is per POST, not per day: the row is ancient forever once it crosses
 * the floor, so a per-day key would mail the creator every morning until they
 * acted. `createNotification`'s permanent P2002 dedupe makes this exactly one
 * message per stranded post, however many sweep ticks see it.
 *
 * The way forward is real and already on the page — "Change Time" re-slots it
 * and the sweep picks it up again — so the copy names it.
 */
export async function notifyCreatorPostStranded(params: {
  userId: string;
  scheduledPostId: string;
}): Promise<NotificationResult> {
  const { userId, scheduledPostId } = params;
  return createNotification({
    userId,
    type: "POST_NEEDS_RESCHEDULE",
    title: "A scheduled post missed its time",
    body:
      "This post's video is ready, but its scheduled time passed more than a week ago, so Ripple did not " +
      "publish it late on its own. Open the post and pick a new time to publish it, or cancel it.",
    linkUrl: `/posts/${scheduledPostId}`,
    dedupeKey: `post-stranded:${scheduledPostId}`,
  });
}

// ─── Campaign-change alerts (a brand/admin edited a campaign the creator is in) ─
// Fired at the existing brand/admin mutation points that propagate to a creator's
// campaign replica. MONEY-SAFETY: each recipient is the OWNER of a replica and the
// body carries NO cross-creator earnings/views — only the campaign name. The email
// side-channel is gated per-recipient on emailOnCampaignUpdates; the in-app row is
// always written. dedupeKey bounds spam: pay changes collapse to one alert per
// campaign/creator/day; retirement is once-ever per campaign/creator.

export interface CampaignChangeRecipient {
  userId: string;
  emailOnCampaignUpdates: boolean;
}

export async function notifyCampaignPayUpdated(params: {
  recipients: ReadonlyArray<CampaignChangeRecipient>;
  campaignId: string;
  campaignName: string;
  now?: Date;
  /** The campaign's owning brand/community id — scopes the Discord auto-ping. */
  orgId?: string;
}): Promise<void> {
  const day = Math.floor((params.now ?? new Date()).getTime() / DAY_MS);
  const title = "UGC Deal pay terms updated";
  const body = `The pay terms for "${params.campaignName}" were updated. Open the UGC deal to review your earnings terms.`;
  const linkUrl = "/campaigns";
  const type = "CAMPAIGN_PAY_UPDATED";
  for (const r of params.recipients) {
    const inbox = await createInAppNotification({
      userId: r.userId, type, title, body, linkUrl,
      dedupeKey: `campaign-pay:${params.campaignId}:${r.userId}:${day}`,
    });
    if (!inbox.ok || inbox.deduped) continue;
    await maybePingCreatorAlert({
      userId: r.userId, type, orgId: params.orgId, title, body, linkUrl,
    });
    if (r.emailOnCampaignUpdates && inbox.notificationId) {
      await maybeEnqueueNotificationEmail({
        userId: r.userId, notificationId: inbox.notificationId,
        type, title, body, linkUrl,
      });
    }
  }
}

export async function notifyCampaignRetired(params: {
  recipients: ReadonlyArray<CampaignChangeRecipient>;
  campaignId: string;
  campaignName: string;
  /** The campaign's owning brand/community id — scopes the Discord auto-ping. */
  orgId?: string;
}): Promise<void> {
  const title = "UGC Deal retired";
  const body = `"${params.campaignName}" has been retired. Your existing posts, views and earnings stay intact, but it's no longer accepting new posts.`;
  const linkUrl = "/campaigns";
  const type = "CAMPAIGN_RETIRED";
  for (const r of params.recipients) {
    const inbox = await createInAppNotification({
      userId: r.userId, type, title, body, linkUrl,
      dedupeKey: `campaign-retired:${params.campaignId}:${r.userId}`,
    });
    if (!inbox.ok || inbox.deduped) continue;
    await maybePingCreatorAlert({
      userId: r.userId, type, orgId: params.orgId, title, body, linkUrl,
    });
    if (r.emailOnCampaignUpdates && inbox.notificationId) {
      await maybeEnqueueNotificationEmail({
        userId: r.userId, notificationId: inbox.notificationId,
        type, title, body, linkUrl,
      });
    }
  }
}

/** One field a coach changed on a creator's UGC deal (lib/org/member-deal-edit.ts). */
export type CampaignEditChange =
  | { field: "name"; from: string; to: string }
  | { field: "description" }
  | { field: "dailyVideos"; from: number; to: number };

function describeCampaignEditChange(c: CampaignEditChange): string {
  if (c.field === "name") return `name "${c.from}" → "${c.to}"`;
  if (c.field === "dailyVideos") return `posts per day ${c.from} → ${c.to}`;
  return "description updated";
}

/**
 * A community coach edited one of the creator's own UGC deals (owner question
 * 2, 2026-10-28, default (a): "the creator gets a bell notice naming your
 * community and the old → new value"). IN-APP ONLY: no email, no Discord.
 * Money-free: the only values named are the deal's name and posts per day.
 * One row per saved version: `dedupeKey` is the deal id plus the write's
 * `updatedAt`, so a replayed send of the same save never posts twice.
 */
export async function notifyCampaignEditedByOrg(params: {
  userId: string;
  campaignId: string;
  /** The deal's name before this save. */
  campaignName: string;
  orgName: string;
  changes: ReadonlyArray<CampaignEditChange>;
  updatedAt: Date;
}): Promise<InAppNotificationResult> {
  return createInAppNotification({
    userId: params.userId,
    type: "CAMPAIGN_UPDATED",
    title: "UGC Deal updated",
    body: `${params.orgName} updated your UGC deal "${params.campaignName}": ${params.changes
      .map(describeCampaignEditChange)
      .join(", ")}.`,
    linkUrl: `/campaigns/${params.campaignId}`,
    dedupeKey: `deal-edit:${params.campaignId}:${params.updatedAt.toISOString()}`,
  });
}

// ─── Editor / VA team-staff notifications (money-free) ─────────────────────
// Editors and VAs are org-team staff — they must NEVER receive earnings/pay
// information. These notifiers fire at post lifecycle transitions and link
// into the staff workspaces (/editor, /va) only.

function normalizeVideoLabel(label: string): string {
  const trimmed = label.trim();
  return trimmed.length > 0 ? trimmed : "a video";
}

export async function notifyEditorsVideoHandedOff(params: {
  creatorUserId: string;
  postId: string;
  videoLabel: string;
  /**
   * The editor the creator CHOSE for this hand-off.
   *
   * A creator can hold assignments in several orgs at once, so "tell every
   * editor assigned to this creator" told Community B's editor about Brand A
   * footage. When the send names an editor, only that editor is told. Omitted
   * (an older client, or a post with no choice made) keeps the previous
   * every-assigned-editor behaviour rather than notifying nobody.
   *
   * The caller has ALREADY verified the assignment row exists
   * (`isEditorAssignedToCreator`); the `creatorUserId` term below keeps that
   * true here too, so an unassigned id notifies no one.
   */
  editorUserId?: string | null;
  /**
   * Creator's hand-off note. Appended to the body ONLY on a named hand-off
   * (`editorUserId` set): the legacy fan-out reaches editors it was not
   * written for. Absent keeps the body and dedupe key byte-identical.
   */
  note?: string | null;
}): Promise<void> {
  const assignments = await prisma.editorAssignment.findMany({
    where: {
      creatorUserId: params.creatorUserId,
      ...(params.editorUserId ? { editorUserId: params.editorUserId } : {}),
    },
    select: { editorUserId: true },
  });
  if (assignments.length === 0) return;

  const creator = await prisma.user.findUnique({
    where: { id: params.creatorUserId },
    select: { name: true },
  });
  const creatorName = creator?.name?.trim() || "A creator";
  const label = normalizeVideoLabel(params.videoLabel);
  const title = "Video ready for editing";
  const note = params.editorUserId ? params.note?.trim() : undefined;
  const body = note
    ? `${creatorName} handed off "${label}" for editing. Notes: ${note}`
    : `${creatorName} handed off "${label}" for editing.`;
  const linkUrl = "/editor";
  const type = "EDITOR_VIDEO_HANDOFF";
  const noteKey = note
    ? `:n:${createHash("sha256").update(note).digest("hex").slice(0, 12)}`
    : "";

  for (const { editorUserId } of assignments) {
    await createNotification({
      userId: editorUserId,
      type,
      title,
      body,
      linkUrl,
      // A re-send with a NEW note must notify again; the same note dedupes.
      dedupeKey: `editor-handoff:${params.postId}:${editorUserId}${noteKey}`,
    });
  }
}

export async function notifyEditorsRevisionRequested(params: {
  creatorUserId: string;
  postId: string;
  videoLabel: string;
  /**
   * Optional revision note (e.g. the VA's "Needs changes" feedback). When
   * present it is appended to the notification body so the editor knows what to
   * fix; when absent the body stays generic. Callers that don't collect a note
   * (e.g. the creator-side revision) simply omit it — no behaviour change.
   */
  note?: string;
  /**
   * The post's NEW editRevisionCount for this cycle. Folded into the dedupeKey so
   * a SECOND revision request on the same post reaches the editor instead of being
   * suppressed as a duplicate (the key would otherwise collide across cycles and
   * the new note would be silently dropped). Callers that omit it keep the legacy
   * per-post key (unchanged behaviour).
   */
  revisionCount?: number;
}): Promise<void> {
  const assignments = await prisma.editorAssignment.findMany({
    where: { creatorUserId: params.creatorUserId },
    select: { editorUserId: true },
  });
  if (assignments.length === 0) return;

  const creator = await prisma.user.findUnique({
    where: { id: params.creatorUserId },
    select: { name: true },
  });
  const creatorName = creator?.name?.trim() || "A creator";
  const label = normalizeVideoLabel(params.videoLabel);
  const title = "Revision requested";
  const note = params.note?.trim();
  const body = note
    ? `${creatorName} sent "${label}" back for revision. Revision note: ${note}`
    : `${creatorName} sent "${label}" back for revision.`;
  const linkUrl = "/editor";
  const type = "EDITOR_REVISION_REQUESTED";

  for (const { editorUserId } of assignments) {
    await createNotification({
      userId: editorUserId,
      type,
      title,
      body,
      linkUrl,
      dedupeKey:
        params.revisionCount != null
          ? `editor-revision:${params.postId}:${editorUserId}:${params.revisionCount}`
          : `editor-revision:${params.postId}:${editorUserId}`,
    });
  }
}

/**
 * The OTHER end of the hand-off: the editor delivered a cut, tell the CREATOR.
 *
 * `notifyEditorsVideoHandedOff` above fires creator -> editor. Nothing fired
 * editor -> creator, so a creator learned their cut existed only by opening the
 * planner slide-out on that exact row, or by noticing the post silently failed
 * to publish (the delivery HOLDS the row — lib/posts/editor-hold.ts).
 *
 * Same shape as its sibling: one `createNotification` per recipient, so it
 * inherits the identical inbox + email side-channel and the same per-type
 * opt-out handling. Dedupe is folded on `revisionCount` so a SECOND delivery
 * after a revision round reaches the creator instead of being suppressed as a
 * duplicate of the first.
 */
export async function notifyCreatorEditDelivered(params: {
  creatorUserId: string;
  editorUserId: string;
  postId: string;
  videoLabel: string;
  /** The post's editRevisionCount for this cycle — keeps re-deliveries distinct. */
  revisionCount?: number;
}): Promise<void> {
  const editor = await prisma.user.findUnique({
    where: { id: params.editorUserId },
    select: { name: true },
  });
  const editorName = editor?.name?.trim() || "Your editor";
  const label = normalizeVideoLabel(params.videoLabel);
  await createNotification({
    userId: params.creatorUserId,
    type: "EDITOR_DELIVERY_READY",
    title: "Your edited video is back",
    body: `${editorName} sent back the finished cut of "${label}". Open the post and press "Use this video" to publish it, or keep the one you filmed.`,
    linkUrl: `/posts/${params.postId}`,
    dedupeKey: `editor-delivery:${params.postId}:${params.revisionCount ?? 0}`,
  });
}

export async function notifyEditorThroughputStrong(params: {
  editorUserId: string;
  videosEdited7d: number;
}): Promise<void> {
  const title = "Strong editing week";
  const body = `You finished ${params.videosEdited7d} video${params.videosEdited7d === 1 ? "" : "s"} in the last 7 days, great momentum.`;
  await createNotification({
    userId: params.editorUserId,
    type: "EDITOR_THROUGHPUT_STRONG",
    title,
    body,
    linkUrl: "/editor",
    dedupeKey: `editor-throughput-strong:${params.editorUserId}:${new Date().toISOString().slice(0, 10)}`,
  });
}

export async function notifyEditorQueueReminder(params: {
  editorUserId: string;
  inEditingNow: number;
}): Promise<void> {
  const title = "Videos waiting to edit";
  const body = `${params.inEditingNow} video${params.inEditingNow === 1 ? "" : "s"} in your queue need attention.`;
  await createNotification({
    userId: params.editorUserId,
    type: "EDITOR_QUEUE_REMINDER",
    title,
    body,
    linkUrl: "/editor",
    dedupeKey: `editor-queue-reminder:${params.editorUserId}:${new Date().toISOString().slice(0, 10)}`,
  });
}


/*
 * TOMBSTONE (2026-08-08): `notifyVaThroughputStrong` ("Strong warmup week — you
 * completed N warmups in the last 7 days") and `notifyVaQueueReminder`
 * ("Warmup tasks waiting — N warmup tasks still open today") lived here. Both
 * were fired by the deleted `va-trend-alerts` cron off `WarmupTask` counts, and
 * wrote Notification rows of type `VA_WARMUP_STRONG` / `VA_WARMUP_BACKLOG`.
 * Gone with the in-app warmup product — see lib/posts/warmup-gate.ts.
 *
 * Historical Notification rows may still carry those `type` values; nothing
 * reads the type as a closed union, so they render as ordinary inbox rows.
 */

export async function notifyVaVideoScheduled(params: {
  creatorUserId: string;
  postId: string;
  videoLabel: string;
}): Promise<void> {
  const assignment = await prisma.vaAssignment.findUnique({
    where: { creatorUserId: params.creatorUserId },
    select: { vaUserId: true },
  });
  if (!assignment) return;

  const creator = await prisma.user.findUnique({
    where: { id: params.creatorUserId },
    select: { name: true },
  });
  const creatorName = creator?.name?.trim() || "A creator";
  const label = normalizeVideoLabel(params.videoLabel);
  const title = "Video scheduled";
  const body = `${creatorName} scheduled "${label}". Review warmup and posting prep.`;
  const linkUrl = "/va";
  const type = "VA_VIDEO_SCHEDULED";

  await createNotification({
    userId: assignment.vaUserId,
    type,
    title,
    body,
    linkUrl,
    dedupeKey: `va-scheduled:${params.postId}`,
  });
}

/**
 * Enqueue a notification email onto the OUTBOX (worker/email-outbox.ts drains
 * every 60s — fine for notification latency). Throws only on an enqueue (DB)
 * failure; delivery retries/fallback/alerting are the outbox worker's job.
 * messageKey = the Notification row id → exactly-once per notification, no
 * cross-notification collisions, and the outbox never double-sends on an
 * ambiguous provider outcome (these bodies are NOT idempotent auth codes).
 */
async function enqueueNotificationEmail(
  notificationId: string,
  to: string,
  subject: string,
  body: string,
  linkUrl?: string
): Promise<void> {
  // Absolute link via appUrl() — the worker replica that sends payout/earnings
  // notifications often lacks NEXTAUTH_URL, so the old `${NEXTAUTH_URL}${link}`
  // produced `undefined/creator/earnings` (dead link). appUrl() has the prod
  // fallback. Rendered through the shared branded email shell for consistency
  // with every other RippleUGC email (owner 2026-07-02).
  const href = linkUrl ? `${appUrl()}${linkUrl}` : null;
  const inner =
    emailEyebrow("RippleUGC") +
    emailHeading(escapeHtml(subject)) +
    emailParagraph(escapeHtml(body)) +
    (href ? emailButton(href, "View details") : "") +
    emailFootnote(
      "You're receiving this because of activity on your RippleUGC account.",
    );

  await enqueueEmail({
    messageKey: `notify-${notificationId}`,
    to,
    subject,
    html: emailShell(inner),
  });
}
