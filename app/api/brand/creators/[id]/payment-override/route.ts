/**
 * Per-creator payment override (brand side).
 *
 *   GET    /api/brand/creators/[id]/payment-override
 *            → { campaignDefaults, override, effective }
 *   PUT    /api/brand/creators/[id]/payment-override
 *            → upsert the override. Every field is OPTIONAL; a field sent as
 *              an explicit `null` RESETS that field to "inherit the campaign
 *              value"; an omitted field is left untouched. If the resulting
 *              row has no remaining overridden field it is deleted outright.
 *   DELETE /api/brand/creators/[id]/payment-override
 *            → reset everything to the campaign defaults (delete the row).
 *
 * Inheritance is PER FIELD (override.field ?? campaign.field) — see
 * lib/pay-overrides.ts. Overrides take effect at PlatformPost SNAPSHOT time
 * only (lib/sync/campaign-pay-snapshot.ts): posts synced before the change
 * keep their original rate — history never reprices.
 *
 * Auth: requireBrandManager (a TRUE owner/manager seat — this writes money) +
 * the creator must be a BrandMembership member of the caller's brand. The
 * override row is keyed on the brand's master campaign
 * (getOrCreateBrandCampaign), which is exactly where the snapshot loader
 * looks it up.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandManager } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { toNumOrNull } from "@/lib/money";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import {
  resolveEffectivePayFields,
  overrideHasAnyField,
  type CampaignPayFields,
  type CreatorPayOverrideFields,
} from "@/lib/pay-overrides";
import {
  hasUniqueViewThresholds,
  DUPLICATE_VIEWS_MESSAGE,
  MAX_PAY_RATE,
  MAX_PAY_VIEWS,
  violatesFlatMonotonicRates,
  FLAT_DECREASING_RATE_MESSAGE,
} from "@/lib/pay-validation";

// ── Validation ──────────────────────────────────────────────────────────────
// .finite()/.max() + the unique-thresholds refine: see lib/pay-validation.ts
// (Infinity/1e300 500s at the Decimal write; duplicate thresholds pay
// order-dependently — adversarial review findings 4 + 5, PR #280).

const viewBonusSchema = z.object({
  views: z.number().int().min(0).max(MAX_PAY_VIEWS),
  bonus: z.number().min(0).finite().max(MAX_PAY_RATE),
});

const cpmTierSchema = z.object({
  views: z.number().int().positive().max(MAX_PAY_VIEWS),
  ratePerUnit: z.number().min(0).finite().max(MAX_PAY_RATE),
});

/**
 * Every field optional (omitted = leave as-is) and nullable (null = reset to
 * inherit). Explicit zero/empty values mean "explicitly disabled" — see the
 * CreatorPaymentOverride schema docstring.
 */
const putSchema = z
  .object({
    paymentPerVideo: z
      .number()
      .min(0)
      .finite()
      .max(MAX_PAY_RATE)
      .nullable()
      .optional(),
    basePayMinViews: z.number().int().min(0).max(MAX_PAY_VIEWS).nullable().optional(),
    viewBonuses: z
      .array(viewBonusSchema)
      .refine(hasUniqueViewThresholds, DUPLICATE_VIEWS_MESSAGE)
      .nullable()
      .optional(),
    viewBonusMode: z.enum(["REPLACE", "ADD"]).nullable().optional(),
    cpmRate: z.number().min(0).finite().max(MAX_PAY_RATE).nullable().optional(),
    cpmViewUnit: z.number().int().positive().max(MAX_PAY_VIEWS).nullable().optional(),
    cpmCapViews: z.number().int().min(0).max(MAX_PAY_VIEWS).nullable().optional(),
    cpmTiers: z
      .array(cpmTierSchema)
      .refine(hasUniqueViewThresholds, DUPLICATE_VIEWS_MESSAGE)
      .nullable()
      .optional(),
    // ADD = CPM rides on top of base pay; REPLACE = better of the two lanes.
    cpmMode: z.enum(["ADD", "REPLACE"]).nullable().optional(),
    // CPM starting floor — 0 = explicitly "from the first view".
    cpmMinViews: z.number().int().min(0).max(MAX_PAY_VIEWS).nullable().optional(),
    // CPM rate-tier evaluation mode — null = inherit the campaign's value.
    tierEvaluationMode: z
      .enum(["PER_VIDEO", "COMBINED_BRACKETED", "COMBINED_FLAT"])
      .nullable()
      .optional(),
  })
  .strict();

type Params = { params: Promise<{ id: string }> };

// ── Serialization ───────────────────────────────────────────────────────────

/** Campaign / effective fields → client-safe plain numbers (audit P1-8). */
function serializePayFields(fields: CampaignPayFields) {
  return {
    paymentPerVideo: toNumOrNull(fields.paymentPerVideo),
    basePayMinViews: fields.basePayMinViews,
    viewBonuses: fields.viewBonuses ?? [],
    viewBonusMode: fields.viewBonusMode,
    cpmRate: toNumOrNull(fields.cpmRate),
    cpmViewUnit: fields.cpmViewUnit,
    cpmCapViews: fields.cpmCapViews,
    cpmTiers: fields.cpmTiers ?? [],
    cpmMode: fields.cpmMode,
    cpmMinViews: fields.cpmMinViews,
    tierEvaluationMode: fields.tierEvaluationMode,
  };
}

/** Override row → client-safe shape (nulls preserved = "inherits"). */
function serializeOverride(o: CreatorPayOverrideFields) {
  return {
    paymentPerVideo: toNumOrNull(o.paymentPerVideo),
    basePayMinViews: o.basePayMinViews,
    viewBonuses: o.viewBonuses,
    viewBonusMode: o.viewBonusMode,
    cpmRate: toNumOrNull(o.cpmRate),
    cpmViewUnit: o.cpmViewUnit,
    cpmCapViews: o.cpmCapViews,
    cpmTiers: o.cpmTiers,
    cpmMode: o.cpmMode,
    cpmMinViews: o.cpmMinViews,
    tierEvaluationMode: o.tierEvaluationMode,
  };
}

function campaignPayFields(campaign: {
  paymentPerVideo: Prisma.Decimal | null;
  basePayMinViews: number;
  viewBonuses: Prisma.JsonValue | null;
  viewBonusMode: string;
  cpmRate: Prisma.Decimal | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: Prisma.JsonValue | null;
  cpmMode: string;
  cpmMinViews: number | null;
  tierEvaluationMode: string;
}): CampaignPayFields {
  return {
    paymentPerVideo: campaign.paymentPerVideo,
    basePayMinViews: campaign.basePayMinViews,
    viewBonuses: campaign.viewBonuses,
    viewBonusMode: campaign.viewBonusMode,
    cpmRate: campaign.cpmRate,
    cpmViewUnit: campaign.cpmViewUnit,
    cpmCapViews: campaign.cpmCapViews,
    cpmTiers: campaign.cpmTiers,
    cpmMode: campaign.cpmMode,
    cpmMinViews: campaign.cpmMinViews,
    tierEvaluationMode: campaign.tierEvaluationMode,
  };
}

/**
 * Shared authz: a true OWNER/MANAGER brand session + the creator is a member of
 * THIS brand.
 *
 * `requireBrandManager`, not `requireBrandSession` (C1): this route WRITES a
 * creator's paymentPerVideo / cpmRate — real money. A membership-EXISTS check is
 * not an authority check, and the session `teamRole` is a collapsed value; the
 * manager guard re-reads the acting user's true BrandTeamMember.role.
 */
async function authorize(creatorId: string) {
  const { brandId, error } = await requireBrandManager();
  if (error) return { error } as const;

  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: brandId!, creatorId } },
    select: { id: true },
  });
  if (!membership) {
    return {
      error: NextResponse.json(
        { error: "Creator is not a member of your brand" },
        { status: 403 },
      ),
    } as const;
  }

  const campaign = await getOrCreateBrandCampaign(brandId!);
  return { brandId: brandId!, campaign, error: null } as const;
}

// ── GET ─────────────────────────────────────────────────────────────────────

export async function GET(_req: NextRequest, { params }: Params) {
  const { id: creatorId } = await params;
  const auth = await authorize(creatorId);
  if (auth.error) return auth.error;
  const { campaign } = auth;

  const override = await prisma.creatorPaymentOverride.findUnique({
    where: {
      campaignId_creatorId: { campaignId: campaign.id, creatorId },
    },
  });

  const defaults = campaignPayFields(campaign);
  return NextResponse.json({
    campaignDefaults: serializePayFields(defaults),
    override: override ? serializeOverride(override) : null,
    effective: serializePayFields(
      resolveEffectivePayFields(defaults, override),
    ),
  });
}

// ── PUT ─────────────────────────────────────────────────────────────────────

export async function PUT(req: NextRequest, { params }: Params) {
  const { id: creatorId } = await params;
  const auth = await authorize(creatorId);
  if (auth.error) return auth.error;
  const { campaign } = auth;

  // This writes a creator's paymentPerVideo / cpmRate — real money.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = putSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }
  const data = parsed.data;

  // Build the update payload field-by-field: omitted → untouched, null →
  // reset to inherit, value → explicit override. JSON columns need the
  // DbNull sentinel for SQL NULL ("inherit"), never JsonNull ("stored JSON
  // null", which would read back as a non-inheriting value).
  const fieldData: Record<string, unknown> = {};
  if (data.paymentPerVideo !== undefined)
    fieldData.paymentPerVideo = data.paymentPerVideo;
  if (data.basePayMinViews !== undefined)
    fieldData.basePayMinViews = data.basePayMinViews;
  if (data.viewBonuses !== undefined)
    fieldData.viewBonuses =
      data.viewBonuses === null
        ? Prisma.DbNull
        : [...data.viewBonuses].sort((a, b) => a.views - b.views);
  if (data.viewBonusMode !== undefined)
    fieldData.viewBonusMode = data.viewBonusMode;
  if (data.cpmRate !== undefined) fieldData.cpmRate = data.cpmRate;
  if (data.cpmViewUnit !== undefined) fieldData.cpmViewUnit = data.cpmViewUnit;
  if (data.cpmCapViews !== undefined) fieldData.cpmCapViews = data.cpmCapViews;
  if (data.cpmTiers !== undefined)
    fieldData.cpmTiers =
      data.cpmTiers === null
        ? Prisma.DbNull
        : [...data.cpmTiers].sort((a, b) => a.views - b.views);
  if (data.cpmMode !== undefined) fieldData.cpmMode = data.cpmMode;
  if (data.cpmMinViews !== undefined) fieldData.cpmMinViews = data.cpmMinViews;
  if (data.tierEvaluationMode !== undefined)
    fieldData.tierEvaluationMode = data.tierEvaluationMode;

  if (Object.keys(fieldData).length === 0) {
    return NextResponse.json(
      { error: "No fields provided" },
      { status: 400 },
    );
  }

  // Edit-boundary pay-structure guard on the resulting EFFECTIVE deal
  // (campaign × merged override): the COMBINED_FLAT monotonic-rate cliff
  // guard — fires when the payload touches the tier-eval mode or the CPM
  // schedule AND the resulting EFFECTIVE mode is COMBINED_FLAT (mirrors
  // PATCH /api/brand/campaign). This used to also host the bonus-type
  // exclusivity gate (view bonuses XOR CPM); that gate is REMOVED — bonus
  // lanes are freely combinable (owner 2026-07-22, see lib/pay-validation.ts).
  const payloadTouchesFlatInputs =
    data.tierEvaluationMode !== undefined ||
    data.cpmRate !== undefined ||
    data.cpmTiers !== undefined;
  if (payloadTouchesFlatInputs) {
    const existing = await prisma.creatorPaymentOverride.findUnique({
      where: {
        campaignId_creatorId: { campaignId: campaign.id, creatorId },
      },
    });
    const merged: CreatorPayOverrideFields = {
      paymentPerVideo:
        data.paymentPerVideo !== undefined
          ? data.paymentPerVideo === null
            ? null
            : new Prisma.Decimal(data.paymentPerVideo)
          : (existing?.paymentPerVideo ?? null),
      basePayMinViews:
        data.basePayMinViews !== undefined
          ? data.basePayMinViews
          : (existing?.basePayMinViews ?? null),
      viewBonuses:
        data.viewBonuses !== undefined
          ? (data.viewBonuses as Prisma.JsonValue | null)
          : (existing?.viewBonuses ?? null),
      viewBonusMode:
        data.viewBonusMode !== undefined
          ? data.viewBonusMode
          : (existing?.viewBonusMode ?? null),
      cpmRate:
        data.cpmRate !== undefined
          ? data.cpmRate === null
            ? null
            : new Prisma.Decimal(data.cpmRate)
          : (existing?.cpmRate ?? null),
      cpmViewUnit:
        data.cpmViewUnit !== undefined
          ? data.cpmViewUnit
          : (existing?.cpmViewUnit ?? null),
      cpmCapViews:
        data.cpmCapViews !== undefined
          ? data.cpmCapViews
          : (existing?.cpmCapViews ?? null),
      cpmTiers:
        data.cpmTiers !== undefined
          ? (data.cpmTiers as Prisma.JsonValue | null)
          : (existing?.cpmTiers ?? null),
      cpmMode:
        data.cpmMode !== undefined ? data.cpmMode : (existing?.cpmMode ?? null),
      cpmMinViews:
        data.cpmMinViews !== undefined
          ? data.cpmMinViews
          : (existing?.cpmMinViews ?? null),
      tierEvaluationMode:
        data.tierEvaluationMode !== undefined
          ? data.tierEvaluationMode
          : (existing?.tierEvaluationMode ?? null),
    };
    const effective = resolveEffectivePayFields(
      campaignPayFields(campaign),
      merged,
    );
    // Bonus lanes are freely combinable (owner 2026-07-22): the former view
    // bonuses XOR CPM gate on the effective deal is removed — an override may
    // activate both lanes; the aggregate engine composes them (see
    // lib/pay-validation.ts).
    // COMBINED_FLAT reprices EVERY view at the highest crossed tier's rate, so a
    // downward rate step at a higher threshold cuts total pay when crossed (a
    // payout cliff). Reject on the resulting EFFECTIVE schedule BEFORE the write
    // whenever this payload touched the mode or the CPM schedule and the
    // effective mode is COMBINED_FLAT. BRACKETED / PER_VIDEO never invert (F5).
    if (
      payloadTouchesFlatInputs &&
      effective.tierEvaluationMode === "COMBINED_FLAT" &&
      violatesFlatMonotonicRates({
        cpmRate: effective.cpmRate,
        cpmTiers: effective.cpmTiers as
          | ReadonlyArray<{ views: number; ratePerUnit: number }>
          | null,
      })
    ) {
      return NextResponse.json(
        { error: FLAT_DECREASING_RATE_MESSAGE },
        { status: 400 },
      );
    }
  }

  const saved = await prisma.creatorPaymentOverride.upsert({
    where: {
      campaignId_creatorId: { campaignId: campaign.id, creatorId },
    },
    create: {
      campaignId: campaign.id,
      creatorId,
      ...fieldData,
    },
    update: fieldData,
  });

  // An override row with every field reset to "inherit" is a no-op — delete
  // it so the creator cleanly shows as "campaign defaults".
  if (!overrideHasAnyField(saved)) {
    await prisma.creatorPaymentOverride.delete({ where: { id: saved.id } });
    const defaults = campaignPayFields(campaign);
    return NextResponse.json({
      campaignDefaults: serializePayFields(defaults),
      override: null,
      effective: serializePayFields(defaults),
    });
  }

  const defaults = campaignPayFields(campaign);
  return NextResponse.json({
    campaignDefaults: serializePayFields(defaults),
    override: serializeOverride(saved),
    effective: serializePayFields(resolveEffectivePayFields(defaults, saved)),
  });
}

// ── DELETE ──────────────────────────────────────────────────────────────────

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { id: creatorId } = await params;
  const auth = await authorize(creatorId);
  if (auth.error) return auth.error;
  const { campaign } = auth;

  // Resets a creator's pay override to campaign defaults — real money.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // deleteMany = idempotent (no P2025 when there's nothing to reset).
  await prisma.creatorPaymentOverride.deleteMany({
    where: { campaignId: campaign.id, creatorId },
  });

  const defaults = campaignPayFields(campaign);
  return NextResponse.json({
    campaignDefaults: serializePayFields(defaults),
    override: null,
    effective: serializePayFields(defaults),
  });
}
