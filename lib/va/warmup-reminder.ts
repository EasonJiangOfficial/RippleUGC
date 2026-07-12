/**
 * ULTRA per-post VA warmup reminders — delayed BullMQ jobs that notify the
 * assigned VA to warm a creator's accounts before/after each scheduled post.
 *
 * DISTINCT from lib/va/warmup-queue.ts (daily human checklist). The automated
 * warmup bot (warmupQueue / worker/warmup.ts) it was once contrasted with was
 * REMOVED 2026-07-12 (owner decision — VAs do warmups, not a bot).
 */
import type { Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notification-service";
import { enqueueEmail } from "@/lib/email/outbox";
import { appUrl } from "@/lib/email/app-url";
import {
  emailShell,
  emailEyebrow,
  emailHeading,
  emailButton,
} from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";
import {
  EFFECTIVE_PLAN_SELECT,
  effectivePlan,
  type EffectivePlanUser,
} from "@/lib/plan";
import {
  vaWarmupReminderQueue,
  vaWarmupReminderJobId,
  type VaWarmupReminderKind,
  type VaWarmupReminderJobData,
} from "@/lib/queue";

export { vaWarmupReminderJobId };
export type { VaWarmupReminderKind };

function firstName(name: string | null | undefined): string {
  return name?.trim().split(/\s+/)[0] || "there";
}

function formatPlatform(platform: string): string {
  if (platform === "INSTAGRAM") return "Instagram";
  if (platform === "TIKTOK") return "TikTok";
  return platform;
}

/**
 * Enqueue a delayed VA warmup reminder. No-ops when runAt is in the past.
 * BullMQ treats duplicate jobIds as a no-op (idempotent per post × kind).
 */

export async function cancelVaWarmupReminderJobs(postId: string): Promise<void> {
  for (const kind of ["pre", "post"] as const) {
    try {
      const job = await vaWarmupReminderQueue.getJob(
        vaWarmupReminderJobId(postId, kind),
      );
      if (job) await job.remove();
    } catch {
      // Job not found or already completed — not an error condition.
    }
  }
}

export async function enqueueVaWarmupReminder(
  postId: string,
  runAt: Date,
  kind: VaWarmupReminderKind,
  now: number = Date.now(),
): Promise<void> {
  const delayMs = runAt.getTime() - now;
  if (delayMs <= 0) return;
  await vaWarmupReminderQueue.add(
    "va-warmup-reminder",
    { scheduledPostId: postId, kind } satisfies VaWarmupReminderJobData,
    { delay: delayMs, jobId: vaWarmupReminderJobId(postId, kind) },
  );
}

async function loadPrePostScrollMin(): Promise<number> {
  const settings = await prisma.siteSettings.findUnique({
    where: { id: "default" },
    select: { prePostScrollMin: true },
  });
  return settings?.prePostScrollMin ?? 5;
}

/**
 * Fixed settle delay (ms) between publish and the POST warmup reminder.
 *
 * The POST warmup window is `[slot, slot + warmupPostMin]` and its length is
 * driven by VaProfile.workingHours.postPostScrollMin (default 5 min). The
 * reminder delay MUST NOT be sourced from any value whose default equals that
 * window length: with the old `SiteSettings.postPostScrollMin` (also default 5)
 * the reminder fired at `publishInstant + 5min >= slot + 5min = windowEnd`, i.e.
 * always AT or AFTER the window closed — by which point the 60s sweep has
 * already flipped the still-unclaimed task to the terminal MISSED status, so the
 * nudge could never be acted on. A small fixed settle instead lands the reminder
 * near the window START, leaving the VA the bulk of the window to claim/complete
 * before the sweep (refuter 1.3).
 */
const POST_WARMUP_REMINDER_SETTLE_MS = 60_000;

/**
 * Schedule pre + post VA reminders for an ULTRA creator's post.
 * No-ops when the creator is not ULTRA or has no VA assigned.
 *
 * `opts.preLeadMin` — the pre-warmup lead (minutes before the slot) the caller
 * already resolved. When provided it is used VERBATIM so the reminder fires at
 * exactly the PRE warmup task's windowStart (slot − warmupPreMin); when omitted
 * the legacy SiteSettings.prePostScrollMin lookup is used so other callers are
 * unaffected. `opts.postLeadMin` is reserved for symmetry — the POST reminder is
 * enqueued after publish (enqueueVaPostWarmupReminderAfterPublish), not here.
 */
export async function scheduleVaWarmupRemindersForUltraPost(
  postId: string,
  scheduledAt: Date,
  creatorUserId: string,
  now: number = Date.now(),
  opts?: { preLeadMin?: number; postLeadMin?: number },
): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: creatorUserId },
    select: EFFECTIVE_PLAN_SELECT,
  });
  if (!user || effectivePlan(user as EffectivePlanUser) !== "ULTRA") return;

  const assignment = await prisma.vaAssignment.findUnique({
    where: { creatorUserId },
    select: { vaUserId: true },
  });
  if (!assignment) return;

  const preMin = opts?.preLeadMin ?? (await loadPrePostScrollMin());

  const preRunAt = new Date(scheduledAt.getTime() - preMin * 60_000);
  if (preRunAt.getTime() > now) {
    await enqueueVaWarmupReminder(postId, preRunAt, "pre", now);
  }
}

/**
 * Enqueue the post-publish VA warmup reminder immediately after go-live.
 * Fires a small fixed settle after publish (POST_WARMUP_REMINDER_SETTLE_MS) so
 * it lands near the START of the `[slot, slot + warmupPostMin]` window — NOT at
 * its tail — giving the VA time to claim/complete before the MISSED sweep.
 */
export async function enqueueVaPostWarmupReminderAfterPublish(
  postId: string,
  creatorUserId: string,
  now: number = Date.now(),
): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: creatorUserId },
    select: EFFECTIVE_PLAN_SELECT,
  });
  if (!user || effectivePlan(user as EffectivePlanUser) !== "ULTRA") return;

  const assignment = await prisma.vaAssignment.findUnique({
    where: { creatorUserId },
    select: { vaUserId: true },
  });
  if (!assignment) return;

  const runAt = new Date(now + POST_WARMUP_REMINDER_SETTLE_MS);
  await enqueueVaWarmupReminder(postId, runAt, "post", now);
}

interface VaWarmupReminderContext {
  vaUserId: string;
  vaEmail: string | null;
  vaName: string | null;
  creatorName: string | null;
  campaignName: string;
  scheduledAt: Date;
  accounts: { platform: string; username: string }[];
}

async function loadReminderContext(
  postId: string,
): Promise<VaWarmupReminderContext | null> {
  const post = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: {
      userId: true,
      scheduledAt: true,
      campaign: { select: { name: true } },
      user: { select: { name: true, ...EFFECTIVE_PLAN_SELECT } },
      targets: {
        select: {
          connectedAccount: {
            select: { platform: true, username: true },
          },
        },
      },
    },
  });
  if (!post) return null;

  // (VA-3) Re-assert the ULTRA entitlement at FIRE time, not just at enqueue. A
  // delayed reminder can fire minutes/hours after it was scheduled — if the
  // creator downgraded (or their trial lapsed) in between, VA warmup is no longer
  // a paid feature and the reminder must NOT go out. effectivePlan() folds in the
  // trial/Stripe state, so this catches a lapse the raw `plan` column would miss.
  if (effectivePlan(post.user as EffectivePlanUser) !== "ULTRA") {
    console.warn(
      `[va-warmup-reminder] skipping ${postId}: creator ${post.userId} is no longer ULTRA at fire time`,
    );
    return null;
  }

  const assignment = await prisma.vaAssignment.findUnique({
    where: { creatorUserId: post.userId },
    select: {
      vaUserId: true,
      va: { select: { email: true, name: true } },
    },
  });
  if (!assignment) return null;

  const seen = new Set<string>();
  const accounts = post.targets
    .map((t) => t.connectedAccount)
    .filter((a): a is { platform: Platform; username: string } => a != null)
    .filter((a) => a.platform === "INSTAGRAM" || a.platform === "TIKTOK")
    .filter((a) => {
      const key = `${a.platform}:${a.username}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  return {
    vaUserId: assignment.vaUserId,
    vaEmail: assignment.va.email,
    vaName: assignment.va.name,
    creatorName: post.user.name,
    campaignName: post.campaign?.name ?? "Scheduled post",
    scheduledAt: post.scheduledAt,
    accounts,
  };
}

function renderVaWarmupReminderEmail(
  ctx: VaWarmupReminderContext,
  kind: VaWarmupReminderKind,
  postId: string,
): { subject: string; html: string; messageKey: string } {
  const creator = escapeHtml(ctx.creatorName?.trim() || "your creator");
  const campaign = escapeHtml(ctx.campaignName);
  const when =
    kind === "pre"
      ? "before the post goes live"
      : "after the post has published";
  const accountLines =
    ctx.accounts.length > 0
      ? `<ul style="margin:0 0 16px;padding-left:20px;color:#374151;">${ctx.accounts
          .map(
            (a) =>
              `<li><strong>${escapeHtml(formatPlatform(a.platform))}</strong> @${escapeHtml(a.username)}</li>`,
          )
          .join("")}</ul>`
      : `<p style="color:#6b7280;margin:0 0 16px;">Open the creator's connected Instagram/TikTok accounts and scroll for a few minutes.</p>`;

  const subject =
    kind === "pre"
      ? `Warm up ${creator} — post in ~${Math.max(1, Math.round((ctx.scheduledAt.getTime() - Date.now()) / 60_000))} min`
      : `Post-publish warmup for ${creator}`;

  const messageKey = `ultra-va-warmup-${kind}:${postId}`;
  // Deep-link to the runsheet task row (id="task-{postId}"), not the times-less
  // dashboard (ultra-workflow-v2.md §3).
  const url = `${appUrl()}/va/today#task-${postId}`;

  return {
    subject,
    messageKey,
    html: emailShell(
      `${emailEyebrow("Ultra VA")}
       ${emailHeading(kind === "pre" ? "Pre-post warmup" : "Post-publish warmup")}
       <p style="color:#374151;margin:0 0 16px;line-height:1.55;font-size:15px;">Hi ${escapeHtml(firstName(ctx.vaName))}, warm up <strong>${creator}</strong>'s accounts ${when} for <strong>${campaign}</strong>.</p>
       ${accountLines}
       ${emailButton(url, "Open runsheet")}`,
      560,
    ),
  };
}

/**
 * Worker handler: notify the assigned VA (in-app + email) for a reminder job.
 */
export async function processVaWarmupReminderJob(
  postId: string,
  kind: VaWarmupReminderKind,
): Promise<void> {
  const post = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: { status: true },
  });
  if (!post) return;

  if (kind === "pre" && post.status !== "SCHEDULED") return;
  if (
    kind === "post" &&
    post.status !== "PUBLISHED" &&
    post.status !== "PARTIALLY_PUBLISHED"
  ) {
    return;
  }

  const ctx = await loadReminderContext(postId);
  if (!ctx) return;

  const dedupeKey = `ultra-va-warmup-${kind}:${postId}`;
  const title =
    kind === "pre"
      ? `Warm up before ${ctx.creatorName?.trim() || "creator"} posts`
      : `Warm up after ${ctx.creatorName?.trim() || "creator"} posted`;
  const body =
    kind === "pre"
      ? `${ctx.campaignName} goes live soon — open their IG/TikTok accounts and scroll before publish.`
      : `${ctx.campaignName} just published — scroll their IG/TikTok accounts post-publish.`;

  await createNotification({
    userId: ctx.vaUserId,
    type: "VA_WARMUP_REMINDER",
    title,
    body,
    linkUrl: `/va/today#task-${postId}`,
    dedupeKey,
    skipEmail: true,
  });

  if (ctx.vaEmail) {
    const { subject, html, messageKey } = renderVaWarmupReminderEmail(
      ctx,
      kind,
      postId,
    );
    await enqueueEmail({
      messageKey,
      to: ctx.vaEmail,
      subject,
      html,
    });
  }
}
