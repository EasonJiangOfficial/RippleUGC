/**
 * Scheduling policy for auto-retrying a target that FAILED with a TRANSIENT
 * provider error (a PFM 5xx / 429 / network blip on the publish call).
 *
 * WHY
 * ───
 * A 5xx on the NON-IDEMPOTENT PFM create is deliberately NOT retried inline
 * (lib/providers/pfm-request.ts `shouldRetry: isPfm429` — an inline re-POST
 * could double-post an ambiguously-created batch). When the orphan-adoption
 * check then finds nothing on PFM, the publish path marks the targets FAILED
 * and the BullMQ job completes — so BullMQ's own `attempts` never fire and
 * NOTHING retried the post automatically. A creator whose post hit a
 * few-minute provider outage (e.g. PFM's frontline gateway returning
 * `err:frontline:upstream:bad_gateway`) had to come back and click Retry by
 * hand. This module closes that gap by scheduling a bounded automatic retry.
 *
 * HOW
 * ───
 * Reuses the SAME `PostTarget.autoRetryAt` / `autoRetryCount` columns and the
 * SAME worker sweep (lib/posts/cap-retry-sweep.ts, every 5 min) that the
 * TikTok cap auto-retry uses. The sweep replays due targets through
 * {@link import("./retry-publish").retryPublishTarget}, whose atomic
 * FAILED→PUBLISHING claim + PFM external_id adoption make a replay unable to
 * double-post. `retryPublishTarget`'s transient branch calls back into
 * {@link scheduleTransientRetryIfEligible} when a replay fails transiently
 * again, so retries continue (with escalating spacing) until the budget is
 * spent.
 *
 * DOUBLE-POST SAFETY
 * ──────────────────
 * Eligibility requires `providerPostId === null`: after the publish path's
 * orphan-adoption check that means PFM provably created NOTHING for this
 * target, so a re-publish cannot duplicate a live post. (A transient error
 * AFTER PFM accepted the post never reaches FAILED at all — the publish paths
 * leave those PUBLISHING for the reconciliation cron via
 * `shouldLeavePublishing`.) On top of that, the sweep's autoRetryAt→null claim
 * and retryPublishTarget's FAILED→PUBLISHING claim each serialize concurrent
 * replays.
 *
 * WHAT IS NEVER AUTO-RETRIED
 * ──────────────────────────
 * Permanent failures: any non-429 4xx (validation, auth), token-refresh
 * failures, PFM-reported publish failures (content rejection), and any
 * non-axios error — {@link isTransientPublishError} returns false for all of
 * them, so they stay FAILED for a human.
 *
 * BUDGET NOTE
 * ───────────
 * `autoRetryCount` is shared with the TikTok cap auto-retry (MAX 5 there,
 * {@link MAX_TRANSIENT_AUTO_RETRIES} here). A target that burns attempts in
 * one mode has fewer left in the other — deliberately conservative: the total
 * number of automatic replays for a target stays bounded no matter how the
 * failure modes interleave.
 *
 * Imports ONLY prisma, the pure pfm-backoff classifier, and the notification
 * helper (no `retry-publish`) so `retry-publish` can import it without a
 * cycle — mirrors cap-retry.ts.
 */
import { prisma } from "@/lib/prisma";
import { isRetryablePfmError } from "@/lib/providers/pfm-backoff";
import { notifyPublishAutoRetryGaveUp } from "@/lib/notification-service";

/**
 * Hard ceiling on the automatic-retry budget. An env override can LOWER the
 * budget (down to 0 = disabled) but never raise it above this — an
 * over-generous `PUBLISH_TRANSIENT_MAX_AUTO_RETRIES=10` must not turn a
 * bounded outage recovery into an unbounded replay loop.
 */
const TRANSIENT_AUTO_RETRY_HARD_MAX = 3;

/**
 * Max number of AUTOMATIC retries for a transiently-failed target. Three
 * attempts with the escalating delays below span roughly 10m + 20m + 40m —
 * enough to ride out a multi-minute-to-an-hour provider outage without
 * hammering a provider that is clearly down. Overridable via
 * `PUBLISH_TRANSIENT_MAX_AUTO_RETRIES`, clamped to
 * [0, {@link TRANSIENT_AUTO_RETRY_HARD_MAX}].
 */
export const MAX_TRANSIENT_AUTO_RETRIES = ((): number => {
  const n = Number(process.env.PUBLISH_TRANSIENT_MAX_AUTO_RETRIES);
  return Number.isInteger(n) && n >= 0
    ? Math.min(n, TRANSIENT_AUTO_RETRY_HARD_MAX)
    : TRANSIENT_AUTO_RETRY_HARD_MAX;
})();

/**
 * Base delay before the FIRST automatic attempt. Long enough that a blip has
 * cleared and short enough that a scheduled post still lands near its slot.
 * Doubles per attempt (see {@link transientRetryDelayMs}). Overridable via
 * `PUBLISH_TRANSIENT_RETRY_DELAY_MS` (tests shorten it).
 */
export const TRANSIENT_RETRY_BASE_DELAY_MS = ((): number => {
  const n = Number(process.env.PUBLISH_TRANSIENT_RETRY_DELAY_MS);
  return Number.isFinite(n) && n > 0 ? n : 10 * 60 * 1000;
})();

/** Ceiling on any single wait so a misconfigured base can't defer for days. */
export const TRANSIENT_RETRY_MAX_DELAY_MS = 60 * 60 * 1000;

/**
 * Wait before the next attempt given how many automatic retries have already
 * been scheduled: base × 2^n, capped. Defaults: 10m → 20m → 40m.
 */
export function transientRetryDelayMs(retriesAlreadyScheduled: number): number {
  const n = Math.max(0, Math.floor(retriesAlreadyScheduled));
  const raw = TRANSIENT_RETRY_BASE_DELAY_MS * 2 ** n;
  return Math.min(TRANSIENT_RETRY_MAX_DELAY_MS, raw);
}

/**
 * True when a publish error is worth an AUTOMATIC retry: an axios 429 / 5xx /
 * network-layer error against the provider. False for every other 4xx
 * (validation, expired token, permissions) and for any non-axios error (our
 * own invariants, PFM-reported content failures) — those can't succeed on a
 * blind retry and must stay FAILED for a human.
 */
export function isTransientPublishError(err: unknown): boolean {
  return isRetryablePfmError(err);
}

/**
 * Providers whose publish path records an upstream operation id (providerPostId)
 * that the retry path can look up and ADOPT (findExistingPfmPostByExternalId +
 * getPostForMePublishStatus). The `providerPostId === null` double-post guard in
 * {@link scheduleTransientRetryIfEligible} ONLY protects these providers.
 *
 * WHY THIS GATE EXISTS: `onProviderPostCreated` — the only thing that records a
 * providerPostId — is called exclusively by POST_FOR_ME. The DIRECT providers
 * (META_DIRECT / TIKTOK_DIRECT / YOUTUBE_DIRECT) publish through our own platform
 * apps and NEVER record an upstream id, so their null-guard is structurally
 * vacuous. A DIRECT `/media_publish` that SUCCEEDS but whose HTTP response is
 * lost lands the target FAILED with providerPostId null — "eligible" by the old
 * guard — and an auto-retry would publish a SECOND copy. So auto-retry is gated
 * to orphan-adoptable providers only; a DIRECT failure stays FAILED with the
 * caller's ERROR log for a human to decide via manual Retry.
 */
const AUTO_RETRY_ELIGIBLE_PROVIDERS: ReadonlySet<string> = new Set(["POST_FOR_ME"]);

/**
 * True when `provider` is safe to AUTOMATICALLY retry — i.e. it records an
 * upstream op id so the null-guard actually prevents a double-publish. Anything
 * else (DIRECT providers, an unknown/absent provider) is auto-retry-ineligible.
 */
export function providerSupportsAutoRetry(
  provider: string | null | undefined,
): boolean {
  return provider != null && AUTO_RETRY_ELIGIBLE_PROVIDERS.has(provider);
}

export interface TransientRetrySchedule {
  /** True iff a new automatic attempt was scheduled by this call. */
  scheduled: boolean;
  /** When the next attempt is due (null when not scheduled). */
  nextAt: Date | null;
  /**
   * True when the target WAS eligible in kind (still FAILED, no
   * providerPostId) but its automatic-retry budget is spent — the caller
   * should surface a final "we gave up, retry manually" signal exactly once.
   */
  exhausted: boolean;
}

/**
 * Schedule the next automatic transient-retry for a target IF it is eligible.
 *
 * Eligible means: still FAILED (never resurrect one that has since published /
 * been cancelled / is mid-flight), NO providerPostId (PFM provably created
 * nothing → a retry cannot double-post), and automatic budget remaining. When
 * the budget is spent we clear any stale `autoRetryAt` and report
 * `exhausted: true` so the caller can alert once.
 */
export async function scheduleTransientRetryIfEligible(
  targetId: string,
  now: number = Date.now(),
): Promise<TransientRetrySchedule> {
  const none: TransientRetrySchedule = {
    scheduled: false,
    nextAt: null,
    exhausted: false,
  };

  // max=0 FULLY DISABLES the feature: it must neither auto-retry NOR report
  // `exhausted`. Reporting exhausted here would make every caller fire the
  // "we gave up, retry manually" give-up signal for a feature that never
  // engaged — the exact false alarm this guard prevents. Short-circuit BEFORE
  // the DB read (nothing this path could have scheduled exists) and never touch
  // `autoRetryAt` (a stale value can only come from the SEPARATE cap-retry
  // feature, which owns its own clearing). max>0 semantics are untouched: the
  // `>=` budget check below still reports exhausted once the count is spent.
  if (MAX_TRANSIENT_AUTO_RETRIES <= 0) return none;

  const target = await prisma.postTarget.findUnique({
    where: { id: targetId },
    select: {
      status: true,
      autoRetryCount: true,
      providerPostId: true,
      connectedAccount: { select: { provider: true } },
    },
  });

  if (!target || target.status !== "FAILED") return none;

  // PROVIDER CAPABILITY GATE (double-publish safety — see
  // AUTO_RETRY_ELIGIBLE_PROVIDERS). The providerPostId null-guard below only
  // protects providers that record an upstream op id. A DIRECT provider records
  // none, so auto-retrying its transiently-FAILED target risks a SECOND live
  // post. Never auto-schedule those (return `none`, NOT `exhausted` — retries
  // never engaged, so there is nothing to "give up" on); the caller already
  // logged the ERROR and the target stays FAILED for a human to retry manually.
  if (!providerSupportsAutoRetry(target.connectedAccount?.provider)) return none;

  // A recorded providerPostId means a PFM post may exist for this target —
  // the manual-retry path knows how to adopt it safely, but an automatic
  // replay must never risk it. Leave it for a human.
  if (target.providerPostId) return none;

  if (target.autoRetryCount >= MAX_TRANSIENT_AUTO_RETRIES) {
    // Budget spent — clear any stale schedule so the sweep won't pick it up
    // again, and leave it FAILED for a manual retry.
    await prisma.postTarget.update({
      where: { id: targetId },
      data: { autoRetryAt: null },
    });
    return { scheduled: false, nextAt: null, exhausted: true };
  }

  const nextAt = new Date(now + transientRetryDelayMs(target.autoRetryCount));
  await prisma.postTarget.update({
    where: { id: targetId },
    data: { autoRetryAt: nextAt, autoRetryCount: { increment: 1 } },
  });
  return { scheduled: true, nextAt, exhausted: false };
}

/** Params for {@link notifyTransientRetryExhausted}. */
export interface TransientRetryExhaustedParams {
  userId: string;
  /** ScheduledPost id — the Activity-Log + notification link target. */
  postId: string;
  /** The exhausted PostTarget — dedupe key for the give-up notification. */
  targetId: string;
  /** "<PLATFORM> @<username>" for the human-readable Activity-Log line. */
  label: string;
}

/**
 * Fire the ONE-TIME "automatic retries exhausted — act manually" signals for a
 * target whose transient-retry budget is spent: a WARN Activity-Log line plus
 * the in-app give-up notification.
 *
 * Shared by EVERY path that can observe {@link TransientRetrySchedule}'s
 * `exhausted` flag — the batch-publish create-failure catch, the worker
 * per-target catch, and the manual retry-publish path — so a creator is told
 * exactly once no matter which path spent the last attempt. The notification
 * is dedupe-keyed per target (see {@link notifyPublishAutoRetryGaveUp}), so a
 * manual Retry that hits the same already-spent budget can't spam the inbox.
 *
 * Best-effort end-to-end: both the log write and the notification swallow their
 * own errors, so a notification hiccup can never change a publish/retry
 * outcome. Callers therefore need not wrap this in their own try/catch.
 */
export async function notifyTransientRetryExhausted(
  params: TransientRetryExhaustedParams,
): Promise<void> {
  const { userId, postId, targetId, label } = params;

  // Single source of truth for the WARN copy — also used as the dedupe probe
  // below, so the lookup and the write can never drift apart. The label is
  // per-target (PLATFORM @username, unique within a post), so this string
  // uniquely identifies THIS target's exhaustion line in the Activity Log.
  const exhaustionMessage = `We retried ${label} automatically but the provider kept failing — automatic retries are exhausted. Use Retry to try again manually.`;

  // DEDUPE PER EXHAUSTION EPISODE (not per attempt). The inbox notification is
  // already idempotent per target (dedupeKey `publish-transient-gaveup:<id>`),
  // but the Activity-Log write is not — so repeated MANUAL retries that re-hit
  // the SAME already-spent budget would append a duplicate WARN line every
  // time. We suppress that here: skip the write when an exhaustion line for
  // this target already exists AND no publish has happened since it (which
  // would open a genuinely NEW outage episode that DOES deserve its own line).
  //
  // Episode boundary = the target's `publishedAt`: a FAILED→PUBLISHED→FAILED
  // cycle sets publishedAt AFTER the prior exhaustion, so a fresh failure logs
  // again; a repeat retry with no publish since does not. This uses only the
  // real PostTarget column, so it holds for EVERY caller (manual route, worker,
  // batch), not just message-string matches. Best-effort: if the probe throws,
  // fall through and WRITE — a rare duplicate is safer than a silent give-up.
  let alreadyLoggedThisEpisode = false;
  const lastExhaustion = await prisma.postLog
    .findFirst({
      where: { scheduledPostId: postId, level: "WARN", message: exhaustionMessage },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    })
    .catch(() => null);
  if (lastExhaustion) {
    const target = await prisma.postTarget
      .findUnique({ where: { id: targetId }, select: { publishedAt: true } })
      .catch(() => null);
    const publishedSinceLastExhaustion =
      target?.publishedAt != null &&
      target.publishedAt.getTime() > lastExhaustion.createdAt.getTime();
    alreadyLoggedThisEpisode = !publishedSinceLastExhaustion;
  }

  if (!alreadyLoggedThisEpisode) {
    await prisma.postLog
      .create({
        data: {
          scheduledPostId: postId,
          level: "WARN",
          message: exhaustionMessage,
        },
      })
      .catch((e) =>
        console.error(
          `[transient-retry] failed to write exhaustion log for target ${targetId}:`,
          e instanceof Error ? e.message : e,
        ),
      );
  }

  await notifyPublishAutoRetryGaveUp({ userId, postId, targetId }).catch((e) =>
    console.error(
      `[transient-retry] failed to send auto-retry give-up notification for target ${targetId}:`,
      e instanceof Error ? e.message : e,
    ),
  );
}
