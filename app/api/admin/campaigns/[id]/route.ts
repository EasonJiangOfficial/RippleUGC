/**
 * PATCH  /api/admin/campaigns/[id] — edit a campaign (admin)
 *   Accepts branding (name/description/color/nicheId/isJoinable) + the pay
 *   lane (base pay, view bonuses, CPM), mirroring the brand-side
 *   PATCH /api/brand/campaign validation (same zod bounds, the bonus-type
 *   exclusivity rule, and the COMBINED_FLAT monotonic-rate cliff guard).
 *   When the target is a MASTER row (userId == brandId),
 *   brand-controlled fields propagate to every creator replica — the same
 *   BRAND_CONTROLLED_KEYS contract as the brand route.
 * DELETE /api/admin/campaigns/[id] — soft-archive (reversible; archivedAt +
 *   reason "MANUAL"), never a hard delete: posts/accounts/payments survive.
 *
 * Admin-only. Plan: docs/plans/admin-campaigns-and-join.md.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import {
  MAX_PAY_RATE,
  MAX_PAY_VIEWS,
  DUPLICATE_VIEWS_MESSAGE,
  BONUS_EXCLUSIVITY_MESSAGE,
  FLAT_DECREASING_RATE_MESSAGE,
  hasUniqueViewThresholds,
  violatesBonusExclusivity,
  violatesFlatMonotonicRates,
} from "@/lib/pay-validation";
import {
  PAY_LANE_SELECT,
  paySnapshot,
  payConsensus,
} from "@/lib/campaign/pay-consensus";
import {
  notifyCampaignPayUpdated,
  notifyCampaignRetired,
} from "@/lib/notification-service";
import { syncDriveCustomTimesForCampaigns } from "@/lib/drive/custom-times";
import {
  checkVaCapacity,
  capacityRejectionMessage,
  MissingVaProfileError,
} from "@/lib/ultra/va-capacity";
import { DEFAULT_INTERVAL, type CapacityReport } from "@/lib/va/schedule";
import { ULTRA_MANAGED_PLAN } from "@/lib/ultra/managed";

// Propagated fields whose change warrants alerting the creator (the pay lane
// only — silent for name/color/hashtag edits).
const PAY_KEYS = [
  "paymentPerVideo",
  "basePayMinViews",
  "viewBonuses",
  "viewBonusMode",
  "cpmRate",
  "cpmViewUnit",
  "cpmCapViews",
  "cpmTiers",
  "cpmMode",
  "cpmMinViews",
  "tierEvaluationMode",
] as const;

const viewBonusSchema = z.object({
  views: z.number().int().positive().max(MAX_PAY_VIEWS),
  bonus: z.number().min(0).finite().max(MAX_PAY_RATE),
});
const cpmTierSchema = z.object({
  views: z.number().int().positive().max(MAX_PAY_VIEWS),
  ratePerUnit: z.number().min(0).finite().max(MAX_PAY_RATE),
});

// Same bounds as the brand-side patchSchema (app/api/brand/campaign/route.ts)
// minus brand-only knobs (approval, pay-cycle anchors) plus the admin-only
// fields (nicheId, isJoinable).
const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(2000).nullable().optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color")
      .optional(),
    nicheId: z.string().min(1).nullable().optional(),
    isJoinable: z.boolean().optional(),
    paymentPerVideo: z.number().min(0).finite().max(MAX_PAY_RATE).nullable().optional(),
    basePayMinViews: z.number().int().min(0).max(MAX_PAY_VIEWS).optional(),
    viewBonuses: z
      .array(viewBonusSchema)
      .refine(hasUniqueViewThresholds, DUPLICATE_VIEWS_MESSAGE)
      .optional(),
    viewBonusMode: z.enum(["REPLACE", "ADD"]).optional(),
    cpmRate: z.number().min(0).finite().max(MAX_PAY_RATE).nullable().optional(),
    cpmViewUnit: z.number().int().positive().max(MAX_PAY_VIEWS).optional(),
    cpmCapViews: z.number().int().min(0).max(MAX_PAY_VIEWS).nullable().optional(),
    cpmTiers: z
      .array(cpmTierSchema)
      .refine(hasUniqueViewThresholds, DUPLICATE_VIEWS_MESSAGE)
      .optional(),
    cpmMode: z.enum(["ADD", "REPLACE"]).optional(),
    cpmMinViews: z.number().int().min(0).max(MAX_PAY_VIEWS).nullable().optional(),
    tierEvaluationMode: z
      .enum(["PER_VIDEO", "COMBINED_BRACKETED", "COMBINED_FLAT"])
      .optional(),
    defaultHashtags: z.string().max(1000).nullable().optional(),
    dailyVideos: z.number().int().min(0).max(50).optional(),
    // Per-brand posting cadence (minutes) — feeds the VA grid interval + phase
    // feasibility. Bounded to a sane 15min–24h window. Additive (Inc 5).
    postIntervalMin: z.number().int().min(15).max(1440).nullable().optional(),
    // Brand-org contact hint the VA pastes into the brand's Discord/Slack. NOT
    // pay, NOT a BRAND_CONTROLLED replica key — no propagation, no creator
    // notify. Only meaningful for brand-sponsored campaigns (brandId != null).
    brandContactNote: z.string().max(2000).nullable().optional(),
  })
  .strict();

type Params = { params: Promise<{ id: string }> };

/**
 * GET — master detail for the admin editor: the master's own stored pay lane
 * plus the GROUP's live pay consensus. Creators in a group can legitimately
 * run different pay (grouping never rewrites theirs — owner 2026-07-01), so
 * the editor defaults to the shared structure when uniform, otherwise the
 * most common one, with matching/total counts so the admin sees the spread.
 */
export async function GET(_req: NextRequest, { params }: Params) {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;
  const { id } = await params;

  const campaign = await prisma.campaign.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      brandId: true,
      isMaster: true,
      name: true,
      dailyVideos: true,
      defaultHashtags: true,
      postIntervalMin: true,
      brandContactNote: true,
      ...PAY_LANE_SELECT,
    },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const isMaster =
    campaign.isMaster ||
    (campaign.brandId !== null && campaign.userId === campaign.brandId);

  let groupPay: ReturnType<typeof payConsensus> = null;
  let groupHashtags: string | null = null;
  if (isMaster) {
    // Same replica targeting as PATCH propagation / DELETE cascade: exact
    // link for standalone masters; brand-linked adds the legacy same-name
    // fallback for unlinked rows.
    const replicas = await prisma.campaign.findMany({
      where: campaign.brandId
        ? {
            brandId: campaign.brandId,
            archivedAt: null,
            NOT: { userId: campaign.brandId },
            OR: [
              { masterCampaignId: campaign.id },
              { masterCampaignId: null, name: campaign.name },
            ],
          }
        : { masterCampaignId: campaign.id, archivedAt: null },
      select: { ...PAY_LANE_SELECT, defaultHashtags: true },
    });
    groupPay = payConsensus(replicas);
    // Most-common NON-EMPTY hashtags among the group's creators, so a blank
    // master pre-fills the group's prevailing tags (owner 2026-07-02).
    groupHashtags = mostCommonHashtags(replicas);
  }

  return NextResponse.json({
    master: {
      ...paySnapshot(campaign),
      dailyVideos: campaign.dailyVideos,
      defaultHashtags: campaign.defaultHashtags,
      postIntervalMin: campaign.postIntervalMin,
      brandContactNote: campaign.brandContactNote,
      // Brand-sponsored gate for the editor (brandContactNote is brand-only).
      isBrandSponsored: campaign.brandId !== null,
    },
    groupPay,
    groupHashtags,
  });
}

/** Most-common non-empty defaultHashtags among a group's creators (ties → the
 *  lexicographically-smaller string, for determinism). Null when none set. */
function mostCommonHashtags(
  rows: readonly { defaultHashtags: string | null }[],
): string | null {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const h = (r.defaultHashtags ?? "").trim();
    if (h) counts.set(h, (counts.get(h) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestN = 0;
  for (const [h, n] of counts) {
    if (n > bestN || (n === bestN && best !== null && h < best)) {
      best = h;
      bestN = n;
    }
  }
  return best;
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;
  const { id } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }
  const data = parsed.data;

  const campaign = await prisma.campaign.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      brandId: true,
      isMaster: true,
      name: true,
      viewBonuses: true,
      cpmRate: true,
      cpmTiers: true,
      // Needed to compute the RESULTING tier-evaluation mode for the
      // COMBINED_FLAT monotonic-rate guard when the payload omits the mode.
      tierEvaluationMode: true,
    },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  if (data.nicheId) {
    const niche = await prisma.niche.findUnique({
      where: { id: data.nicheId },
      select: { id: true },
    });
    if (!niche) return NextResponse.json({ error: "Niche not found" }, { status: 404 });
  }

  const updateData: Record<string, unknown> = {};
  if (data.name !== undefined) updateData.name = data.name;
  if (data.description !== undefined) updateData.description = data.description;
  if (data.color !== undefined) updateData.color = data.color;
  if (data.nicheId !== undefined) updateData.nicheId = data.nicheId;
  if (data.isJoinable !== undefined) updateData.isJoinable = data.isJoinable;
  if (data.paymentPerVideo !== undefined) updateData.paymentPerVideo = data.paymentPerVideo;
  if (data.basePayMinViews !== undefined) updateData.basePayMinViews = data.basePayMinViews;
  if (data.viewBonuses !== undefined)
    updateData.viewBonuses = [...data.viewBonuses].sort((a, b) => a.views - b.views);
  if (data.viewBonusMode !== undefined) updateData.viewBonusMode = data.viewBonusMode;
  if (data.cpmRate !== undefined) updateData.cpmRate = data.cpmRate;
  if (data.cpmViewUnit !== undefined) updateData.cpmViewUnit = data.cpmViewUnit;
  if (data.cpmCapViews !== undefined) updateData.cpmCapViews = data.cpmCapViews;
  if (data.cpmTiers !== undefined)
    updateData.cpmTiers = [...data.cpmTiers].sort((a, b) => a.views - b.views);
  if (data.cpmMode !== undefined) updateData.cpmMode = data.cpmMode;
  if (data.cpmMinViews !== undefined) updateData.cpmMinViews = data.cpmMinViews;
  if (data.tierEvaluationMode !== undefined)
    updateData.tierEvaluationMode = data.tierEvaluationMode;
  if (data.dailyVideos !== undefined) updateData.dailyVideos = data.dailyVideos;
  if (data.postIntervalMin !== undefined)
    updateData.postIntervalMin = data.postIntervalMin;
  // brandContactNote: brand-org contact detail — write on the master only, no
  // propagation, no creator notify (deliberately NOT in BRAND_CONTROLLED_KEYS).
  // SCOPED to brand-sponsored campaigns (brandId != null) server-side: the field
  // is meaningless for a non-brand campaign and the GET's isBrandSponsored gate
  // is a UI hint, not a security boundary. Silently ignore it on non-brand rows.
  if (data.brandContactNote !== undefined && campaign.brandId !== null)
    updateData.brandContactNote = data.brandContactNote;
  if (data.defaultHashtags !== undefined) {
    if (data.defaultHashtags === null) {
      updateData.defaultHashtags = null;
    } else {
      // Max 5 tags server-side, each #-prefixed (same rule as the brand route).
      const tags = data.defaultHashtags
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
        .slice(0, 5)
        .map((t) => (t.startsWith("#") ? t : `#${t}`));
      updateData.defaultHashtags = tags.length > 0 ? tags.join(" ") : null;
    }
  }

  // Bonus-type exclusivity (view bonuses XOR CPM) on the RESULTING structure —
  // same edit-boundary rule as the brand route.
  if (
    data.viewBonuses !== undefined ||
    data.cpmRate !== undefined ||
    data.cpmTiers !== undefined
  ) {
    const resulting = {
      viewBonuses:
        data.viewBonuses !== undefined
          ? data.viewBonuses
          : ((campaign.viewBonuses as ReadonlyArray<unknown> | null) ?? null),
      cpmRate: data.cpmRate !== undefined ? data.cpmRate : campaign.cpmRate,
      cpmTiers:
        data.cpmTiers !== undefined
          ? data.cpmTiers
          : ((campaign.cpmTiers as ReadonlyArray<unknown> | null) ?? null),
    };
    if (violatesBonusExclusivity(resulting)) {
      return NextResponse.json({ error: BONUS_EXCLUSIVITY_MESSAGE }, { status: 400 });
    }
  }

  // COMBINED_FLAT monotonic-rate guard on the RESULTING mode + schedule
  // (payload merged over the current row), same edit-boundary rule as
  // PATCH /api/brand/campaign. COMBINED_FLAT reprices EVERY view at the highest
  // crossed tier's rate, so a downward rate step at a higher threshold slashes
  // total pay when a creator crosses it (a payout cliff). Only COMBINED_FLAT is
  // restricted — marginal brackets (PER_VIDEO / COMBINED_BRACKETED) never invert
  // (F5). Runs BEFORE any write.
  if (
    data.tierEvaluationMode !== undefined ||
    data.cpmRate !== undefined ||
    data.cpmTiers !== undefined
  ) {
    const resultingMode =
      data.tierEvaluationMode ?? campaign.tierEvaluationMode;
    if (resultingMode === "COMBINED_FLAT") {
      const resultingRate =
        data.cpmRate !== undefined ? data.cpmRate : campaign.cpmRate;
      const resultingTiers =
        data.cpmTiers !== undefined
          ? data.cpmTiers
          : ((campaign.cpmTiers as ReadonlyArray<{
              views: number;
              ratePerUnit: number;
            }> | null) ?? null);
      if (
        violatesFlatMonotonicRates({
          cpmRate: resultingRate,
          cpmTiers: resultingTiers,
        })
      ) {
        return NextResponse.json(
          { error: FLAT_DECREASING_RATE_MESSAGE },
          { status: 400 },
        );
      }
    }
  }

  // Active-name uniqueness for the owner.
  if (updateData.name && updateData.name !== campaign.name) {
    const dup = await prisma.campaign.findFirst({
      where: {
        userId: campaign.userId,
        name: updateData.name as string,
        archivedAt: null,
        NOT: { id: campaign.id },
      },
      select: { id: true },
    });
    if (dup) {
      return NextResponse.json(
        { error: "A campaign with that name already exists" },
        { status: 409 },
      );
    }
  }

  // ── Capacity/phase guard (Inc 5, §2.2) ──────────────────────────────────
  // A dailyVideos OR postIntervalMin change alters the VA grid load. If the
  // affected creator(s) are VA-managed, verify every affected VA's shift still
  // absorbs the resulting roster BEFORE committing. Account for master→replica
  // propagation — guard the VA of EVERY affected creator, not just the master's.
  // Do NOT reimplement the math (shared capacityGuard decides).
  const dailyChanging = typeof updateData.dailyVideos === "number";
  const intervalChanging = data.postIntervalMin !== undefined;
  if (dailyChanging || intervalChanging) {
    const editIsMaster =
      campaign.isMaster ||
      (campaign.brandId !== null && campaign.userId === campaign.brandId);
    // Only DISPATCH-SCHEDULABLE campaigns occupy a VA grid: the SAME shared
    // predicate loadVaRosterCampaignSlots (schedule-context.ts) uses — the
    // campaign's OWNER is on the ULTRA plan (isUltraManagedPlan). Ultra is
    // Ripple's own creator offer, so an Ultra creator's own / community / brand
    // campaign ALL occupy the VA grid; a non-Ultra creator's campaign never does.
    // Editing a non-Ultra creator's campaign can't affect any VA grid, so
    // restricting `affected` to Ultra-owned rows both SKIPS the guard entirely
    // for such an edit (affected empty) and keeps non-Ultra rows out of
    // overrideCampaigns for a managed one. (The old brand-sponsored filter —
    // brandId set + non-COMMUNITY brand — is retired; it undercounted an Ultra
    // creator's own / community campaigns, which DO consume VA capacity.)
    const affectedWhere =
      editIsMaster && campaign.brandId
        ? {
            brandId: campaign.brandId,
            archivedAt: null,
            NOT: { userId: campaign.brandId },
            OR: [
              { masterCampaignId: campaign.id },
              { masterCampaignId: null, name: campaign.name },
            ],
            user: { plan: ULTRA_MANAGED_PLAN },
          }
        : {
            id: campaign.id,
            user: { plan: ULTRA_MANAGED_PLAN },
          };
    const affected = await prisma.campaign.findMany({
      where: affectedWhere,
      select: { id: true, userId: true, dailyVideos: true, postIntervalMin: true },
    });

    if (affected.length > 0) {
      // Build the post-edit CampaignSlot for each affected campaign.
      const overrideCampaigns = affected.map((c) => ({
        campaignId: c.id,
        creatorId: c.userId,
        dailyVideos: dailyChanging
          ? (updateData.dailyVideos as number)
          : c.dailyVideos,
        intervalMin: intervalChanging
          ? (data.postIntervalMin ?? DEFAULT_INTERVAL)
          : (c.postIntervalMin ?? DEFAULT_INTERVAL),
        accountKey: c.id,
      }));
      const affectedCreatorIds = [...new Set(affected.map((a) => a.userId))];
      const vaRows = await prisma.vaAssignment.findMany({
        where: { creatorUserId: { in: affectedCreatorIds } },
        select: { vaUserId: true },
      });
      const vaIds = [...new Set(vaRows.map((v) => v.vaUserId))];
      for (const vaUserId of vaIds) {
        // `requireProfile` so a VA with no shift is SKIPPED rather than guarded
        // against fabricated default hours — match dispatch, which throws + holds
        // that VA's posts. The missing profile surfaces at dispatch time, not as
        // a spurious accept/reject of an unrelated pay/cadence edit.
        let report: CapacityReport;
        try {
          report = await checkVaCapacity(vaUserId, {
            overrideCampaigns,
            requireProfile: true,
          });
        } catch (e) {
          if (e instanceof MissingVaProfileError) continue;
          throw e;
        }
        if (!report.ok) {
          return NextResponse.json(
            { error: capacityRejectionMessage(report) },
            { status: 409 },
          );
        }
      }
    }
  }

  await prisma.campaign.update({ where: { id: campaign.id }, data: updateData });

  // Standalone open masters: dailyVideos is a content quota (not pay) — propagate
  // to linked replicas so Drive scheduling reads the updated target on the
  // creator copy the worker actually uses.
  if (
    campaign.isMaster &&
    !campaign.brandId &&
    typeof updateData.dailyVideos === "number"
  ) {
    const replicaWhere = { masterCampaignId: campaign.id };
    await prisma.campaign.updateMany({
      where: replicaWhere,
      data: { dailyVideos: updateData.dailyVideos },
    });
    try {
      const replicaIds = await prisma.campaign.findMany({
        where: replicaWhere,
        select: { id: true },
      });
      if (updateData.dailyVideos > 0) {
        await syncDriveCustomTimesForCampaigns(
          replicaIds.map((r) => r.id),
          updateData.dailyVideos,
        );
      }
    } catch (err) {
      console.error(
        "[admin/campaigns] standalone master drive customTimes sync failed:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  // Master row → propagate brand-controlled fields to THIS master's creator
  // replicas (subset of the PATCH /api/brand/campaign contract — the brand-only
  // knobs payCycleFrequency/requireApproval/approvalMode aren't editable here).
  // nicheId/isJoinable are master-only concepts and deliberately NOT propagated.
  //
  // Targeting: a brand can own SEVERAL masters (unlike the brand route's
  // singleton contract), so the where-clause must select only replicas OF THIS
  // master — exact masterCampaignId link, plus the legacy fallback of unlinked
  // replicas matching the master's PRE-update name. A plain brandId match
  // would overwrite the OTHER masters' replicas too.
  const isMaster =
    campaign.isMaster ||
    (campaign.brandId !== null && campaign.userId === campaign.brandId);
  // STANDALONE masters are a SEED, not a controller (owner 2026-07-01):
  // grouping/joining copies the master's values once, but creators keep full
  // ownership of their pay afterwards — different creators in one group can
  // run different rates. So master edits propagate ONLY for brand-linked
  // masters (the existing brand-controlled contract).
  if (isMaster && campaign.brandId) {
    // Standalone masters (no brand) target replicas by the exact link only;
    // branded masters keep the legacy same-name fallback for unlinked rows.
    const replicaWhere = campaign.brandId
      ? {
          brandId: campaign.brandId,
          NOT: { userId: campaign.brandId },
          OR: [
            { masterCampaignId: campaign.id },
            { masterCampaignId: null, name: campaign.name },
          ],
        }
      : { masterCampaignId: campaign.id };
    const BRAND_CONTROLLED_KEYS = new Set([
      "name",
      "paymentPerVideo",
      "basePayMinViews",
      "viewBonuses",
      "viewBonusMode",
      "cpmRate",
      "cpmViewUnit",
      "cpmCapViews",
      "cpmTiers",
      "cpmMode",
      "cpmMinViews",
      "tierEvaluationMode",
      "defaultHashtags",
      "dailyVideos",
      // Per-brand posting cadence: like dailyVideos it's a content/scheduling
      // field the worker reads off the creator REPLICA, so it must propagate for
      // an admin to widen the interval and fix a phase-infeasible VA roster. Not
      // pay → no creator notify (PAY_KEYS unchanged).
      "postIntervalMin",
      "color",
      "description",
    ]);
    const propagateData = Object.fromEntries(
      Object.entries(updateData).filter(([k]) => BRAND_CONTROLLED_KEYS.has(k)),
    );
    if (Object.keys(propagateData).length > 0) {
      if ("name" in propagateData) {
        // Per-row updates so one (userId, name) collision doesn't block the rest.
        const rows = await prisma.campaign.findMany({
          where: replicaWhere,
          select: { id: true },
        });
        await Promise.all(
          rows.map((r) =>
            prisma.campaign
              .update({ where: { id: r.id }, data: propagateData })
              .catch(() => null),
          ),
        );
      } else {
        await prisma.campaign.updateMany({
          where: replicaWhere,
          data: propagateData,
        });
      }


      if (
        typeof propagateData.dailyVideos === "number" &&
        propagateData.dailyVideos > 0
      ) {
        try {
          const replicaIds = await prisma.campaign.findMany({
            where: replicaWhere,
            select: { id: true },
          });
          await syncDriveCustomTimesForCampaigns(
            replicaIds.map((r) => r.id),
            propagateData.dailyVideos,
          );
        } catch (err) {
          console.error(
            "[admin/campaigns] drive customTimes sync failed:",
            err instanceof Error ? err.message : err,
          );
        }
      }
      // Alert the affected creators when their PAY terms changed. Best-effort:
      // a notification hiccup must never fail the admin's edit.
      if (PAY_KEYS.some((k) => k in propagateData)) {
        try {
          const replicas = await prisma.campaign.findMany({
            where: replicaWhere,
            select: { userId: true, user: { select: { emailOnCampaignUpdates: true } } },
          });
          await notifyCampaignPayUpdated({
            recipients: replicas.map((r) => ({
              userId: r.userId,
              emailOnCampaignUpdates: r.user.emailOnCampaignUpdates,
            })),
            campaignId: campaign.id,
            campaignName: (updateData.name as string | undefined) ?? campaign.name,
            // Inside `if (isMaster && campaign.brandId)` → brandId is the org
            // (?? undefined guards TS property-narrowing loss across awaits).
            orgId: campaign.brandId ?? undefined,
          });
        } catch (err) {
          console.error(
            "[admin/campaigns] pay-change notify failed:",
            err instanceof Error ? err.message : err,
          );
        }
      }
    }
  }

  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;
  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, archivedAt: null },
    select: { id: true, name: true, userId: true, brandId: true, isMaster: true },
  });
  if (!campaign) {
    return NextResponse.json(
      { error: "Campaign not found (or already archived)" },
      { status: 404 },
    );
  }

  const now = new Date();
  const isMaster =
    campaign.isMaster ||
    (campaign.brandId !== null && campaign.userId === campaign.brandId);

  // Replica creators that are ABOUT to be archived with this master — captured
  // BEFORE the transaction stamps archivedAt (the where-clause targets active
  // rows). Only these creators get the "campaign retired" alert.
  const retireWhere =
    isMaster && campaign.brandId
      ? {
          brandId: campaign.brandId,
          archivedAt: null,
          NOT: { userId: campaign.brandId },
          OR: [
            { masterCampaignId: campaign.id },
            { masterCampaignId: null, name: campaign.name },
          ],
        }
      : isMaster
        ? { masterCampaignId: campaign.id, archivedAt: null }
        : null;
  const retireRecipients = retireWhere
    ? await prisma.campaign.findMany({
        where: retireWhere,
        select: { userId: true, user: { select: { emailOnCampaignUpdates: true } } },
      })
    : [];

  // Soft archive — reversible, keeps every post/account/payment intact.
  // Archiving a MASTER retires the campaign globally: the master closes to
  // new joins (isJoinable false; invite-accept + getOrCreateBrandCampaign
  // also skip archived masters) AND its creator replicas archive with it —
  // otherwise creators keep posting into a campaign the admin shut down.
  await prisma.$transaction([
    prisma.campaign.update({
      where: { id: campaign.id },
      data: { archivedAt: now, archiveReason: "ADMIN_RETIRED", isJoinable: false },
    }),
    ...(isMaster
      ? [
          prisma.campaign.updateMany({
            where: campaign.brandId
              ? {
                  brandId: campaign.brandId,
                  archivedAt: null,
                  NOT: { userId: campaign.brandId },
                  OR: [
                    { masterCampaignId: campaign.id },
                    { masterCampaignId: null, name: campaign.name },
                  ],
                }
              : { masterCampaignId: campaign.id, archivedAt: null },
            data: { archivedAt: now, archiveReason: "ADMIN_RETIRED" },
          }),
        ]
      : []),
  ]);

  // Alert the affected creators their campaign was retired. Best-effort — the
  // archive already succeeded; a notification failure must not 500 the admin.
  if (retireRecipients.length > 0) {
    try {
      await notifyCampaignRetired({
        recipients: retireRecipients.map((r) => ({
          userId: r.userId,
          emailOnCampaignUpdates: r.user.emailOnCampaignUpdates,
        })),
        campaignId: campaign.id,
        campaignName: campaign.name,
        // Standalone (brand-less) masters have no org Discord → undefined = no ping.
        orgId: campaign.brandId ?? undefined,
      });
    } catch (err) {
      console.error(
        "[admin/campaigns] retire notify failed:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  return NextResponse.json({ ok: true });
}
