/**
 * ONE-OFF REPAIR — restore boosted PARTNER accounts that a Post-for-Me
 * reconcile wrongly retired as "superseded".
 *
 * WHAT WENT WRONG: `retireSupersededAccounts` matched any live row with the
 * same @handle on a different provider. A boosted deal's admin-set PARTNER
 * account shares the creator's handle BY DESIGN (one account per platform PER
 * RAIL, lib/connected-account/rails.ts), so a passive /api/accounts/sync-from-pfm
 * stamped it `disconnectedAt` and moved its scheduled boosted targets onto the
 * Post-for-Me account. Production 2026-10-06T01:41:52Z: Folk, Instagram
 * @lockinwithragz. Fixed at the source in lib/accounts/retire-superseded.ts.
 *
 * A row is restored only when ALL hold (anything else is printed and skipped):
 *   - provider PARTNER, token-less, `disconnectedAt` set, still on a BOOSTED,
 *     unarchived campaign;
 *   - its admin attach is still active (`AdminAccountConnection.detachedAt`
 *     null) — an admin detach is a real disconnect and is never undone here;
 *   - a live API-rail row of the same creator + platform + handle exists (the
 *     row that "superseded" it);
 *   - no other live partner-rail row holds that campaign + platform slot.
 * Its SwelloAccountMapping is untouched (retirement never wrote it).
 *
 * Targets moved back: on the API sibling, `SCHEDULED`, never published, under a
 * still-SCHEDULED `premiumRail` post that has no target on the partner row. A
 * boosted post's target on an API-rail account is a rail mismatch anyway.
 *
 * Idempotent: a restored row is live, so a second run finds nothing.
 *
 *   Dry run (default, SELECTs only):  npx tsx scripts/repair-retired-partner-accounts.ts
 *   Apply:                             npx tsx scripts/repair-retired-partner-accounts.ts --apply
 *   One creator:                       --user=<id>
 */
import { prisma } from "@/lib/prisma";
import { normalizeHandle } from "@/lib/accounts/retire-superseded";
import { sameRailWhere } from "@/lib/connected-account/rails";

type Plan = {
  partnerId: string;
  userId: string;
  campaignId: string;
  platform: string;
  handle: string;
  remoteAccountId: number | null;
  siblingIds: string[];
  targetIds: string[];
};

async function plan(userId?: string) {
  const retired = await prisma.connectedAccount.findMany({
    where: { provider: "PARTNER", disconnectedAt: { not: null }, ...sameRailWhere(false), ...(userId ? { userId } : {}) },
    select: {
      id: true, userId: true, campaignId: true, platform: true, username: true, disconnectedAt: true,
      campaign: { select: { fulfilment: true, archivedAt: true } },
      swelloAccountMapping: { select: { remoteAccountId: true } },
    },
  });
  const plans: Plan[] = [];
  const skipped: { partnerId: string; reason: string }[] = [];
  for (const p of retired) {
    const skip = (reason: string) => skipped.push({ partnerId: p.id, reason });
    if (!p.campaignId || p.campaign?.fulfilment !== "BOOSTED" || p.campaign.archivedAt) { skip("not_on_live_boosted_deal"); continue; }
    const attach = await prisma.adminAccountConnection.findFirst({ where: { connectedAccountId: p.id, campaignId: p.campaignId, detachedAt: null }, select: { id: true } });
    if (!attach) { skip("admin_detached_or_no_attach"); continue; }
    const handle = normalizeHandle(p.username);
    const siblings = (await prisma.connectedAccount.findMany({
      where: { userId: p.userId, platform: p.platform, disconnectedAt: null, provider: { not: "PARTNER" }, ...sameRailWhere(true) },
      select: { id: true, username: true },
    })).filter((s) => handle !== "" && normalizeHandle(s.username) === handle);
    if (siblings.length === 0) { skip("no_live_api_sibling_with_same_handle"); continue; }
    const occupied = await prisma.connectedAccount.findFirst({
      where: { campaignId: p.campaignId, platform: p.platform, disconnectedAt: null, ...sameRailWhere(false), id: { not: p.id } },
      select: { id: true },
    });
    if (occupied) { skip(`partner_slot_taken_by_${occupied.id}`); continue; }
    const moved = await prisma.postTarget.findMany({
      where: {
        connectedAccountId: { in: siblings.map((s) => s.id) },
        status: "SCHEDULED", publishedAt: null, platformPostId: null,
        scheduledPost: { status: "SCHEDULED", premiumRail: true, campaignId: p.campaignId },
      },
      select: { id: true, scheduledPostId: true },
    });
    const onPartner = new Set((await prisma.postTarget.findMany({
      where: { connectedAccountId: p.id, scheduledPostId: { in: moved.map((t) => t.scheduledPostId) } },
      select: { scheduledPostId: true },
    })).map((t) => t.scheduledPostId));
    plans.push({
      partnerId: p.id, userId: p.userId, campaignId: p.campaignId, platform: p.platform, handle,
      remoteAccountId: p.swelloAccountMapping?.remoteAccountId ?? null,
      siblingIds: siblings.map((s) => s.id),
      targetIds: moved.filter((t) => !onPartner.has(t.scheduledPostId)).map((t) => t.id),
    });
  }
  return { plans, skipped };
}

async function main() {
  const apply = process.argv.includes("--apply");
  const userId = process.argv.find((a) => a.startsWith("--user="))?.slice("--user=".length);
  const { plans, skipped } = await plan(userId);
  console.log(JSON.stringify({ mode: apply ? "APPLY" : "DRY_RUN", restore: plans, skipped }, null, 1));
  if (!apply) return;
  for (const p of plans) {
    await prisma.$transaction(async (tx) => {
      // Compare-and-set: only a row that is still retired, PARTNER and token-less.
      const restored = await tx.connectedAccount.updateMany({
        where: { id: p.partnerId, provider: "PARTNER", disconnectedAt: { not: null }, ...sameRailWhere(false) },
        data: { disconnectedAt: null },
      });
      if (restored.count !== 1) throw new Error(`restore lost a race for ${p.partnerId}`);
      if (p.targetIds.length) {
        await tx.postTarget.updateMany({
          where: { id: { in: p.targetIds }, status: "SCHEDULED", publishedAt: null, connectedAccountId: { in: p.siblingIds } },
          data: { connectedAccountId: p.partnerId },
        });
      }
    });
    console.log(`restored ${p.partnerId}; moved back ${p.targetIds.length} target(s)`);
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
