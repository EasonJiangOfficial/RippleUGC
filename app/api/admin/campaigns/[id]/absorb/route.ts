/**
 * POST /api/admin/campaigns/[id]/absorb — merge a master campaign into a
 * BRAND-linked master (owner directive 2026-07-10; generalized 2026-07-12 to
 * also cover master-into-master consolidation under the SAME brand).
 *
 * The real-world trap: a standalone master ("Axle", isMaster + brandId null)
 * accrues open-join replicas whose brandId stays null — invisible to the
 * brand's pay cycles and rosters — while the brand also runs its own master
 * ("Axle Platform", userId == brandId). This route folds the standalone into
 * the brand. It ALSO covers a second shape the owner hit in practice: a brand
 * ends up with TWO ACTIVE brand-linked masters under the same brand (e.g. a
 * re-onboarding) and wants one folded into the other — same mechanics, gated
 * to the SAME brand so a merge can never silently move a creator's campaign
 * to a different brand:
 *
 *   SOURCE = campaign [id]: an ACTIVE master (isMaster, archivedAt null)
 *     that is EITHER standalone (brandId null — the original path) OR
 *     brand-linked to the SAME brand as TARGET (source.brandId ===
 *     target.brandId — the new path). A brand-linked SOURCE under a
 *     DIFFERENT brand than TARGET 400s — cross-brand master merges are not
 *     supported.
 *   TARGET = body.targetMasterId: an ACTIVE brand-linked master (brandId not
 *     null AND userId == brandId, archivedAt null). Must differ from SOURCE.
 *
 * In ONE transaction, for every ACTIVE replica of SOURCE:
 *   a. Owner has NO active campaign under TARGET → RE-POINT: masterCampaignId
 *      = target, brandId = target.brandId, name = target.name, logo =
 *      target.logo ("the brand one should replace the other one in terms of
 *      the name, image"). If setting name = target.name would collide with
 *      ANOTHER active campaign the owner already holds by that name (the
 *      partial unique (userId, name) on active rows), keep the replica's own
 *      name (still re-brand/re-master/re-logo) and record it in `keptName`.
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
 * After the tx, for each RE-POINTED creator: BrandMembership upsert for
 * target.brandId (so they're a member WITHOUT having to request/join —
 * "shouldnt have to request permission") + the group route's best-effort
 * side effects (syncBrandInspirationForCreator, campaign-niche stamp). NO pay
 * copy — absorbed creators keep their own pay lanes (group route copyPay=false).
 *
 * Admin-only (requireAdmin). Plan: docs/plans/admin-campaigns-and-join.md.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { syncBrandInspirationForCreator } from "@/lib/brand-inspiration";
import { stampCreatorNicheFromCampaign } from "@/lib/campaign/niche-stamp";

const schema = z.object({ targetMasterId: z.string().min(1) }).strict();

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const auth = await requireAdmin();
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
      { error: "Source and target must be different campaigns." },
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
      { error: "Source campaign not found (or already archived)." },
      { status: 404 },
    );
  }
  if (!source.isMaster) {
    return NextResponse.json(
      { error: "Source is not a master campaign." },
      { status: 400 },
    );
  }

  // TARGET — the brand-linked master to absorb into.
  const target = await prisma.campaign.findUnique({
    where: { id: targetMasterId },
    select: {
      id: true,
      userId: true,
      brandId: true,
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
  // Brand-linked master shape: the master row lives ON the brand org
  // (userId == brandId) with brandId set.
  if (target.brandId === null || target.userId !== target.brandId) {
    return NextResponse.json(
      { error: "Target must be an active brand-linked master campaign." },
      { status: 400 },
    );
  }
  const targetBrandId = target.brandId;

  // SOURCE eligibility, now that target.brandId is known: standalone
  // (brandId null) is always fine — the original path. Brand-linked is fine
  // ONLY when it's the SAME brand as target — otherwise creators would
  // silently change brands, which is never allowed.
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
      const existingInTarget = await tx.campaign.findFirst({
        where: {
          userId: replica.userId,
          archivedAt: null,
          id: { not: replica.id },
          brandId: targetBrandId,
          OR: [
            { masterCampaignId: target.id },
            { masterCampaignId: null, name: target.name },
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
            reason: `Owner already has a campaign under "${target.name}"; this duplicate has ${accountCount} account(s) and ${postCount} post(s) — move manually (accounts are limited to one per platform).`,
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
      // make a retry 404). Idempotent on (brandId, creatorId).
      await tx.brandMembership.upsert({
        where: {
          brandId_creatorId: { brandId: targetBrandId, creatorId: replica.userId },
        },
        create: { brandId: targetBrandId, creatorId: replica.userId },
        update: {},
      });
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

  // Post-tx, per RE-POINTED creator — the group route's best-effort side
  // effects ONLY (membership is committed in the tx above). Instant mutual
  // inspiration (no lifecycle hook fires on a brandId write) + fill-if-null
  // niche stamp; both swallowed + reconciled daily, so a hiccup never 500s an
  // absorb that already committed.
  for (const r of result.repointed) {
    await syncBrandInspirationForCreator(targetBrandId, r.ownerId).catch((e) =>
      console.error("[campaigns/absorb] inspiration sync failed:", e),
    );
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
