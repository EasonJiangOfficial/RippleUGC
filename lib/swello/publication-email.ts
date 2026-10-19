import type { Prisma } from "@prisma/client";
import { enqueueEmail } from "@/lib/email/outbox";
import { emailHeading, emailParagraph, emailShell } from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";
import { parseSwelloScheduleAuthorization } from "./authorization";
import { createHash } from "node:crypto";
import { canonicalSwelloRequest } from "./operation-journal";
import { platformDisplayName } from "@/lib/platform-display";

type Destination = {
  platform: string; username: string | null; status: string;
  assignedAt: Date | null; publishedAt: Date | null; url: string | null;
  facebookCrosspost: boolean;
};
/** SPEC copy (D9): appended to every live notice and email for Snapchat only. */
export const SNAPCHAT_LIVE_CAVEAT = "Snapchat may limit reach on some videos, so it may not show on the page.";
const name = platformDisplayName;
const time = (date: Date | null) => date ? `${date.toISOString().slice(0, 19).replace("T", " ")} UTC` : "Not confirmed";

export function renderSwelloPublicationEmail(platform: string, destinations: Destination[]) {
  return emailShell(emailHeading(`${escapeHtml(name(platform))} is live`) +
    emailParagraph("One destination has confirmed publication. Other destinations may still be pending. All times below are UTC.") +
    destinations.map(row => emailParagraph([
      `<strong>${escapeHtml(name(row.platform))}${row.username ? ` · @${escapeHtml(row.username)}` : ""}</strong>`,
      row.status === "PUBLISHED" ? "Live" : row.status === "FAILED" ? "Failed" : row.status === "CANCELLED" ? "Cancelled" : "Pending",
      `Assigned time: ${time(row.assignedAt)}`,
      row.status === "PUBLISHED" ? `Published: ${time(row.publishedAt)}` : "",
      row.status === "PUBLISHED" && row.url ? `<a href="${escapeHtml(row.url)}">View live post</a>` : "",
      row.facebookCrosspost ? "Facebook: Scheduled via Instagram. Publication is tracked separately." : "",
      // Only a live Snapchat row: a pending one has no reach to limit yet.
      row.platform === "SNAPCHAT" && row.status === "PUBLISHED" ? escapeHtml(SNAPCHAT_LIVE_CAVEAT) : "",
    ].filter(Boolean).join("<br>"))).join(""));
}

/** Called only within the status-sync locks after verified publication. The
 * durable outbox insert commits or rolls back with the publication facts. */
export async function enqueueSwelloPublicationEmailInTx(
  tx: Prisma.TransactionClient,
  event: { operationId: string; postId: string; targetId: string; userId: string },
  safeUrl: (raw: string | null, platform: string) => string | null,
) {
  const user = await tx.user.findUnique({ where: { id: event.userId }, select: { email: true, emailOnPostSuccess: true } });
  if (!user?.email || !user.emailOnPostSuccess) return;
  const targets = await tx.postTarget.findMany({ where: { scheduledPostId: event.postId }, include: { connectedAccount: true } });
  const published = targets.find(row => row.id === event.targetId && row.status === "PUBLISHED" && row.publishedAt);
  if (!published) return;
  const operations = await tx.swelloOperation.findMany({
    where: { scheduledPostId: event.postId, action: { in: ["SCHEDULE", "PATCH"] }, state: "RECEIPT_CONFIRMED" },
    include: { accountMapping: { include: { creatorMapping: true } } }, orderBy: [{ revision: "desc" }, { id: "desc" }],
  });
  const destinations = targets.map(row => {
    const schedule = operations.find(op => {
      const mapping = op.accountMapping;
      const stamp = parseSwelloScheduleAuthorization(op.authorizationSnapshot);
      return op.action === "SCHEDULE" && op.remotePostId && op.receiptConfirmedAt &&
        (!row.providerPostId || row.providerPostId === op.remotePostId) &&
        (!row.platformPostId || row.providerPostId === op.remotePostId) &&
        mapping.connectedAccountId === row.connectedAccountId && mapping.remoteAccountId === op.remoteAccountId &&
        mapping.platform === row.connectedAccount.platform && mapping.creatorMapping.creatorUserId === event.userId &&
        row.connectedAccount.userId === event.userId && row.connectedAccount.campaignId === mapping.creatorMapping.campaignId &&
        row.connectedAccount.provider === "PARTNER" && row.connectedAccount.providerAccountId === String(op.remoteAccountId) && row.connectedAccount.platformUserId === `partner:swello:${op.remoteAccountId}` &&
        stamp?.source.scheduledPostId === event.postId && stamp.source.userId === event.userId &&
        stamp.source.campaignId === mapping.creatorMapping.campaignId && stamp.operationIds.includes(op.id) && stamp.operationHashes[op.id] === op.requestHash &&
        stamp.source.targets.some(target => target.targetId === row.id && target.accountMappingId === op.accountMappingId && target.connectedAccountId === row.connectedAccountId && target.remoteAccountId === op.remoteAccountId);
    });
    // Pending targets have no providerPostId until publication. Bind their
    // assigned time through the authorized schedule receipt and account mapping.
    const receipt = schedule && operations.find(op => {
      if (op.accountMappingId !== schedule.accountMappingId || op.remotePostId !== schedule.remotePostId || op.remoteAccountId !== schedule.remoteAccountId || op.remoteContentId !== schedule.remoteContentId || !op.receiptConfirmedAt || !op.remoteScheduledFor) return false;
      if (op.id === schedule.id) return true;
      try {
        return op.action === "PATCH" && (op.requestBody as Prisma.JsonObject).scheduleOperationId === schedule.id && createHash("sha256").update(canonicalSwelloRequest(op.requestBody)).digest("hex") === op.requestHash;
      } catch { return false; }
    });
    const publication = schedule?.remoteStatus === "posted" ? schedule : null;
    // The authorized stamp is what was sent: a link drop downgrades the row's
    // Facebook choice to Instagram-only there, so never claim Facebook from the row.
    const sent = schedule ? parseSwelloScheduleAuthorization(schedule.authorizationSnapshot)?.source.targets.find(target => target.targetId === row.id) : undefined;
    return {
      platform: row.connectedAccount.platform, username: row.connectedAccount.username,
      status: row.status, assignedAt: receipt?.remoteScheduledFor ?? null, publishedAt: row.publishedAt,
      url: safeUrl(publication?.remoteUrl ?? null, row.connectedAccount.platform.toLowerCase()),
      facebookCrosspost: row.connectedAccount.platform === "INSTAGRAM" && (sent ? sent.facebookCrosspost === true : row.igFacebookCrosspost === true),
    };
  });
  await enqueueEmail({
    messageKey: `swello-publication:${event.operationId}`,
    to: user.email, subject: `Your ${name(published.connectedAccount.platform)} post is live`,
    html: renderSwelloPublicationEmail(published.connectedAccount.platform, destinations),
    costOwnerUserId: event.userId,
  }, tx);
}
