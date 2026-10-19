/**
 * Snapchat posts that never land (owner 2026-10-19: "if the post doesnt land
 * on snaphcat refund the credits to the person").
 *
 * Swello says Snapchat "isn't reliable yet": measured live on 2026-10-19, all
 * six Snapchat posts in GET /v1/posts sat "queued" with `late: true` one to
 * three days past `scheduled_for`, never marked failed or stale. So Ripple
 * settles them itself:
 *
 *  - STALE (status sync, lib/swello/status-sync.ts): a Snapchat target still
 *    not out `stale_after_hours` (GET /v1/capabilities, fallback 24) after its
 *    time is FAILED, its share comes back once, the creator is told once, and
 *    a best-effort DELETE asks Swello not to send it later. A lock (423) or
 *    any other DELETE failure is only logged: the refund already committed.
 *    If Swello posts it anyway, it stays PUBLISHED with the refund kept.
 *  - LIMITED REACH (admin only): Swello reports posted while Snapchat hides
 *    the post, which nothing can detect. An admin refunds that share by hand.
 *
 * Every path refunds under `swello:share:<op>` (refundSwelloShareInTx), the
 * key Swello's own failed/cancelled settlement uses, so no two can pay twice.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SwelloClient } from "./client";
import { swelloScheduleDispatchConfig } from "./config";
import { classifySwelloMutationError, SNAPCHAT_NOT_LANDED } from "./errors";
import { refundSwelloShareInTx } from "./remote-cancellation";
import { SWELLO_REFUSAL_COPY, swelloRefusalCopyNoCredits } from "./refusal-copy";
import { CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import type { SwelloPost } from "./types";

export { SNAPCHAT_NOT_LANDED };
export const SNAPCHAT_NOT_LANDED_COPY = SWELLO_REFUSAL_COPY.SNAPCHAT_NOT_LANDED;
/** Nothing was held for it: an exempt or unfunded post, or a stamp from when
 * Snapchat was free. */
/** The post page, which cannot tell "nothing held" from "funding drifted". */
export const SNAPCHAT_NOT_LANDED_PLAIN_COPY = "Snapchat didn't post this one.";
export const SNAPCHAT_NOT_LANDED_UNCHARGED_COPY = "Snapchat didn't post this one. Nothing was charged for it.";
/** The sentence for a not-landed settlement: credits back only when the
 * ledger holds the share refund; "message support" when funding drifted. */
export function snapchatNotLandedCopy(back: boolean, blocked: boolean): string {
  return back ? SNAPCHAT_NOT_LANDED_COPY : blocked ? swelloRefusalCopyNoCredits(SNAPCHAT_NOT_LANDED) : SNAPCHAT_NOT_LANDED_UNCHARGED_COPY;
}
const DEFAULT_STALE_AFTER_HOURS = 24;
const OUT = ["posted", "failed", "cancelled"];

/** A Snapchat post Swello still has not sent, a full stale window after the
 * time Swello holds for it (its jittered `scheduled_for`, else Ripple's). */
export function isSnapchatNotLanded(observation: Pick<SwelloPost, "status"> & { scheduled_for?: unknown }, fallbackAt: Date | null, now: Date, staleAfterHours = DEFAULT_STALE_AFTER_HOURS): boolean {
  if (OUT.includes(observation.status)) return false;
  // `scheduled_for` is a passthrough field of the feed row (types.ts).
  const at = (typeof observation.scheduled_for === "string" ? Date.parse(observation.scheduled_for) : NaN) || fallbackAt?.getTime();
  return typeof at === "number" && Number.isFinite(at) && now.getTime() > at + staleAfterHours * 3_600_000;
}

/** After the settlement commits: ask Swello to drop it so it cannot go out
 * later. Never throws; the outcome is a PostLog line, nothing else. */
export async function cancelNotLandedAtSwello(input: { scheduledPostId: string; remoteContentId: number; label: string }, dependencies: { fetch?: typeof fetch } = {}): Promise<"CANCELLED" | "LOCKED" | "FAILED" | "DISABLED"> {
  const config = swelloScheduleDispatchConfig();
  let outcome: "CANCELLED" | "LOCKED" | "FAILED" | "DISABLED" = "DISABLED";
  if (config) {
    try {
      await new SwelloClient({ ...config, timeoutMs: 10_000 }, dependencies).cancel(input.remoteContentId);
      outcome = "CANCELLED";
    } catch (error) {
      outcome = classifySwelloMutationError(error).kind === "LOCKED" ? "LOCKED" : "FAILED";
    }
  }
  const message = outcome === "CANCELLED"
    ? `Boosted posting: ${input.label} was taken off the posting partner's schedule, so it will not go out late.`
    : `Boosted posting: ${input.label} could not be taken off the posting partner's schedule${outcome === "LOCKED" ? " (it is locked)" : ""}. If it still goes out, its credits stay returned.`;
  await prisma.postLog.create({ data: { scheduledPostId: input.scheduledPostId, level: outcome === "CANCELLED" ? "INFO" : "WARN", message } }).catch(() => undefined);
  if (outcome !== "CANCELLED") console.warn(`[swello-snapchat-not-landed] cancel not confirmed post=${input.scheduledPostId} outcome=${outcome}`);
  return outcome;
}

export type AdminSnapchatRefund =
  | { status: "REFUNDED"; credits: number }
  | { status: "ALREADY_REFUNDED" }
  | { status: "NOT_FOUND" | "NOT_SNAPCHAT" | "NOT_AT_PARTNER" | "NOT_POSTED" | "FUNDING_CHANGED" | "NOTHING_OWED" };

/** LIMITED REACH: an admin returns one POSTED Snapchat target's share, once.
 * The post and target statuses stay as they are; the activity log names the
 * admin. A target not posted yet is refused: it may still go out, and one that
 * does not is settled (and refunded) by the stale rule above. */
export async function refundSnapchatShareByAdmin(input: { adminUserId: string; scheduledPostId: string; targetId: string }): Promise<AdminSnapchatRefund> {
  const admin = await prisma.user.findUnique({ where: { id: input.adminUserId }, select: { name: true } });
  const who = admin?.name?.trim() || `admin ${input.adminUserId}`;
  return prisma.$transaction(async tx => {
    const post = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId }, select: { id: true, userId: true, campaignId: true } });
    if (!post) return { status: "NOT_FOUND" as const };
    // Status sync's lock order, so the two can never deadlock.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${post.userId} FOR UPDATE`;
    if (post.campaignId) await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${post.campaignId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${post.id} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
    const target = await tx.postTarget.findFirst({ where: { id: input.targetId, scheduledPostId: post.id }, select: { status: true, connectedAccountId: true, connectedAccount: { select: { platform: true } } } });
    if (!target) return { status: "NOT_FOUND" as const };
    if (target.connectedAccount.platform !== "SNAPCHAT") return { status: "NOT_SNAPCHAT" as const };
    const op = await tx.swelloOperation.findFirst({
      where: { scheduledPostId: post.id, action: "SCHEDULE", state: "RECEIPT_CONFIRMED", remotePostId: { not: null }, accountMapping: { connectedAccountId: target.connectedAccountId } },
      orderBy: [{ revision: "desc" }, { id: "desc" }],
    });
    if (!op) return { status: "NOT_AT_PARTNER" as const };
    if (await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: `swello:share:${op.id}` }, select: { id: true } })) return { status: "ALREADY_REFUNDED" as const };
    if (target.status !== "PUBLISHED" || op.remoteStatus !== "posted") return { status: "NOT_POSTED" as const };
    const share = await refundSwelloShareInTx(tx, op, label => `Boosted post: Snapchat credits for ${label} returned by Ripple support`);
    if (!share) return { status: "NOTHING_OWED" as const };
    if (share.money.blocked) return { status: "FUNDING_CHANGED" as const };
    if (!share.money.refunded) return { status: "NOTHING_OWED" as const };
    await tx.postLog.create({ data: { scheduledPostId: post.id, level: "INFO", message: `Boosted posting: Ripple support (${who}) returned the ${share.money.refunded} credits for ${share.label}.` } });
    return { status: "REFUNDED" as const, credits: share.money.refunded };
  }, { ...CREDIT_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}
