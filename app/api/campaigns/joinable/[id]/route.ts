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
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";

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
      // The rest of the pay structure. The join wizard renders the SAME
      // shared PayStructureForm the campaign/finances pages do, so anything
      // that form displays has to come down here or the preview shows a
      // default that is not what the master actually pays. cpmTiers/cpmMode/
      // tierEvaluationMode are additionally *writable* through the join
      // finish-commit; the Stack 2 lanes (aggregation/freeze/retainer) are
      // display-only there and locked client-side.
      cpmTiers: true,
      cpmMode: true,
      tierEvaluationMode: true,
      viewAggregationMode: true,
      viewFreezeDays: true,
      retainerEnabled: true,
      retainerAmount: true,
      flatRateEnabled: true,
      flatRateAmount: true,
      // brand.orgType — REQUIRED to compute `brandSponsored` below via the
      // canonical isBrandSponsoredCampaign predicate (a COMMUNITY-org master
      // carries a brandId but is NOT brand-sponsored, so its joiner controls
      // steps 2-4). Without it the fail-closed branch treats the master as
      // sponsored (locked).
      brand: { select: { orgType: true } },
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

  // SELF-JOIN IS ALLOWED for STANDALONE masters (owner report 2026-07-17, NARROWED
  // after Codex R2 #1): a creator who OWNS this open STANDALONE (brandId null)
  // master may preview and run the wizard exactly like any other creator — the
  // finish-commit (POST .../join) creates their own linked replica without ever
  // mutating the master. But a BRANDED master the caller OWNS is rejected at entry
  // so the wizard never opens for it: its replica would take the org-root
  // userId===brandId shape → filtered out of every creator surface / rejected by
  // the post + draft writers (an unusable campaign). Mirrors the finish-commit's
  // OWN_CAMPAIGN guard so entry and finish agree.
  if (master.userId === userId && master.brandId !== null) {
    return NextResponse.json(
      {
        error:
          "This campaign belongs to your brand — it's already yours. Manage it from your brand's campaigns instead of joining it.",
      },
      { status: 404 },
    );
  }

  // Whether the wizard locks the brand-controlled lanes (hashtags/daily/pay) —
  // the client can't read orgType off the payload, so decide it here. Computed
  // from the canonical isBrandSponsoredCampaign predicate. FAIL CLOSED: a
  // brand-linked master whose orgType didn't load reads as sponsored (locked);
  // isBrandSponsoredCampaign returns false for a missing orgType (fail-OPEN for
  // THIS lock decision), so treat "brandId set but orgType absent" as sponsored.
  const brandSponsored =
    master.brandId !== null && master.brand?.orgType == null
      ? true
      : isBrandSponsoredCampaign(master);

  // Shaped for parseWizardCampaign (Decimal money columns serialized to plain
  // numbers). `id` is the master id (the finish-commit target). `brandSponsored`
  // drives the wizard's read-only lanes (a COMMUNITY-org master is editable).
  return NextResponse.json({
    id: master.id,
    name: master.name,
    description: master.description,
    color: master.color,
    brandId: master.brandId,
    brandSponsored,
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
    cpmTiers: master.cpmTiers,
    cpmMode: master.cpmMode,
    tierEvaluationMode: master.tierEvaluationMode,
    viewAggregationMode: master.viewAggregationMode,
    viewFreezeDays: master.viewFreezeDays,
    retainerEnabled: master.retainerEnabled,
    retainerAmount: toNumOrNull(master.retainerAmount),
    flatRateEnabled: master.flatRateEnabled,
    flatRateAmount: toNumOrNull(master.flatRateAmount),
  });
}

export const GET = withJsonErrorBoundary(
  "campaigns/joinable/[id] GET",
  getHandler,
);
