import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notification-service";
import { authorizeSwelloSchedule, SwelloAuthorizationRefusal } from "./authorization";
import { swelloScheduleDispatchConfig } from "./config";
import { dispatchSwelloSchedule, type SwelloDispatchResult } from "./dispatcher";
import { SwelloJournalRefusal } from "./operation-journal";
import { SwelloScheduleRefusal } from "./schedule-snapshot";
import { swelloRefusalCopy, swelloRefusalCopyNoCredits } from "./refusal-copy";

export type SwelloReadyPostResult =
  | { status: "DISABLED" }
  | { status: "BLOCKED"; reason: string }
  | {
      status: "RECEIPT_PENDING" | "PENDING_CONFIRMATION";
      groupId: string;
      operations: Array<{ operationId: string; result: SwelloDispatchResult | { status: "UNCONFIRMED" } }>;
    }
  /** Swello would not accept this time, so a destination was never sent and is
   * now FAILED (lib/swello/dispatcher.ts). `message` names the next slot. */
  | {
      status: "REFUSED";
      reason: string;
      message: string;
      groupId: string;
      operations: Array<{ operationId: string; result: SwelloDispatchResult | { status: "UNCONFIRMED" } }>;
    };

/** Trusted server caller only: authenticate the actor and choose Swello BEFORE
 * any legacy enqueue/charge transaction. This function owns no outer transaction.
 * Authorization atomically debits and persists the complete group BEFORE HTTP.
 * That is pending delivery, NOT credit-on-provider-acceptance or posted success.
 * Never catch a blocked/uncertain result by falling back to Sheets/PFM or refunding.
 * Shared create/enqueue select it for every new Boosted post. Dispatch readiness
 * is checked here; disabled sending never authorizes a Sheet or native fallback.
 */
export async function submitReadySwelloPost(
  input: { userId: string; scheduledPostId: string },
  dependencies: { fetch?: typeof fetch; now?: () => Date } = {},
): Promise<SwelloReadyPostResult> {
  if (!swelloScheduleDispatchConfig()) return { status: "DISABLED" };
  let authorized;
  try {
    // Replacements/edits need their own confirmed protocol. This coordinator
    // cannot rotate revision, idempotency key, reference, or signed media URL.
    authorized = await authorizeSwelloSchedule({ ...input, revision: 1, transport: "SWELLO" });
  } catch (error) {
    if (error instanceof SwelloAuthorizationRefusal || error instanceof SwelloScheduleRefusal || error instanceof SwelloJournalRefusal) {
      await recordSwelloBlock(input.scheduledPostId, error.reason);
      return { status: "BLOCKED", reason: error.reason };
    }
    // An unexpected persistence failure is not proof of a refused remote job
    // or permission to refund. Leave diagnosis to the caller, without secrets.
    throw error;
  }
  const operations: Extract<SwelloReadyPostResult, { groupId: string }>["operations"] = [];
  for (const operationId of authorized.operationIds) {
    let result: (typeof operations)[number]["result"];
    // A trial reel refused at authorization (D5) is settled: never sent. The
    // save says why in the same words as its notice.
    const refusedHere = authorized.refused?.find(row => row.operationId === operationId);
    if (refusedHere) {
      operations.push({ operationId, result: { status: "REFUSED", reason: refusedHere.code, message: `Boosted posting: ${(refusedHere.creditsBack ? swelloRefusalCopy : swelloRefusalCopyNoCredits)(refusedHere.code)}` } });
      continue;
    }
    try {
      result = await dispatchSwelloSchedule({ operationId, userId: input.userId }, dependencies);
    } catch {
      // The durable attempt may have committed even when receipt persistence
      // failed. Continue independent siblings, never retry this target here.
      result = { status: "UNCONFIRMED" };
    }
    operations.push({ operationId, result });
  }
  const refused = operations.map(op => op.result).find((result): result is Extract<SwelloDispatchResult, { status: "REFUSED" }> => result.status === "REFUSED");
  if (refused) return { status: "REFUSED", reason: refused.reason, message: refused.message, groupId: authorized.groupId, operations };
  return {
    status: operations.length > 0 && operations.every(op => op.result.status === "RECEIPT_PENDING")
      ? "RECEIPT_PENDING" : "PENDING_CONFIRMATION",
    groupId: authorized.groupId,
    operations,
  };
}

// ─── B7: a BLOCKED submit says why, once ──────────────────────────────────
// Owner, 2026-10-16: a post blocked for credits, plan, mapping, video or an
// empty caption showed SCHEDULED, was retried silently every 2 minutes, then
// FAILED with a false "needs 3 hours of lead time" notice. Every caller of
// this coordinator (save, reschedule, approval, the pending sweep) now gets
// the block persisted on the post (a PostLog carrying the reason) and ONE
// notification per reason per slot, in that reason's own words.

/** Blocks that clear by themselves (a race, a retry, a switched-off sender).
 * They are retried silently; every other reason needs the creator. */
const TRANSIENT_BLOCKS = new Set(["DISABLED", "OPERATION_PENDING", "SOURCE_CHANGED", "SCOPE_CHANGED", "PAYLOAD_CHANGED", "STALE_ATTEMPT", "POST_NOT_READY", "PERSISTENCE_UNCONFIRMED"]);
/** PostLog prefix that persists a block reason: `<prefix> [REASON]. <copy>`. */
export const SWELLO_BLOCK_LOG_PREFIX = "Boosted posting: not sent to the posting partner yet";

export function isLastingSwelloBlock(reason: string): boolean {
  return !TRANSIENT_BLOCKS.has(reason);
}

/** Lasting blocks no retry can ever clear: the post's OWN saved settings
 * (schedule-snapshot.ts) must change first. Credits, plan, video and account
 * blocks clear outside the post, so the sweep keeps retrying those; these it
 * fails at once (retry-pending-drive.ts). Owner, 2026-10-17: a Boosted Drive
 * import with native TikTok choices sat SCHEDULED and was retried every two
 * minutes, never sent and never told why. */
const POST_SETTINGS_BLOCKS = new Set(["UNSUPPORTED_SETTINGS", "UNSUPPORTED_FACEBOOK"]);
export const isPostSettingsSwelloBlock = (reason: string) => POST_SETTINGS_BLOCKS.has(reason);

/** The creator's sentence for a block. LEAD_TIME never promises a retry: time
 * only runs down, so only a new time can clear it. A post-settings block names
 * the fix and never promises a retry either: only an edit to the post clears it. */
export function swelloBlockCopy(reason: string, post: { tiktokNeedsDefaults?: boolean; fromDrive?: boolean } = {}): string {
  if (reason === "LEAD_TIME") return swelloRefusalCopy("LEAD_TIME");
  if (!isLastingSwelloBlock(reason)) return "Ripple tries again in a few minutes.";
  if (reason === "UNSUPPORTED_SETTINGS" && post.tiktokNeedsDefaults) {
    return `This ${post.fromDrive ? "Drive upload" : "post"} could not be scheduled for Boosted posting: TikTok on Boosted posting uses the account's own posting settings. Open the post, turn on "Use this account's posting defaults" for TikTok, then pick a new time.${post.fromDrive ? " Turn it on in this deal's Drive auto-post settings too, so new uploads can go out." : ""}`;
  }
  if (isPostSettingsSwelloBlock(reason)) return `This post could not be scheduled for Boosted posting. ${swelloRefusalCopy(reason)} Fix it in the post, then pick a new time.`;
  return `${swelloRefusalCopy(reason)} Once that is fixed, Ripple sends it to the posting partner automatically.`;
}

/** Persist a lasting block and tell the creator once per reason and slot.
 * Best effort: a failed log or notification never changes the outcome. */
export async function recordSwelloBlock(scheduledPostId: string, reason: string): Promise<void> {
  if (!isLastingSwelloBlock(reason)) return;
  try {
    const post = await prisma.scheduledPost.findUnique({ where: { id: scheduledPostId }, select: {
      userId: true, scheduledAt: true, video: { select: { driveFileId: true } },
      targets: { select: { swelloUseAccountDefaults: true, connectedAccount: { select: { platform: true } } } },
    } });
    if (!post) return;
    const body = swelloBlockCopy(reason, {
      // schedule-snapshot.ts refuses every TikTok target without explicit consent.
      tiktokNeedsDefaults: post.targets?.some(t => t.connectedAccount.platform === "TIKTOK" && t.swelloUseAccountDefaults !== true),
      fromDrive: !!post.video?.driveFileId,
    });
    const sent = await createNotification({
      userId: post.userId,
      type: "POST_FAILED",
      title: isPostSettingsSwelloBlock(reason) ? "Your Boosted post was not sent" : "Your Boosted post is not scheduled yet",
      body,
      linkUrl: `/posts/${scheduledPostId}`,
      dedupeKey: `swello-blocked:${scheduledPostId}:${reason}:${post.scheduledAt.getTime()}`,
    });
    if (sent?.deduped) return;
    await prisma.postLog.create({ data: { scheduledPostId, level: "WARN", message: `${SWELLO_BLOCK_LOG_PREFIX} [${reason}]. ${body}` } });
  } catch {
    // Best effort by contract.
  }
}

/** The last lasting block reason persisted on this post, or null. */
export async function lastSwelloBlockReason(scheduledPostId: string): Promise<string | null> {
  const log = await prisma.postLog.findFirst({
    where: { scheduledPostId, message: { startsWith: `${SWELLO_BLOCK_LOG_PREFIX} [` } },
    orderBy: { createdAt: "desc" },
    select: { message: true },
  });
  return log?.message.slice(SWELLO_BLOCK_LOG_PREFIX.length).match(/^ \[([A-Z0-9_]{1,64})\]/)?.[1] ?? null;
}
