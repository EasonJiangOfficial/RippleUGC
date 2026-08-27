/**
 * POST /api/admin/campaigns/[id]/absorb — merge a master campaign into
 * another ACTIVE master (owner directive 2026-07-10; generalized 2026-07-12
 * to also cover master-into-master consolidation under the SAME brand;
 * generalized again to let a STANDALONE master be the TARGET, not just a
 * brand-linked one — owner: "the brand is like a subset of all the master
 * campaigns", i.e. brand is an attribute a master may carry, not a
 * precondition for being a valid merge target).
 *
 * The real-world trap: a standalone master ("Axle", isMaster + brandId null)
 * accrues open-join replicas whose brandId stays null — invisible to the
 * brand's pay cycles and rosters — while the brand also runs its own master
 * ("Axle Platform", userId == brandId). This route folds the standalone into
 * the brand. It ALSO covers a second shape the owner hit in practice: a brand
 * ends up with TWO ACTIVE brand-linked masters under the same brand (e.g. a
 * re-onboarding) and wants one folded into the other — same mechanics, gated
 * to the SAME brand so a merge can never silently move a creator's campaign
 * to a different brand. And a THIRD shape: two standalone masters, one
 * folded into the other — no brand involved on either side.
 *
 *   SOURCE = campaign [id]: an ACTIVE master (isMaster, archivedAt null)
 *     that is EITHER standalone (brandId null — the original path) OR
 *     brand-linked to the SAME brand as TARGET (source.brandId ===
 *     target.brandId — the new path). A brand-linked SOURCE targeting
 *     anything other than its OWN brand's master — a different brand's
 *     master, OR a standalone (brandId null) master — 400s: cross-brand
 *     master merges are not supported, and a brand-linked source silently
 *     losing its brand by folding into a standalone target is exactly that.
 *   TARGET = body.targetMasterId: an ACTIVE master that is EITHER
 *     brand-linked (brandId not null AND userId == brandId) OR standalone
 *     (isMaster true AND brandId null), archivedAt null. Must differ from
 *     SOURCE.
 *
 * In ONE transaction, for every ACTIVE replica of SOURCE:
 *   a. Owner has NO active campaign under TARGET → RE-POINT: masterCampaignId
 *      = target, brandId = target.brandId (null for a standalone target),
 *      name = target.name, logo = target.logo ("the brand one should replace
 *      the other one in terms of the name, image"). If setting name =
 *      target.name would collide with ANOTHER active campaign the owner
 *      already holds by that name (the partial unique (userId, name) on
 *      active rows), keep the replica's own name (still re-brand/re-master/
 *      re-logo) and record it in `keptName`.
 *   b. Owner ALREADY has an active campaign under TARGET → this replica is a
 *      duplicate. Empty (ZERO ConnectedAccounts AND ZERO PlatformPosts) →
 *      soft-archive it (`archivedEmpty`). Otherwise leave it untouched and
 *      report it in `skipped` (account moves have 1-per-platform constraints;
 *      the admin resolves manually).
 *   c. Archive SOURCE itself (archivedAt + isJoinable false) so it stops being
 *      joinable/discoverable — the joinable-browse (GET /api/campaigns/joinable)
 *      and open-join (POST /api/campaigns/joinable/[id]/join) flows both filter
 *      archivedAt: null, so archiving alone removes it from those paths.
 *
 * After the tx, for each RE-POINTED creator (best-effort, never fatal),
 * mirroring lib/campaign/join-campaign.ts's canonical lifecycle:
 *   - brand-linked target → syncBrandInspirationForCreator(target.brandId).
 *     (The BrandMembership upsert for target.brandId — so they're a member
 *     WITHOUT having to request/join, "shouldnt have to request permission" —
 *     happens INSIDE the tx, and is brand-only by nature.)
 *   - standalone target → syncGroupInspirationForCreator(target.id), the
 *     brandless analogue: mutual inspiration among the master's members.
 *   - BOTH shapes → campaign-niche stamp (fill-if-null). Not brand-gated:
 *     group inspiration is reconciled nightly but the niche stamp has NO
 *     reconcile job, so a skipped creator with already-connected accounts
 *     would stay popularNicheId null forever.
 * NO pay copy — absorbed creators keep their own pay lanes (group route
 * copyPay=false).
 *
 * Admin-only (requireAdmin). Plan: docs/plans/admin-campaigns-and-join.md.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import {
  syncBrandInspirationForCreator,
  syncGroupInspirationForCreator,
} from "@/lib/brand-inspiration";
import { stampCreatorNicheFromCampaign } from "@/lib/campaign/niche-stamp";

const schema = z.object({ targetMasterId: z.string().min(1) }).strict();

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const auth = await requireAdmin("page:campaigns");
  if (auth.error) return auth.error;
  const { id } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }
  const { targetMasterId } = parsed.data;

  if (targetMasterId === id) {
    return NextResponse.json(
      { error: "Source and target must be different UGC deals." },
      { status: 400 },
    );
  }

  // SOURCE — the master being folded in. Eligibility (standalone vs.
  // same-brand) is checked below, AFTER the target is loaded — the
  // same-brand path needs target.brandId to compare against.
  const source = await prisma.campaign.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      brandId: true,
      isMaster: true,
      archivedAt: true,
      name: true,
    },
  });
  if (!source || source.archivedAt !== null) {
    return NextResponse.json(
      { error: "Source UGC deal not found (or already archived)." },
      { status: 404 },
    );
  }
  if (!source.isMaster) {
    return NextResponse.json(
      { error: "Source is not a master UGC deal." },
      { status: 400 },
    );
  }

  // TARGET — the master to absorb into: brand-linked OR standalone.
  const target = await prisma.campaign.findUnique({
    where: { id: targetMasterId },
    select: {
      id: true,
      userId: true,
      brandId: true,
      isMaster: true,
      name: true,
      logo: true,
      nicheId: true,
      archivedAt: true,
    },
  });
  if (!target || target.archivedAt !== null) {
    return NextResponse.json(
      { error: "Target master not found (or already archived)." },
      { status: 404 },
    );
  }
  // Two valid target shapes: brand-linked (the master row lives ON the brand
  // org — userId == brandId — with brandId set) OR standalone (brandId null —
  // mirrors the /group route's targetMasterId acceptance). `isMaster` is
  // required on BOTH: the brand-org shape alone does not make a row a master,
  // and the admin campaigns list surfaces `isMaster || (brandId !== null &&
  // userId === brandId)` as "masters", so a brand-owned NON-master row is
  // reachable from the picker. Without this it was accepted and written to
  // while the error string below claimed otherwise.
  const isBrandLinkedTarget =
    target.isMaster && target.brandId !== null && target.userId === target.brandId;
  const isStandaloneTarget = target.isMaster && target.brandId === null;
  if (!isBrandLinkedTarget && !isStandaloneTarget) {
    return NextResponse.json(
      { error: "Target must be an active master UGC deal." },
      { status: 400 },
    );
  }
  // null for a standalone target — every downstream use already treats a
  // null targetBrandId as "no brand" (re-point's brandId, the membership
  // upsert + inspiration/niche sync guards below).
  const targetBrandId = target.brandId;

  // SOURCE eligibility, now that target.brandId is known: standalone
  // (brandId null) is always fine — the original path, and it's ALSO how a
  // standalone source reaches a standalone target (targetBrandId is null on
  // both sides, so this check is vacuously satisfied). Brand-linked is fine
  // ONLY when it's the SAME brand as target — otherwise creators would
  // silently change brands (including silently losing their brand into a
  // standalone target), which is never allowed.
  if (source.brandId !== null && source.brandId !== targetBrandId) {
    return NextResponse.json(
      { error: "Cross-brand master merges are not supported." },
      { status: 400 },
    );
  }

  const now = new Date();

  // Everything structural in ONE interactive transaction: per-replica re-point
  // / archive decisions read prior in-tx writes (sequential, not Promise.all —
  // a second replica owned by the same creator must SEE the first re-point),
  // and the SOURCE archive commits atomically with them.
  const result = await prisma.$transaction(async (tx) => {
    const replicas = await tx.campaign.findMany({
      where: { masterCampaignId: source.id, archivedAt: null },
      select: {
        id: true,
        userId: true,
        name: true,
        user: { select: { name: true, email: true } },
      },
    });

    let absorbed = 0;
    let archivedEmpty = 0;
    const skipped: { campaignId: string; ownerName: string; reason: string }[] = [];
    const keptName: { campaignId: string; ownerName: string }[] = [];
    const repointed: { campaignId: string; ownerId: string }[] = [];

    for (const replica of replicas) {
      const ownerName = replica.user.name || replica.user.email;

      // Does this owner ALREADY have an active campaign under the TARGET master?
      // Exact masterCampaignId link OR the legacy same-name/unlinked fallback a
      // brand-linked master uses everywhere else (admin [id] route targeting).
      //
      // The legacy fallback is BRAND-LINKED TARGETS ONLY. On a brand-linked
      // target the sibling `brandId: <brand>` narrows it to rows that already
      // live under that brand — legacy replicas that predate masterCampaignId.
      // On a STANDALONE target `targetBrandId` is null, and `brandId: null` is
      // the DEFAULT state of every ungrouped creator campaign, so the fallback
      // would match ANY active ungrouped campaign of this owner that merely
      // shares the target master's name — an unrelated campaign, soft-archived
      // as ABSORBED_DUPLICATE while its owner never joins the target (reported
      // as `archivedEmpty`, which reads as "cleaned up a duplicate"). It also
      // preempts the nameClash keep-your-own-name path below, which is the
      // branch actually designed for that collision. Standalone masters only
      // ever link by masterCampaignId, never by name, so branch 1 covers every
      // real case there and branch 2 can only produce false positives.
      const existingInTarget = await tx.campaign.findFirst({
        where: {
          userId: replica.userId,
          archivedAt: null,
          id: { not: replica.id },
          brandId: targetBrandId,
          OR: [
            { masterCampaignId: target.id },
            ...(targetBrandId !== null
              ? [{ masterCampaignId: null, name: target.name }]
              : []),
          ],
        },
        select: { id: true },
      });

      if (existingInTarget) {
        // Duplicate: archive it ONLY if it's truly empty — no attached accounts
        // and no posts on those accounts. Otherwise leave it for a manual move
        // (account rows carry a 1-per-platform unique the admin must resolve).
        const [accountCount, postCount] = await Promise.all([
          tx.connectedAccount.count({ where: { campaignId: replica.id } }),
          tx.platformPost.count({
            where: { connectedAccount: { campaignId: replica.id } },
          }),
        ]);
        if (accountCount === 0 && postCount === 0) {
          await tx.campaign.update({
            where: { id: replica.id },
            data: { archivedAt: now, archiveReason: "ABSORBED_DUPLICATE" },
          });
          archivedEmpty += 1;
        } else {
          skipped.push({
            campaignId: replica.id,
            ownerName,
            reason: `Owner already has a UGC deal under "${target.name}"; this duplicate has ${accountCount} account(s) and ${postCount} post(s) — move manually (accounts are limited to one per platform).`,
          });
        }
        continue;
      }

      // RE-POINT. name = target.name UNLESS the owner already holds ANOTHER
      // active campaign by that exact name (would hit the partial unique) — then
      // keep the replica's own name but still re-brand / re-master / re-logo.
      const nameClash = await tx.campaign.findFirst({
        where: {
          userId: replica.userId,
          name: target.name,
          archivedAt: null,
          id: { not: replica.id },
        },
        select: { id: true },
      });
      const nextName = nameClash ? replica.name : target.name;

      await tx.campaign.update({
        where: { id: replica.id },
        data: {
          masterCampaignId: target.id,
          brandId: targetBrandId,
          name: nextName,
          // Only re-brand the image when the TARGET actually HAS one — a brand
          // master without a logo must not CLEAR the replica's own logo
          // ("replace the image" needs an image to replace with).
          ...(target.logo != null ? { logo: target.logo } : {}),
        },
      });
      // Membership is load-bearing (the brand creators list reads it) — upsert
      // it INSIDE the tx, atomically with the re-point + source archive, so a
      // failure rolls the whole absorb back instead of leaving a re-pointed
      // creator who isn't a member (and a source already archived, which would
      // make a retry 404). Idempotent on (brandId, creatorId). ONLY for a
      // brand-linked target — a standalone target has no brand to join
      // (mirrors join-campaign.ts's `if (master.brandId)` and the /group
      // route's targetMasterId path).
      if (targetBrandId) {
        await tx.brandMembership.upsert({
          where: {
            brandId_creatorId: { brandId: targetBrandId, creatorId: replica.userId },
          },
          create: { brandId: targetBrandId, creatorId: replica.userId },
          update: {},
        });
      }
      absorbed += 1;
      repointed.push({ campaignId: replica.id, ownerId: replica.userId });
      if (nameClash) keptName.push({ campaignId: replica.id, ownerName });
    }

    // Archive the SOURCE master — closes it to new joins and hides it from the
    // joinable browse/join flows (both filter archivedAt: null).
    await tx.campaign.update({
      where: { id: source.id },
      data: { archivedAt: now, archiveReason: "ABSORBED", isJoinable: false },
    });

    return { absorbed, archivedEmpty, skipped, keptName, repointed };
  });

  // Post-tx, per RE-POINTED creator — best-effort side effects (membership is
  // already committed in the tx above). Instant inspiration sync (no lifecycle
  // hook fires on a brandId/masterCampaignId write) + fill-if-null niche stamp;
  // both swallowed, so a hiccup never 500s an absorb that already committed.
  //
  // BOTH target shapes get side effects — mirroring the canonical join
  // lifecycle in lib/campaign/join-campaign.ts, which branches the inspiration
  // sync on brand-vs-standalone and stamps the niche on both:
  //   - brand-linked target → brand-wide sync (syncBrandInspirationForCreator)
  //   - standalone target   → GROUP-scoped sync over the master's members
  //     (syncGroupInspirationForCreator), the brandless analogue. Gating this
  //     on targetBrandId skipped it entirely and left absorbed creators out of
  //     the group's mutual inspiration until the 04:00 reconcile.
  // The niche stamp is shape-independent (it resolves the campaign's own
  // niche), so it is deliberately NOT under the brand gate: unlike group
  // inspiration there is NO reconcile job for it, and its only other trigger is
  // the new-account-connect webhook — an absorbed creator whose accounts are
  // already connected would keep popularNicheId null permanently.
  for (const r of result.repointed) {
    if (targetBrandId) {
      await syncBrandInspirationForCreator(targetBrandId, r.ownerId).catch((e) =>
        console.error("[campaigns/absorb] inspiration sync failed:", e),
      );
    } else {
      await syncGroupInspirationForCreator(target.id, r.ownerId).catch((e) =>
        console.error("[campaigns/absorb] group inspiration sync failed:", e),
      );
    }
    if (target.nicheId) {
      await stampCreatorNicheFromCampaign(r.campaignId, r.ownerId).catch((e) =>
        console.error("[campaigns/absorb] niche stamp failed:", e),
      );
    }
  }

  return NextResponse.json({
    absorbed: result.absorbed,
    archivedEmpty: result.archivedEmpty,
    skipped: result.skipped,
    keptName: result.keptName,
    sourceArchived: true,
  });
}
