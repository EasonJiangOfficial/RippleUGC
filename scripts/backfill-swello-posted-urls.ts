/**
 * Backfill: boosted (Swello) targets that published, but whose operation never
 * stored the post URL, so the target never linked to its synced PlatformPost.
 *
 * Cause (fixed in lib/swello/status-sync.ts): the first "posted" read had no
 * URL; later reads carried it with a revised posted_at and were refused. After
 * 24h the status sync stops asking, so these rows stay stuck.
 *
 * DRY RUN by default: provider GETs (by client_reference) + SELECTs only.
 *   npx tsx scripts/backfill-swello-posted-urls.ts
 * Apply (re-reads each row through the normal guarded status-sync path, which
 * stores the URL and links exactly one matching PlatformPost; idempotent):
 *   npx tsx scripts/backfill-swello-posted-urls.ts --apply
 *
 * Never touches money, payment, payout, credit or metric fields.
 */
import { prisma } from "@/lib/prisma";
import { SwelloClient } from "@/lib/swello/client";
import { swelloConfig } from "@/lib/swello/config";
import { safeSwelloPostUrl, syncSwelloPostStatuses } from "@/lib/swello/status-sync";
import { swelloNativePostIdentity, swelloNativePostUrlAliases } from "@/lib/swello/native-post-identity";

async function stuck() {
  const ops = await prisma.swelloOperation.findMany({
    where: { action: "SCHEDULE", state: "RECEIPT_CONFIRMED", remoteStatus: "posted", remoteUrl: null, remotePostId: { not: null }, remoteContentId: { not: null } },
    select: { id: true, clientReference: true, remotePostId: true, remoteAccountId: true, remoteContentId: true, scheduledPostId: true, accountMapping: { select: { platform: true, connectedAccountId: true } } },
    orderBy: { id: "asc" },
  });
  const rows = [];
  for (const op of ops) {
    const accountId = op.accountMapping.connectedAccountId;
    if (!accountId) continue;
    const target = await prisma.postTarget.findFirst({ where: { scheduledPostId: op.scheduledPostId, connectedAccountId: accountId }, select: { id: true, status: true, platformPostId: true, platformPost: { select: { id: true } } } });
    if (target?.status === "PUBLISHED" && !target.platformPost) rows.push({ op, target, accountId });
  }
  return rows;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const rows = await stuck();
  console.log(`[backfill-swello-posted-urls] ${apply ? "APPLY" : "DRY RUN"}: ${rows.length} published boosted target(s) without a stored URL`);
  if (apply) {
    if (process.env.SWELLO_STATUS_SYNC_ENABLED !== "true") throw new Error("SWELLO_STATUS_SYNC_ENABLED must be true");
    const ids = rows.map((row) => row.op.id);
    for (let i = 0; i < ids.length; i += 5) {
      const result = await syncSwelloPostStatuses({}, { maxOperations: 5, maxRequests: 5, maxDurationMs: 30_000 }, undefined, ids.slice(i, i + 5));
      console.log(JSON.stringify({ batch: i / 5, ...result }));
    }
  }
  const config = swelloConfig();
  if (!config) throw new Error("Swello is not configured");
  const client = new SwelloClient(config);
  for (const { op, target, accountId } of apply ? await stuck() : rows) {
    const page = await client.posts({ client_reference: op.clientReference, status: "all", limit: 500 });
    const remote = page.data.posts.filter((p) => p.id === op.remotePostId && p.account_id === op.remoteAccountId && p.content_id === op.remoteContentId && p.platform.toUpperCase() === op.accountMapping.platform);
    const url = remote.length === 1 && !page.data.has_more ? safeSwelloPostUrl(remote[0].url, remote[0].platform) : null;
    const platform = op.accountMapping.platform;
    const code = swelloNativePostIdentity(url, platform);
    const matches = code
      ? await prisma.platformPost.findMany({ where: { connectedAccountId: accountId, platform, OR: [{ platformPostId: code }, { permalinkUrl: { in: swelloNativePostUrlAliases(url, platform) } }] }, select: { id: true, scheduledPostTargetId: true }, take: 2 })
      : [];
    const verdict = !url ? "NO_PROVIDER_URL" : matches.length === 0 ? "NO_SYNCED_POST_YET" : matches.length > 1 ? "AMBIGUOUS" : matches[0].scheduledPostTargetId ? "CLAIMED_BY_OTHER_TARGET" : "WOULD_LINK";
    console.log(JSON.stringify({ operation: op.id, target: target.id, platform, remotePostId: op.remotePostId, verdict, platformPost: matches.length === 1 ? matches[0].id : null }));
  }
}

main()
  .catch((err) => { console.error("[backfill-swello-posted-urls] failed:", err); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
