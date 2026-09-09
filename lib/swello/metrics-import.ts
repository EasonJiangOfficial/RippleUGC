import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { differenceInDays } from "date-fns";
import { prisma } from "@/lib/prisma";
import { appendViewSnapshot } from "@/lib/analytics/view-snapshots";
import { resolveViewFreezeDays } from "@/lib/view-freeze";
import { prepareSwelloMetrics } from "./metrics-policy";
import { linkSwelloPlatformPostInTx } from "./platform-post-link";
import { isVerifiedSwelloMetricsOriginInTx } from "./boosted-metrics-origin";
import { swelloNativePostIdentity } from "./native-post-identity";
import type { SwelloPost } from "./types";

export type SwelloMetricsImportResult = { status: "APPLIED" | "STALE" | "REFUSED" };

/** Internal, existing-row-only writer. Polling/HTTP and its cursor are owned by
 * the caller. No native ID, pay snapshot, freeze flag or payout mutation. */
export async function importSwelloPostMetrics(input: {
  operationId: string; userId: string; observation: SwelloPost;
  metricsAsOf: string | null; expectedVersion?: number;
}, dependencies: { now?: () => Date } = {}): Promise<SwelloMetricsImportResult> {
  const clock = dependencies.now ?? (() => new Date());
  if (!prepareSwelloMetrics(input.observation.stats, input.metricsAsOf, clock(), null)) return { status: "STALE" };
  return prisma.$transaction(async tx => {
    const initial = await tx.swelloOperation.findUnique({ where: { id: input.operationId }, include: { scheduledPost: true } });
    if (!initial || initial.scheduledPost.userId !== input.userId) return { status: "REFUSED" };
    if (input.expectedVersion !== undefined && initial.version !== input.expectedVersion) return { status: "STALE" };
    // The shared linker takes User→Campaign→Post→targets→operations→creator
    // mapping→account→mapping→PlatformPost locks and revalidates the full source.
    if (!await linkSwelloPlatformPostInTx(tx, initial.id, initial.version)) return { status: "REFUSED" };
    const op = await tx.swelloOperation.findUniqueOrThrow({ where: { id: initial.id }, include: { accountMapping: true } });
    const target = await tx.postTarget.findFirst({ where: { scheduledPostId: op.scheduledPostId, connectedAccountId: op.accountMapping.connectedAccountId! } });
    const row = target ? await tx.platformPost.findUnique({ where: { scheduledPostTargetId: target.id }, include: { connectedAccount: { include: { campaign: true } } } }) : null;
    const observed = input.observation;
    if (!row || row.connectedAccount.userId !== input.userId || !await isVerifiedSwelloMetricsOriginInTx(tx, row.id) ||
        observed.status !== "posted" || observed.id !== op.remotePostId || (observed.account_id !== undefined && observed.account_id !== op.remoteAccountId) || observed.content_id !== op.remoteContentId ||
        observed.platform.toUpperCase() !== row.platform || !observed.posted_at || Date.parse(observed.posted_at) !== op.remotePostedAt?.getTime() ||
        (observed.client_reference !== undefined && observed.client_reference !== op.clientReference) ||
        !swelloNativePostIdentity(observed.url, row.platform) || swelloNativePostIdentity(observed.url, row.platform) !== swelloNativePostIdentity(op.remoteUrl, row.platform)) return { status: "REFUSED" };
    const site = await tx.siteSettings.findUnique({ where: { id: "default" }, select: { viewFreezeDays: true } });
    // All locking and eligibility reads have completed. A wait may cross the
    // original counting deadline even when no other writer stamps viewsFrozen.
    const now = clock();
    if (row.viewsFrozen || row.excludeFromEarnings || row.markedIrrelevantAt || row.manualEarningsOverride !== null ||
        !Number.isFinite(row.postedAt.getTime()) || row.postedAt > now || differenceInDays(now, row.postedAt) > resolveViewFreezeDays(row.connectedAccount.campaign?.viewFreezeDays, site?.viewFreezeDays)) return { status: "REFUSED" };
    // metrics_as_of orders response observations; Swello supplies no per-post
    // scrape timestamp. It must not be presented as individual scrape freshness.
    const watermarks = [row.swelloMetricsAsOf, row.viewsSyncedAt].filter((value): value is Date => value !== null);
    if (watermarks.some(value => !Number.isFinite(value.getTime()))) return { status: "STALE" };
    const latest = watermarks.length ? new Date(Math.max(...watermarks.map(value => value.getTime()))) : null;
    const metrics = prepareSwelloMetrics(observed.stats, input.metricsAsOf, now, latest);
    if (!metrics || metrics.measuredAt < row.postedAt || (op.remotePostedAt && metrics.measuredAt < op.remotePostedAt)) return { status: "STALE" };
    const data = {
      swelloMetricsAsOf: metrics.measuredAt,
      ...(metrics.views === null ? {} : { viewCount: Math.max(row.viewCount, metrics.views), viewsSyncedAt: metrics.measuredAt }),
      ...(metrics.likes === null ? {} : { likeCount: Math.max(row.likeCount, metrics.likes) }),
      ...(metrics.comments === null ? {} : { commentCount: Math.max(row.commentCount, metrics.comments) }),
    };
    await tx.platformPost.update({ where: { id: row.id }, data });
    if (metrics.views !== null) await appendViewSnapshot(row.id, {
      views: Math.max(row.viewCount, metrics.views), likes: metrics.likes === null ? row.likeCount : Math.max(row.likeCount, metrics.likes),
      comments: metrics.comments === null ? row.commentCount : Math.max(row.commentCount, metrics.comments),
    }, tx, { id: `swello-metrics:${createHash("sha256").update(`${row.id}:${metrics.measuredAt.toISOString()}`).digest("hex")}`, observedAt: metrics.measuredAt });
    return { status: "APPLIED" };
  }, { maxWait: 1_000, timeout: 5_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}
