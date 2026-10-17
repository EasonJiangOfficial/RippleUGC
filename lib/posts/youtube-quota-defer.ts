/**
 * Defer a YouTube upload that hit the daily upload quota to just after the
 * next reset, instead of failing it for good.
 *
 * WHAT THE LIMIT IS (measured 2026-09-30 from production PostLog rows)
 * ─────────────────────────────────────────────────────────────────────
 * Every failure is Google's `429 ... limit 'Video Uploads per day'` on ONE
 * Google Cloud project that is NOT Ripple's (its project number matches neither
 * our OAuth client nor our API key) — it is Post for Me's shared YouTube app.
 * It counts UPLOADS, not Data API units, so none of Ripple's own reads can
 * spend it. It resets at midnight America/Los_Angeles. The failure happens at
 * "start resumable upload session", so no bytes reached YouTube: a replay
 * cannot double-post, and `retryPublishTarget` additionally adopts any PFM post
 * that did go live before re-posting.
 *
 * YOUTUBE_DIRECT accounts (Ripple's OWN project — lib/providers/youtube-rollout.ts)
 * hit the same metric with the same body, at the same step: the resumable
 * session init in lib/posting/youtube.ts, before any byte is sent. The publish
 * paths classify it with the same `isYouTubeUploadQuotaError` (the axios body
 * rides in the message they test), so it is deferred here exactly the same way.
 *
 * HOW
 * ───
 * Writes `PostTarget.autoRetryAt` = next midnight PT + a small buffer. The
 * existing auto-retry sweep (lib/posts/cap-retry-sweep.ts, every 5 min AND at
 * worker boot) replays it through `retryPublishTarget`, whose quota branch
 * calls this again if the quota is still full — so re-deferral is automatic.
 *
 * BOUNDED by time, not by `autoRetryCount` (that counter is shared with the
 * transient-retry budget): once the next reset is more than
 * {@link YOUTUBE_QUOTA_MAX_DEFER_MS} past the post's scheduled time we stop and
 * report `exhausted`, leaving the target FAILED with its manual Retry.
 */
import { prisma } from "@/lib/prisma";
import { providerSupportsAutoRetry } from "@/lib/posts/transient-retry";

/**
 * Providers a quota deferral may replay. Wider than the transient auto-retry
 * set ({@link providerSupportsAutoRetry}), and safely so: that set excludes the
 * DIRECT providers because a direct publish whose response was lost may have
 * posted. A quota refusal is not that — Google answered, at session init, and
 * nothing was uploaded.
 */
function providerSupportsQuotaDeferral(provider: string | null | undefined): boolean {
  return provider === "YOUTUBE_DIRECT" || providerSupportsAutoRetry(provider);
}

const PACIFIC = "America/Los_Angeles";

/** Past the reset so the attempt lands after Google's counter has rolled. */
export const YOUTUBE_QUOTA_RESET_BUFFER_MS = 5 * 60 * 1000;

/** Stop deferring once the post would go out this long after its slot. */
export const YOUTUBE_QUOTA_MAX_DEFER_MS = 3 * 24 * 60 * 60 * 1000;

/** UTC offset (minutes, e.g. -420 for PDT) of Pacific time at `ms`. */
function pacificOffsetMinutes(ms: number): number {
  const name = new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC,
    timeZoneName: "shortOffset",
  })
    .formatToParts(new Date(ms))
    .find((p) => p.type === "timeZoneName")!.value; // "GMT-7"
  const m = /GMT([+-]\d+)(?::(\d+))?/.exec(name);
  if (!m) return 0;
  const h = Number(m[1]);
  return h * 60 + Math.sign(h) * Number(m[2] ?? 0);
}

/**
 * The next midnight America/Los_Angeles strictly after `now` (no buffer).
 * DST-safe: midnight is never inside a transition (they happen at 02:00), so
 * the offset read one PST-hour after UTC midnight is midnight's own offset.
 */
export function nextYouTubeQuotaResetAt(now: number = Date.now()): Date {
  const [y, mo, d] = new Intl.DateTimeFormat("en-CA", { timeZone: PACIFIC })
    .format(new Date(now))
    .split("-")
    .map(Number);
  const utcMidnightNextDay = Date.UTC(y, mo - 1, d + 1);
  const offset = pacificOffsetMinutes(utcMidnightNextDay + 8 * 3600_000);
  return new Date(utcMidnightNextDay - offset * 60_000);
}

export interface YouTubeQuotaDeferral {
  scheduled: boolean;
  nextAt: Date | null;
  /** Eligible in kind but past the defer window — caller tells the creator. */
  exhausted: boolean;
}

/**
 * Queue the target for just after the next quota reset. Idempotent: a pending
 * future `autoRetryAt` is reported, not rewritten, and the write is a
 * conditional `updateMany`, so two concurrent callers queue ONE retry.
 */
export async function scheduleYouTubeQuotaDeferral(
  targetId: string,
  now: number = Date.now(),
): Promise<YouTubeQuotaDeferral> {
  const none = { scheduled: false, nextAt: null, exhausted: false };
  const target = await prisma.postTarget.findUnique({
    where: { id: targetId },
    select: {
      status: true,
      autoRetryAt: true,
      connectedAccount: { select: { provider: true } },
      scheduledPost: { select: { scheduledAt: true } },
    },
  });
  if (!target || target.status !== "FAILED") return none;
  if (!providerSupportsQuotaDeferral(target.connectedAccount?.provider)) return none;

  if (target.autoRetryAt && target.autoRetryAt.getTime() > now) {
    return { scheduled: false, nextAt: target.autoRetryAt, exhausted: false };
  }

  const nextAt = new Date(
    nextYouTubeQuotaResetAt(now).getTime() + YOUTUBE_QUOTA_RESET_BUFFER_MS,
  );
  const slot = target.scheduledPost?.scheduledAt?.getTime() ?? now;
  if (nextAt.getTime() - slot > YOUTUBE_QUOTA_MAX_DEFER_MS) {
    return { scheduled: false, nextAt: null, exhausted: true };
  }

  const claimed = await prisma.postTarget.updateMany({
    where: {
      id: targetId,
      status: "FAILED",
      OR: [{ autoRetryAt: null }, { autoRetryAt: { lte: new Date(now) } }],
    },
    data: { autoRetryAt: nextAt },
  });
  if (claimed.count === 0) return none;
  return { scheduled: true, nextAt, exhausted: false };
}

/** "12:05 AM Pacific on Sep 30" */
function pacificWhen(at: Date): string {
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC,
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC,
    month: "short",
    day: "numeric",
  }).format(at);
  return `${time} Pacific on ${day}`;
}

/** Activity-Log copy once the deferral is queued. */
export function youtubeQuotaDeferredMessage(label: string, nextAt: Date): string {
  return (
    `YouTube's daily upload limit for Ripple's YouTube app was used up, so ${label} is waiting for the reset. ` +
    `Ripple will post it automatically at about ${pacificWhen(nextAt)}. ` +
    `Nothing is wrong with your channel or your video, and there is nothing you need to do.`
  );
}

/** Activity-Log copy when the defer window is spent. */
export function youtubeQuotaGaveUpMessage(label: string): string {
  return (
    `YouTube's daily upload limit for Ripple's YouTube app stayed full for several days, so Ripple stopped retrying ${label} on its own. ` +
    `Nothing is wrong with your channel or your video. Press Retry to send it again.`
  );
}

/**
 * The one call every publish path makes on a YouTube upload-quota failure:
 * queue the deferral and write the matching Activity-Log line. Best-effort —
 * a scheduling hiccup must never change the publish outcome.
 */
export async function deferYouTubeQuotaTarget(
  targetId: string,
  label: string,
  log: (level: "INFO" | "WARN", message: string) => Promise<unknown>,
  now: number = Date.now(),
): Promise<YouTubeQuotaDeferral | null> {
  try {
    const sched = await scheduleYouTubeQuotaDeferral(targetId, now);
    if (sched.scheduled && sched.nextAt) {
      await log("INFO", youtubeQuotaDeferredMessage(label, sched.nextAt));
    } else if (sched.exhausted) {
      await log("WARN", youtubeQuotaGaveUpMessage(label));
    }
    return sched;
  } catch (e) {
    console.error(
      `[youtube-quota] failed to defer target ${targetId}:`,
      e instanceof Error ? e.message : e,
    );
    return null;
  }
}
