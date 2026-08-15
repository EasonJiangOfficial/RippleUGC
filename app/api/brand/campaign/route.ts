/**
 * GET   /api/brand/campaign — fetch the brand's single UGC-program campaign + stats
 * PATCH /api/brand/campaign — update settings on the brand's single campaign
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import { toNum, toNumOrNull } from "@/lib/money";
import {
  hasUniqueViewThresholds,
  DUPLICATE_VIEWS_MESSAGE,
  MAX_PAY_RATE,
  MAX_PAY_VIEWS,
  violatesFlatMonotonicRates,
  FLAT_DECREASING_RATE_MESSAGE,
} from "@/lib/pay-validation";
import { sanitizeAnchorDays } from "@/lib/pay-cycle-dates";
import { notifyCampaignPayUpdated } from "@/lib/notification-service";
import { syncDriveCustomTimesForCampaigns } from "@/lib/drive/custom-times";
import { REQUIRED_PLATFORM_OPTIONS } from "@/lib/campaign/required-platforms";

// Propagated fields whose change is worth alerting the creator about: the pay
// lane only. Name/color/hashtag edits propagate silently.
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
  // Stack 2: counting rules + retainer are pay terms too.
  "viewAggregationMode",
  "viewFreezeDays",
  "retainerEnabled",
  "retainerAmount",
  "flatRateEnabled",
  "flatRateAmount",
  // Pay stack 3: cycle payout maturity window — post-close top-up eligibility
  // is a pay term same as the freeze/aggregation settings above.
  "cyclePayoutMode",
  "maturityWindowDays",
] as const;

// .finite()/.max() + the unique-thresholds refine: see lib/pay-validation.ts
// (Infinity/1e300 500s at the Decimal write; duplicate thresholds pay
// order-dependently — adversarial review findings 4 + 5, PR #280).
const viewBonusSchema = z.object({
  views: z.number().min(0).finite().max(MAX_PAY_VIEWS),
  bonus: z.number().min(0).finite().max(MAX_PAY_RATE),
});

const cpmTierSchema = z.object({
  views: z.number().int().positive().max(MAX_PAY_VIEWS),
  ratePerUnit: z.number().min(0).finite().max(MAX_PAY_RATE),
});

const patchSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color")
    .optional(),
  paymentPerVideo: z.number().min(0).finite().max(MAX_PAY_RATE).nullable().optional(),
  basePayMinViews: z.number().int().min(0).max(MAX_PAY_VIEWS).optional(),
  viewBonuses: z
    .array(viewBonusSchema)
    .refine(hasUniqueViewThresholds, DUPLICATE_VIEWS_MESSAGE)
    .optional(),
  viewBonusMode: z.enum(["REPLACE", "ADD"]).optional(),
  // CPM component — rate per cpmViewUnit views, optional cap + marginal
  // tiers; composable with base pay + bonuses (lib/pay-cpm.ts).
  cpmRate: z.number().min(0).finite().max(MAX_PAY_RATE).nullable().optional(),
  cpmViewUnit: z.number().int().positive().max(MAX_PAY_VIEWS).optional(),
  cpmCapViews: z.number().int().min(0).max(MAX_PAY_VIEWS).nullable().optional(),
  cpmTiers: z
    .array(cpmTierSchema)
    .refine(hasUniqueViewThresholds, DUPLICATE_VIEWS_MESSAGE)
    .optional(),
  // ADD = CPM rides on top of base pay (default, today's behavior);
  // REPLACE = the creator earns the better of base+bonus or CPM.
  cpmMode: z.enum(["ADD", "REPLACE"]).optional(),
  // The floor where CPM starts counting. null/0 = from the first view.
  cpmMinViews: z.number().int().min(0).max(MAX_PAY_VIEWS).nullable().optional(),
  // How the CPM rate tiers are evaluated across the creator's period videos.
  // PER_VIDEO (default, today's behavior) | COMBINED_BRACKETED (marginal, like
  // tax brackets) | COMBINED_FLAT (retroactive once a threshold is crossed).
  tierEvaluationMode: z
    .enum(["PER_VIDEO", "COMBINED_BRACKETED", "COMBINED_FLAT"])
    .optional(),
  // Stack 2: how a cross-platform video group's views feed pay math.
  // HIGHEST (default, today) = best platform's count; COMBINED = platforms sum.
  viewAggregationMode: z.enum(["HIGHEST", "COMBINED"]).optional(),
  // Stack 2: per-campaign view counting window in days (1-365, matching the
  // admin site-setting bounds). null = inherit the admin site setting.
  viewFreezeDays: z.number().int().min(1).max(365).nullable().optional(),
  // Stack 2: fixed per-creator-per-cycle retainer, paid at cycle close to
  // every active roster member (zero-post creators included; no proration).
  retainerEnabled: z.boolean().optional(),
  retainerAmount: z.number().min(0).finite().max(MAX_PAY_RATE).nullable().optional(),
  // One-time flat rate — a SINGLE payment per creator per campaign. Once-only
  // is enforced by CampaignFlatRateClaim at close, never by this config, so
  // raising the amount or re-arming the lane cannot re-pay an already-paid
  // creator.
  flatRateEnabled: z.boolean().optional(),
  flatRateAmount: z.number().min(0).finite().max(MAX_PAY_RATE).nullable().optional(),
  payCycleFrequency: z
    .enum(["NONE", "WEEKLY", "BIWEEKLY", "MONTHLY", "DAYS_OF_MONTH"])
    .nullable()
    .optional(),
  // Auto pay-cycle anchors (consumed by autoCreatePayCycles). Day-of-month is
  // capped at 28 so the anchor exists in every month (February included).
  // Weekday uses the JS getUTCDay convention (0=Sunday .. 6=Saturday).
  // null = legacy rolling cycles with no calendar alignment. Changing an
  // anchor affects FUTURE auto cycles only.
  payCycleAnchorDay: z.number().int().min(1).max(28).nullable().optional(),
  payCycleAnchorWeekday: z.number().int().min(0).max(6).nullable().optional(),
  // DAYS_OF_MONTH pay days (1-31; 31 clamps to the last day in shorter months).
  // Sanitized server-side (deduped + sorted); empty/absent = no schedule.
  payCycleAnchorDays: z
    .array(z.number().int().min(1).max(31))
    .max(31)
    .optional(),
  defaultHashtags: z.string().max(1000).nullable().optional(),
  dailyVideos: z.number().int().min(0).max(50).optional(),
  // Auto Feedback (brand-managed campaigns only — a COMMUNITY org is rejected
  // below). requireApproval is the brand's force-enable; approvalMode is the
  // destination. Both propagate to every creator-side copy (BRAND_CONTROLLED_KEYS)
  // so a creator sees the campaign is in approval mode (read-only on their side).
  requireApproval: z.boolean().optional(),
  approvalMode: z.enum(["NONE", "ON_SITE", "DISCORD", "SLACK"]).optional(),
  // Required platforms (owner request 2026-07-22): the subset of
  // REQUIRED_PLATFORM_OPTIONS this campaign requires a creator to post to.
  // Empty array clears the requirement. Unknown values 400 via the enum.
  requiredPlatforms: z.array(z.enum(REQUIRED_PLATFORM_OPTIONS)).max(4).optional(),
  // Pay stack 3 (cycle payout maturity window): null = inherit the admin
  // site setting (mirrors viewFreezeDays' inherit convention above).
  cyclePayoutMode: z.enum(["CYCLE_ONLY", "MATURITY_WINDOW"]).nullable().optional(),
  maturityWindowDays: z.number().int().min(1).max(365).nullable().optional(),
});

/**
 * Org sub-type lookup for the Auto Feedback gate below — read from the
 * resolved BRAND org row (DB-authoritative), never the caller's own user row
 * (a team member's personal row carries no orgType).
 */
async function loadOrgType(brandId: string) {
  const user = await prisma.user.findUnique({
    where: { id: brandId },
    select: { orgType: true },
  });
  if (!user) {
    return NextResponse.json(
      { error: "Access denied. Brand account required." },
      { status: 403 },
    );
  }
  return { orgType: user.orgType };
}

async function buildCampaignResponse(campaignId: string, brandId: string) {
  const [
    campaign,
    creatorCount,
    publishedPostCount,
    viewAgg,
    paidAgg,
  ] = await Promise.all([
    prisma.campaign.findUnique({ where: { id: campaignId } }),
    prisma.brandMembership.count({ where: { brandId } }),
    prisma.scheduledPost.count({
      where: { campaignId, status: "PUBLISHED" },
    }),
    prisma.postTarget.aggregate({
      where: {
        scheduledPost: { campaignId, status: "PUBLISHED" },
      },
      _sum: { viewCount: true },
    }),
    prisma.payment.aggregate({
      where: {
        campaignId,
        status: { in: ["SENT", "CONFIRMED"] },
      },
      _sum: { amount: true },
    }),
  ]);

  if (!campaign) return null;

  // Serialize Decimal money columns (campaign.paymentPerVideo, the payment
  // aggregate) to plain numbers (audit P1-8).
  return {
    ...campaign,
    paymentPerVideo: toNumOrNull(campaign.paymentPerVideo),
    cpmRate: toNumOrNull(campaign.cpmRate),
    creatorCount,
    publishedPostCount,
    totalViews: viewAgg._sum.viewCount ?? 0,
    totalPaid: toNum(paidAgg._sum.amount),
  };
}

export async function GET(_req: NextRequest) {
  // READ: any team member (owner OR manager) of the brand. The singleton
  // program campaign is resolved by brandId — NOT the caller's userId (a
  // team member's id would mint a bogus campaign under their personal row).
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const campaign = await getOrCreateBrandCampaign(brand.brandId);
  const payload = await buildCampaignResponse(campaign.id, brand.brandId);

  return NextResponse.json(payload);
}

export async function PATCH(req: NextRequest) {
  // MUTATE: owner OR manager may edit program settings (platform convention
  // for brand mutations — mirrors the requireBrandSession routes).
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  // This writes the brand's program-campaign pay config — real money.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const brandCheck = await loadOrgType(brandId);
  if (brandCheck instanceof NextResponse) return brandCheck;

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

  const campaign = await getOrCreateBrandCampaign(brandId);

  const data = parsed.data;

  // Build prisma update data object explicitly (avoid undefined drops, preserve null for nullable fields)
  const updateData: Record<string, unknown> = {};
  if (data.name !== undefined) updateData.name = data.name.trim();
  if (data.description !== undefined) updateData.description = data.description;
  if (data.color !== undefined) updateData.color = data.color;
  if (data.paymentPerVideo !== undefined)
    updateData.paymentPerVideo = data.paymentPerVideo;
  if (data.basePayMinViews !== undefined)
    updateData.basePayMinViews = data.basePayMinViews;
  if (data.viewBonuses !== undefined)
    updateData.viewBonuses = [...data.viewBonuses].sort(
      (a, b) => a.views - b.views,
    );
  if (data.viewBonusMode !== undefined)
    updateData.viewBonusMode = data.viewBonusMode;
  if (data.cpmRate !== undefined) updateData.cpmRate = data.cpmRate;
  if (data.cpmViewUnit !== undefined) updateData.cpmViewUnit = data.cpmViewUnit;
  if (data.cpmCapViews !== undefined) updateData.cpmCapViews = data.cpmCapViews;
  if (data.cpmTiers !== undefined)
    updateData.cpmTiers = [...data.cpmTiers].sort((a, b) => a.views - b.views);
  if (data.cpmMode !== undefined) updateData.cpmMode = data.cpmMode;
  if (data.cpmMinViews !== undefined) updateData.cpmMinViews = data.cpmMinViews;
  if (data.tierEvaluationMode !== undefined)
    updateData.tierEvaluationMode = data.tierEvaluationMode;
  // Stack 2: counting rules + retainer.
  if (data.viewAggregationMode !== undefined)
    updateData.viewAggregationMode = data.viewAggregationMode;
  if (data.viewFreezeDays !== undefined)
    updateData.viewFreezeDays = data.viewFreezeDays;
  if (data.retainerEnabled !== undefined)
    updateData.retainerEnabled = data.retainerEnabled;
  if (data.retainerAmount !== undefined)
    updateData.retainerAmount = data.retainerAmount;
  if (data.flatRateEnabled !== undefined)
    updateData.flatRateEnabled = data.flatRateEnabled;
  if (data.flatRateAmount !== undefined)
    updateData.flatRateAmount = data.flatRateAmount;
  // Pay stack 3: cycle payout maturity window.
  if (data.cyclePayoutMode !== undefined)
    updateData.cyclePayoutMode = data.cyclePayoutMode;
  if (data.maturityWindowDays !== undefined)
    updateData.maturityWindowDays = data.maturityWindowDays;

  // Bonus lanes are freely combinable (owner 2026-07-22): view bonuses, CPM,
  // both, or neither may be active on top of base pay. The former view
  // bonuses XOR CPM edit-boundary gate is removed — the aggregate engine
  // always composed a both-active structure (see lib/pay-validation.ts).

  // COMBINED_FLAT monotonic-rate guard: a downward rate step creates a payout
  // cliff (crossing it reprices ALL views lower). Validate the RESULTING mode +
  // schedule (payload merged over the current row) whenever a save touches the
  // mode or the CPM schedule. Only COMBINED_FLAT is restricted — marginal
  // brackets (PER_VIDEO / COMBINED_BRACKETED) never invert (F5).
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
  if (data.payCycleFrequency !== undefined) {
    updateData.payCycleFrequency =
      data.payCycleFrequency === "NONE" ? null : data.payCycleFrequency;
  }
  // Anchors are NOT propagated to creator-side campaign copies: auto-creation
  // only ever reads the brand's own program campaign (userId === brandId in
  // autoCreatePayCycles), and creators have no anchor-facing UI.
  if (data.payCycleAnchorDay !== undefined)
    updateData.payCycleAnchorDay = data.payCycleAnchorDay;
  if (data.payCycleAnchorWeekday !== undefined)
    updateData.payCycleAnchorWeekday = data.payCycleAnchorWeekday;
  // DAYS_OF_MONTH pay days — store deduped + sorted + clamped to 1-31.
  if (data.payCycleAnchorDays !== undefined)
    updateData.payCycleAnchorDays = sanitizeAnchorDays(data.payCycleAnchorDays);
  if (data.defaultHashtags !== undefined) {
    // Enforce a max of 5 tags server-side regardless of client payload.
    if (data.defaultHashtags === null) {
      updateData.defaultHashtags = null;
    } else {
      const tags = data.defaultHashtags
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
        .slice(0, 5)
        .map((t) => (t.startsWith("#") ? t : `#${t}`));
      updateData.defaultHashtags = tags.length > 0 ? tags.join(" ") : null;
    }
  }
  if (data.dailyVideos !== undefined) updateData.dailyVideos = data.dailyVideos;

  // Auto Feedback is brand-managed ONLY. A COMMUNITY org is metrics-only and
  // can never hold a post for approval — reject the toggle outright (defense in
  // depth: even if it slipped through, isBrandSponsoredCampaign would still
  // route every post to SCHEDULED). This mirrors the brand-only gate at create.
  if (
    (data.requireApproval !== undefined || data.approvalMode !== undefined) &&
    brandCheck.orgType === "COMMUNITY"
  ) {
    return NextResponse.json(
      { error: "Approval is not available for community organizations." },
      { status: 403 },
    );
  }
  if (data.requireApproval !== undefined)
    updateData.requireApproval = data.requireApproval;
  if (data.approvalMode !== undefined)
    updateData.approvalMode = data.approvalMode;
  if (data.requiredPlatforms !== undefined)
    updateData.requiredPlatforms = [...new Set(data.requiredPlatforms)];

  // Uniqueness check for name
  if (updateData.name && updateData.name !== campaign.name) {
    const duplicate = await prisma.campaign.findFirst({
      where: {
        userId: campaign.userId,
        name: updateData.name as string,
        NOT: { id: campaign.id },
      },
      select: { id: true },
    });
    if (duplicate) {
      return NextResponse.json(
        { error: "A campaign with that name already exists" },
        { status: 409 },
      );
    }
  }

  await prisma.campaign.update({
    where: { id: campaign.id },
    data: updateData,
  });

  // Propagate brand-controlled fields to every creator-side copy of this
  // brand's campaign so creators see the same pay terms and hashtags the
  // brand just set. Creators can't edit these themselves (they're read-only
  // on the creator side).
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
    "payCycleFrequency",
    "defaultHashtags",
    "dailyVideos",
    "color",
    "description",
    // Auto Feedback: propagate so every creator copy reflects the brand's
    // force-enable + mode (read-only on the creator side — they can't disable
    // it). isBrandSponsoredCampaign still re-gates at create, so a creator copy
    // (also brand-sponsored) routes correctly.
    "requireApproval",
    "approvalMode",
    // Stack 2: the counting rules must live on the REPLICA rows too — the
    // engine resolves viewAggregationMode from the post's account's campaign
    // (the replica) and the sync paths resolve viewFreezeDays the same way.
    // Retainer config rides along for consistency (the pay-cycle engine reads
    // it from the brand's master, but a stale replica copy would misinform
    // any future creator-side surface).
    "viewAggregationMode",
    "viewFreezeDays",
    "retainerEnabled",
    "retainerAmount",
    // One-time flat rate — same replica-propagation rationale as the retainer
    // above. The pay-cycle engine reads it from the brand's MASTER campaign
    // and the CampaignFlatRateClaim rows are keyed by that master's id, so
    // propagating the config to replicas is display parity only; it can never
    // mint a second claim.
    "flatRateEnabled",
    "flatRateAmount",
    // Pay stack 3: same rationale as viewFreezeDays above — the pay-cycle
    // engine reads this from the brand's master campaign, but a stale
    // replica copy would misinform any future creator-side surface.
    "cyclePayoutMode",
    "maturityWindowDays",
    // Required platforms (owner request 2026-07-22) — brand-controlled, same
    // propagation rule as Auto Feedback: every creator replica reflects the
    // brand's set, read-only on the creator side.
    "requiredPlatforms",
  ]);
  const propagateData = Object.fromEntries(
    Object.entries(updateData).filter(([k]) => BRAND_CONTROLLED_KEYS.has(k)),
  );
  if (Object.keys(propagateData).length > 0) {
    // If name is being propagated, update creator-side rows one-by-one so a
    // unique-constraint collision on (userId, name) for one creator doesn't
    // block propagation to the rest. Without name changes, a bulk updateMany
    // is safe.
    if ("name" in propagateData) {
      const rows = await prisma.campaign.findMany({
        where: { brandId, NOT: { userId: brandId } },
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
        where: {
          brandId,
          NOT: { userId: brandId },
        },
        data: propagateData,
      });
    }

    // Alert the affected creators when their PAY terms changed (a color/name/
    // hashtag edit is not worth a notification). Best-effort, non-blocking:
    // never fail the brand's save on a notification hiccup.
    if (PAY_KEYS.some((k) => k in propagateData)) {
      try {
        const replicas = await prisma.campaign.findMany({
          where: { brandId, NOT: { userId: brandId } },
          select: { userId: true, user: { select: { emailOnCampaignUpdates: true } } },
        });
        await notifyCampaignPayUpdated({
          recipients: replicas.map((r) => ({
            userId: r.userId,
            emailOnCampaignUpdates: r.user.emailOnCampaignUpdates,
          })),
          campaignId: campaign.id,
          campaignName: (updateData.name as string | undefined) ?? campaign.name,
          orgId: brandId,
        });
      } catch (err) {
        console.error(
          "[brand/campaign] pay-change notify failed:",
          err instanceof Error ? err.message : err,
        );
      }
    }

    if (
      typeof propagateData.dailyVideos === "number" &&
      propagateData.dailyVideos > 0
    ) {
      try {
        const replicaIds = await prisma.campaign.findMany({
          where: { brandId, NOT: { userId: brandId } },
          select: { id: true },
        });
        await syncDriveCustomTimesForCampaigns(
          replicaIds.map((r) => r.id),
          propagateData.dailyVideos,
        );
      } catch (err) {
        console.error(
          "[brand/campaign] drive customTimes sync failed:",
          err instanceof Error ? err.message : err,
        );
      }
    }
  }

  const payload = await buildCampaignResponse(campaign.id, brandId);
  return NextResponse.json(payload);
}
