/**
 * GET /api/campaigns/joinable/[id] — READ-ONLY preview of an open campaign's
 * config for the join wizard's entry (Resolution B; campaign overhaul Phase 2).
 *
 * ZERO DB WRITES: opening the join wizard no longer creates a replica. This
 * endpoint returns the master's config shaped for the client-held, editable
 * wizard state (parseWizardCampaign consumes it directly); the actual commit
 * happens later at FINISH via POST /api/campaigns/joinable/[id]/join. Abandoning
 * the wizard leaves zero residue precisely because nothing is written here.
 *
 * The `id` returned is the MASTER's id — the wizard uses it as the commit
 * target (the finish POST is /api/campaigns/joinable/<id>/join). `brandId`
 * drives the wizard's CASE A (brand-controlled, read-only lanes) vs CASE B
 * (standalone, fully editable) split.
 *
 * Only the master's join-card config is exposed — the same public-facing lane
 * (name / color / hashtags / daily limit / pay) the joinable LIST already
 * returns. No connected-account identifiers, tokens, or cross-tenant secrets.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { isCreatorCapable } from "@/lib/creator/capability";
import { toNumOrNull } from "@/lib/money";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

async function getHandler(_req: Request, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  // Creator-capable gate (classic CREATOR or a dual-account BRAND opt-in). A
  // non-capable account can't join — surface the same 403 the finish commit
  // returns so the wizard shows the creator-required affordance (never a wizard
  // it can't complete). The 403 body has NO upgradeRequired, so the wizard maps
  // it to notCreator, not the capped screen.
  const me = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true, isCreatorEnabled: true },
  });
  if (!isCreatorCapable(me)) {
    return NextResponse.json(
      { error: "Only creator accounts can join a brand campaign." },
      { status: 403 },
    );
  }

  // OPEN-join gate: only an admin-flagged joinable master previews — a private
  // brand campaign keeps requiring its invite code. Strict master check: a
  // replica (masterCampaignId set) or a non-master row must never be joinable
  // even if isJoinable is somehow set.
  const master = await prisma.campaign.findFirst({
    where: {
      id,
      isJoinable: true,
      archivedAt: null,
      OR: [{ brandId: { not: null } }, { isMaster: true }],
    },
    select: {
      id: true,
      userId: true,
      brandId: true,
      isMaster: true,
      masterCampaignId: true,
      name: true,
      description: true,
      color: true,
      defaultHashtags: true,
      dailyVideos: true,
      paymentPerVideo: true,
      basePayMinViews: true,
      viewBonuses: true,
      viewBonusMode: true,
      cpmRate: true,
      cpmViewUnit: true,
      cpmCapViews: true,
      cpmMinViews: true,
    },
  });
  if (
    !master ||
    master.masterCampaignId ||
    !(master.isMaster || master.userId === master.brandId)
  ) {
    return NextResponse.json(
      { error: "This campaign is not open for joining." },
      { status: 404 },
    );
  }

  // A creator can't join a master they OWN — surface it cleanly at entry rather
  // than letting them fill the whole wizard for a guaranteed finish rejection.
  if (master.userId === userId) {
    return NextResponse.json(
      {
        error:
          "This is a campaign you created — it's already yours. To test joining, use a different creator account.",
      },
      { status: 404 },
    );
  }

  // Shaped for parseWizardCampaign (Decimal money columns serialized to plain
  // numbers). `id` is the master id (the finish-commit target).
  return NextResponse.json({
    id: master.id,
    name: master.name,
    description: master.description,
    color: master.color,
    brandId: master.brandId,
    defaultHashtags: master.defaultHashtags,
    dailyVideos: master.dailyVideos,
    paymentPerVideo: toNumOrNull(master.paymentPerVideo),
    basePayMinViews: master.basePayMinViews,
    viewBonuses: master.viewBonuses,
    viewBonusMode: master.viewBonusMode,
    cpmRate: toNumOrNull(master.cpmRate),
    cpmViewUnit: master.cpmViewUnit,
    cpmCapViews: master.cpmCapViews,
    cpmMinViews: master.cpmMinViews,
  });
}

export const GET = withJsonErrorBoundary(
  "campaigns/joinable/[id] GET",
  getHandler,
);
