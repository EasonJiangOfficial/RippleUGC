import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { BoostedFeedScraperError, createBoostedFeedScraper, type BoostedFeedScraper } from "@/lib/scrape/boosted-public-feed";
import { linkSwelloPlatformPostInTx } from "./platform-post-link";

/** Swello sometimes reports a YouTube post as posted with `url: null` (2 of 21
 * posted YouTube rows, 2026-10). The upload is on the creator's channel, so we
 * find it there: first in PlatformPost rows the Boosted feed refresh already
 * stored, else on one page of the channel's uploads playlist. A link is stored
 * only when exactly ONE upload sits inside the window around Swello's
 * posted_at; zero or several store nothing and the next tick tries again. */
export const YOUTUBE_LINK_WINDOW_MS = 10 * 60_000;
/** Matches status sync's missing-link follow-up window: the API is only spent here. */
const API_WINDOW_MS = 86_400_000;
/** The PlatformPost path costs no quota, so it also backfills older rows. */
const DB_WINDOW_MS = 30 * 86_400_000;
const TX = { maxWait: 1_000, timeout: 3_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };

type Upload = { id: string; postedAt: Date };
/** `complete`: the uploads read reaches past the window start, so no second
 * upload inside the window can be hiding on a later page. */
export function matchYouTubeUpload(postedAt: Date, uploads: readonly Upload[], complete = true): string | null {
  if (!complete) return null;
  const hits = new Set(uploads.filter(u => Math.abs(u.postedAt.getTime() - postedAt.getTime()) <= YOUTUBE_LINK_WINDOW_MS).map(u => u.id));
  const [only] = hits;
  return hits.size === 1 && /^[A-Za-z0-9_-]{11}$/.test(only) ? only : null;
}

const candidateSelect = {
  id: true, version: true, scheduledPostId: true, remotePostId: true, remotePostedAt: true, remoteObservedAt: true,
  scheduledPost: { select: { campaignId: true } },
  accountMapping: { select: { connectedAccountId: true, connectedAccount: { select: { username: true, campaignId: true, boostedFeedSyncState: true } } } },
} as const;
type Candidate = Prisma.SwelloOperationGetPayload<{ select: typeof candidateSelect }>;

/** The channel the Boosted feed refresh already resolved for this account. */
function savedChannel(candidate: Candidate): string | null {
  const state = candidate.accountMapping.connectedAccount?.boostedFeedSyncState as Record<string, unknown> | null;
  return state && state.platform === "YOUTUBE" && state.campaignId === candidate.scheduledPost.campaignId && typeof state.pageId === "string" ? state.pageId : null;
}

async function store(candidate: Candidate, videoId: string, fromPlatformPost: boolean): Promise<boolean> {
  return prisma.$transaction(async tx => {
    const pid = candidate.scheduledPostId;
    const post = await tx.scheduledPost.findUnique({ where: { id: pid }, select: { userId: true, campaignId: true } });
    if (!post?.campaignId) return false;
    // Same lock order as publication, cancellation and the PlatformPost link.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${post.userId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${post.campaignId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${pid} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${pid} ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${pid} ORDER BY id FOR UPDATE`;
    const op = await tx.swelloOperation.findUnique({ where: { id: candidate.id }, include: { accountMapping: true } });
    // CAS: a URL Swello sent in the meantime (or any other write) wins.
    if (!op || op.version !== candidate.version || op.action !== "SCHEDULE" || op.state !== "RECEIPT_CONFIRMED" || op.remoteStatus !== "posted" || op.remoteUrl !== null ||
        op.accountMapping.platform !== "YOUTUBE" || !op.remotePostedAt || op.remotePostedAt.getTime() !== candidate.remotePostedAt?.getTime() ||
        op.accountMapping.connectedAccountId !== candidate.accountMapping.connectedAccountId || !op.accountMapping.connectedAccountId) return false;
    const accountId = op.accountMapping.connectedAccountId;
    const target = await tx.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: accountId } });
    if (!target || target.status !== "PUBLISHED" || target.providerPostId !== op.remotePostId) return false;
    // A video another post already owns is not this post's video.
    const owned = await tx.platformPost.findFirst({ where: { connectedAccountId: accountId, platform: "YOUTUBE", platformPostId: videoId }, select: { scheduledPostTargetId: true } });
    if (owned?.scheduledPostTargetId && owned.scheduledPostTargetId !== target.id) return false;
    await tx.swelloOperation.update({ where: { id: op.id }, data: { remoteUrl: `https://www.youtube.com/shorts/${videoId}`, version: { increment: 1 } } });
    // Best effort, with its own full proof: attaches the stored row for views.
    if (fromPlatformPost) await linkSwelloPlatformPostInTx(tx, op.id, op.version + 1);
    return true;
  }, TX);
}

export async function fillSwelloYouTubeLinks(input: {
  deadline: number;
  shouldContinue: () => boolean;
  scraper?: () => BoostedFeedScraper;
  now?: () => Date;
}): Promise<{ checked: number; linked: number; apiReads: number }> {
  const result = { checked: 0, linked: 0, apiReads: 0 };
  const now = input.now ?? (() => new Date());
  const live = () => input.shouldContinue() && process.env.SWELLO_STATUS_SYNC_ENABLED === "true" && Date.now() < input.deadline;
  if (!live()) return result;
  const candidates = await prisma.swelloOperation.findMany({
    where: {
      action: "SCHEDULE", state: "RECEIPT_CONFIRMED", remoteStatus: "posted", remoteUrl: null, remotePostId: { not: null },
      remotePostedAt: { gte: new Date(now().getTime() - DB_WINDOW_MS) },
      accountMapping: { platform: "YOUTUBE", connectedAccountId: { not: null } },
    },
    select: candidateSelect, orderBy: [{ remotePostedAt: "desc" }, { id: "asc" }], take: 25,
  });
  for (const candidate of candidates) {
    if (!live()) break;
    const postedAt = candidate.remotePostedAt!, accountId = candidate.accountMapping.connectedAccountId!;
    result.checked++;
    const rows = await prisma.platformPost.findMany({
      where: { connectedAccountId: accountId, platform: "YOUTUBE", postedAt: { gte: new Date(postedAt.getTime() - YOUTUBE_LINK_WINDOW_MS), lte: new Date(postedAt.getTime() + YOUTUBE_LINK_WINDOW_MS) } },
      select: { platformPostId: true, postedAt: true }, take: 3,
    });
    if (rows.length) {
      const id = matchYouTubeUpload(postedAt, rows.map(row => ({ id: row.platformPostId, postedAt: row.postedAt })));
      if (id && await store(candidate, id, true)) result.linked++;
      continue; // ambiguous stored data is never resolved by a second source
    }
    // One channel read per tick, only inside status sync's one-day window.
    if (result.apiReads >= 1 || !candidate.remoteObservedAt || candidate.remoteObservedAt.getTime() < now().getTime() - API_WINDOW_MS) continue;
    result.apiReads++;
    try {
      const scraper = (input.scraper ?? (() => createBoostedFeedScraper("YOUTUBE", { maxRequests: 3, signal: AbortSignal.timeout(Math.max(1, input.deadline - Date.now())) })))();
      const username = candidate.accountMapping.connectedAccount?.username ?? "";
      const channel = savedChannel(candidate) ?? await scraper.resolve(username);
      const page = await scraper.posts(channel, null);
      const windowStart = postedAt.getTime() - YOUTUBE_LINK_WINDOW_MS;
      const complete = page.cursor === null || page.posts.some(p => p.postedAt.getTime() < windowStart);
      const id = matchYouTubeUpload(postedAt, page.posts.map(p => ({ id: p.id, postedAt: p.postedAt })), complete);
      if (id && await store(candidate, id, false)) result.linked++;
    } catch (error) {
      // Budget, quota, rate limit, payload: no link this tick; never a guess.
      console.warn(`[swello-youtube-link] channel read failed: ${error instanceof BoostedFeedScraperError ? error.kind : "unexpected"}`);
    }
  }
  return result;
}
