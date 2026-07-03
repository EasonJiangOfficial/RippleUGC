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
import { autoPingCreatorAlert, autoPingWin } from "@/lib/alerts/auto-ping";

interface CreateNotificationParams {
  userId: string;
  type: string;
  title: string;
  body: string;
  linkUrl?: string;
  /**
   * Skip the email side-channel and only write the in-app inbox row. Use this
   * for events ALREADY emailed elsewhere (the publish worker's outbox-backed
   * post-success/failure + warm-up emails) so the inbox entry doesn't trigger
   * a duplicate Resend email.
   */
  skipEmail?: boolean;
  /**
   * Per-event idempotency key. When set, a redelivery (worker/webhook retry)
   * that produces the same key is a no-op — the in-app row is unique on it and
   * the email side-channel is skipped on the collision. Use `event:id[:day]`.
   */
  dedupeKey?: string;
  /**
   * SOURCE org (brand/community) that owns the alerted entity — its brandId.
   * Threaded into the creator-directed Discord auto-ping so it resolves ONLY
   * that org's Discord + per-creator channel. ABSENT ⇒ no creator Discord ping
   * (fail safe: never fan an org-scoped alert out to the creator's other orgs).
   * Only relevant for the creator-directed routable types; ignored otherwise.
   */
  orgId?: string;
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

export async function createNotification(
  params: CreateNotificationParams,
): Promise<NotificationResult> {
  const { userId, type, title, body, linkUrl, skipEmail, dedupeKey, orgId } =
    params;

  let notificationId: string | undefined;
  try {
    const created = await prisma.notification.create({
      data: { userId, type, title, body, linkUrl, dedupeKey },
      select: { id: true },
    });
    notificationId = created.id;
  } catch (err) {
    // A dedupeKey collision (P2002) means this exact event was already
    // notified — treat as an idempotent no-op success and skip the email (it
    // was enqueued on the first pass). Makes the whole helper safe under
    // worker/webhook redelivery.
    if (
      dedupeKey &&
      typeof err === "object" &&
      err !== null &&
      (err as { code?: string }).code === "P2002"
    ) {
      return { ok: true, deduped: true };
    }
    // Visible failure — log type + userId but NEVER the body (may contain PII).
    const message = err instanceof Error ? err.message : "unknown error";
    console.error(
      `[notification-service] DB write failed type=${type} userId=${userId} err=${message}`,
    );
    return { ok: false, error: message };
  }

  // Best-effort creator-directed Discord auto-ping (Phase 2 alert routing).
  // Only routable creator types (roadmap/todo/campaign changes) map to a real
  // alert type; everything else short-circuits with ZERO extra work (no lookups)
  // via the null map result. The bodies for these types are MONEY-FREE by
  // construction (campaign/step name — never an earnings amount). The ping is
  // scoped to the SOURCE `orgId` (never the creator's other orgs) and lands only
  // in the creator's OWN channel — with no `orgId` it sends nothing (fail safe).
  // Never throws — a Discord problem can't break the notification.
  const creatorAlertType = creatorAlertTypeForNotification(type);
  if (creatorAlertType) {
    await autoPingCreatorAlert({
      recipientUserId: userId,
      orgId,
      alertType: creatorAlertType,
      title,
      body,
      linkUrl,
    }).catch(() => {});
  }

  // Inbox-only events (already emailed via the outbox) skip the side-channel.
  if (skipEmail) {
    return { ok: true, notificationId };
  }

  // Enqueue the email side-channel (best-effort, never crash the caller).
  // Rides the OUTBOX, not a direct send: notification bodies are arbitrary
  // one-off messages — NOT idempotent like auth codes — so they need the
  // outbox's exactly-once messageKey dedup + ambiguous-never-falls-back
  // semantics (Codex review of the direct-send port). The key is the
  // notification row id: exact per-notification, no cross-notification
  // collisions, and a caller-level retry of the same row can't double-send.
  let emailError: string | undefined;
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    // notificationId is always set here (the create-failure path returned
    // early), but TS can't see that through the try/catch — guard anyway.
    if (user?.email && notificationId) {
      await enqueueNotificationEmail(
        notificationId,
        user.email,
        title,
        body,
        linkUrl,
      );
    }
  } catch (emailErr) {
    emailError =
      emailErr instanceof Error ? emailErr.message : "unknown error";
    console.error(
      `[notification-service] Email enqueue failed type=${type} userId=${userId} err=${emailError}`,
    );
  }

  return {
    ok: true,
    notificationId,
    ...(emailError ? { emailError } : {}),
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
  /**
   * The paying org's id (brandId == its master-campaign userId). When set, a
   * "got paid" WIN is auto-pinged to that org's shared Wins channel (subject to
   * its alert routing). MONEY-SAFE: the shared-channel WIN names the creator +
   * "got paid" and NEVER the amount (the amount only appears in the creator's
   * OWN private notification/inbox row). Omitted → no WIN ping.
   */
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
  const result = await createNotification({
    userId: params.userId,
    type: "PAYOUT_SENT",
    title: "Payout on the way",
    body: `Your payout of ${formatAmount(params.amount, params.currency ?? "USD")} from ${brand} is on the way!`,
    linkUrl: params.linkUrl ?? "/creator/earnings",
  });

  // Best-effort "got paid" WIN to the org's SHARED Wins channel — the amount is
  // deliberately absent (only the creator's own inbox row above carries it), so
  // no earnings leak to a channel other creators can read. Never throws.
  if (params.brandId) {
    const who = params.creatorName ?? "A creator";
    await autoPingWin({
      orgId: params.brandId,
      alertType: "payout-sent",
      title: "A creator got paid 🎉",
      body: `${who} just got paid. Nice work!`,
    }).catch(() => {});
  }

  return result;
}

export async function notifyPayoutConfirmed(
  params: PayoutNotifyParams,
): Promise<NotificationResult> {
  const brand = params.brandName ?? "the brand";
  return createNotification({
    userId: params.userId,
    type: "PAYOUT_CONFIRMED",
    title: "Payout delivered",
    body: `Your payout of ${formatAmount(params.amount, params.currency ?? "USD")} from ${brand} has been delivered.`,
    linkUrl: params.linkUrl ?? "/creator/earnings",
  });
}

export async function notifyPayoutFailed(
  params: PayoutNotifyParams,
): Promise<NotificationResult> {
  const creator = params.creatorName ?? "the creator";
  const reason = params.reason ?? "Unknown error";
  return createNotification({
    userId: params.userId,
    type: "PAYOUT_FAILED",
    title: "Payout failed",
    body: `Payout to ${creator} failed: ${reason}`,
    linkUrl: params.linkUrl ?? "/brand/payments",
  });
}

// ─── Post / warm-up inbox notifications ───────────────────────────────────
// These events already email the user via the publish worker's email-outbox,
// so they create the in-app inbox row ONLY (skipEmail) — no duplicate email.

interface PostNotifyParams {
  userId: string;
  postId: string;
}

export async function notifyPostPublished(
  params: PostNotifyParams & { platforms?: readonly string[] },
): Promise<NotificationResult> {
  const list = params.platforms?.filter(Boolean) ?? [];
  const where = list.length ? ` to ${list.join(", ")}` : "";
  return createNotification({
    userId: params.userId,
    type: "POST_PUBLISHED",
    title: "Post published",
    body: `Your post just went live${where}.`,
    linkUrl: `/posts/${params.postId}`,
    skipEmail: true,
  });
}

export async function notifyPostFailed(
  params: PostNotifyParams & { reason?: string; partial?: boolean },
): Promise<NotificationResult> {
  const lead = params.partial ? "Your post only partially published" : "Your post failed to publish";
  return createNotification({
    userId: params.userId,
    type: "POST_FAILED",
    title: params.partial ? "Post partially published" : "Post failed to publish",
    body: params.reason ? `${lead}: ${params.reason}` : `${lead}. Open it to retry.`,
    linkUrl: `/posts/${params.postId}`,
    skipEmail: true,
  });
}

/**
 * The TikTok active-creator cap auto-retry exhausted its budget (~5 days of
 * ~24h-spaced replays) and the target is left FAILED. The creator was already
 * told the post failed at initial publish; this is the "we kept trying and
 * TikTok is still over its limit" follow-up so they know it won't self-heal.
 * In-app inbox only (skipEmail) — the message is informational, not urgent.
 */
export async function notifyCapRetryGaveUp(
  params: PostNotifyParams,
): Promise<NotificationResult> {
  return createNotification({
    userId: params.userId,
    type: "POST_FAILED",
    title: "TikTok post couldn't be published",
    body:
      "We retried your TikTok post automatically for ~5 days, but TikTok's " +
      "publishing app is still over its daily limit. Open the post to try again later.",
    linkUrl: `/posts/${params.postId}`,
    skipEmail: true,
  });
}

export async function notifyWarmupReminder(
  params: PostNotifyParams & { accountCount: number },
): Promise<NotificationResult> {
  const n = params.accountCount;
  return createNotification({
    userId: params.userId,
    type: "WARMUP_REMINDER",
    title: "Warm up: your post goes live soon",
    body: `Warm up ${n} account${n === 1 ? "" : "s"} now (scroll & engage for a few minutes) so your post performs better when it publishes.`,
    linkUrl: `/posts/${params.postId}`,
    skipEmail: true,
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
  return createNotification({
    userId,
    type: overdue ? "ROADMAP_STEP_OVERDUE" : "ROADMAP_STEP_DUE",
    title: overdue ? "Roadmap step overdue" : "Roadmap step due today",
    body: overdue
      ? `"${stepTitle}" is past due — open your roadmap to complete it.`
      : `"${stepTitle}" is due today — open your roadmap to complete it.`,
    linkUrl: "/community/roadmap",
    skipEmail: true,
    dedupeKey: `roadmap-${overdue ? "overdue" : "due"}:${stepId}:${userId}`,
    orgId,
  });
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
  return createNotification({
    userId,
    type: overdue ? "TODO_OVERDUE" : "TODO_DUE",
    title: overdue ? "To-do overdue" : "To-do due today",
    body: overdue
      ? `Your to-do "${title}" is past due — open your dashboard to complete it.`
      : `Your to-do "${title}" is due today — open your dashboard to complete it.`,
    linkUrl: "/community/dashboard",
    skipEmail: true,
    dedupeKey: `todo-${overdue ? "overdue" : "due"}:${todoId}:${dueDay}`,
    orgId,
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
  for (const r of params.recipients) {
    // createNotification is non-throwing (best-effort) — a bad row must not
    // abort the fan-out to the remaining creators.
    await createNotification({
      userId: r.userId,
      type: "CAMPAIGN_PAY_UPDATED",
      title: "Campaign pay terms updated",
      body: `The pay terms for "${params.campaignName}" were updated. Open the campaign to review your earnings terms.`,
      linkUrl: "/campaigns",
      skipEmail: !r.emailOnCampaignUpdates,
      dedupeKey: `campaign-pay:${params.campaignId}:${r.userId}:${day}`,
      orgId: params.orgId,
    });
  }
}

export async function notifyCampaignRetired(params: {
  recipients: ReadonlyArray<CampaignChangeRecipient>;
  campaignId: string;
  campaignName: string;
  /** The campaign's owning brand/community id — scopes the Discord auto-ping. */
  orgId?: string;
}): Promise<void> {
  for (const r of params.recipients) {
    await createNotification({
      userId: r.userId,
      type: "CAMPAIGN_RETIRED",
      title: "Campaign retired",
      body: `"${params.campaignName}" has been retired. Your existing posts, views and earnings stay intact, but it's no longer accepting new posts.`,
      linkUrl: "/campaigns",
      skipEmail: !r.emailOnCampaignUpdates,
      dedupeKey: `campaign-retired:${params.campaignId}:${r.userId}`,
      orgId: params.orgId,
    });
  }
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
