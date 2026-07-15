/**
 * Per-creator payment-override resolution (brand side).
 *
 * A CreatorPaymentOverride row customizes the payment deal for ONE creator
 * on a brand campaign. Inheritance is PER FIELD: every override column is
 * nullable and NULL means "inherit the campaign's value", so
 *
 *     effective.field = override.field ?? campaign.field
 *
 * ("just bump base pay for Alice" keeps the campaign's bonuses + CPM).
 *
 * WHERE resolution happens (and where it deliberately does NOT):
 *   - Applied at PlatformPost SNAPSHOT time only — lib/sync/
 *     campaign-pay-snapshot.ts resolves campaign × override into the
 *     per-post snapshot when the post is first synced. Posts synced BEFORE
 *     an override change keep their original snapshot: history NEVER
 *     reprices, exactly like a campaign-level rate edit.
 *   - Earnings readers (pay cycle, finances, breakdowns) read the per-post
 *     snapshots and need no override knowledge.
 *
 * Explicit-disable convention (since NULL already means "inherit"):
 *   paymentPerVideo = 0 → no base pay; cpmRate = 0 → no flat CPM rate;
 *   viewBonuses = [] / cpmTiers = [] → no tiers; cpmCapViews = 0 →
 *   explicitly UNCAPPED (lib/pay-cpm.ts treats <= 0 as no cap);
 *   basePayMinViews = 0 → no minimum (existing campaign convention);
 *   cpmMinViews = 0 → explicitly "CPM counts from the first view".
 *
 * Pure module — no Prisma client, no Next imports — so it unit-tests
 * standalone. Decimal columns arrive as Prisma.Decimal via the type-only
 * import and pass through UNCONVERTED (no float round-trip, audit P1-8).
 */
import type { Prisma } from "@prisma/client";
import type { CpmTier } from "@/lib/pay-cpm";

/** A view-bonus tier as stored in Campaign.viewBonuses JSON. */
export interface ViewBonusTier {
  views: number;
  bonus: number;
}

/**
 * The full payment-component field set on a Campaign (source values).
 * Decimal money columns stay Decimal — collapse only at API boundaries.
 */
export interface CampaignPayFields {
  paymentPerVideo: Prisma.Decimal | null;
  basePayMinViews: number;
  viewBonuses: Prisma.JsonValue | null;
  viewBonusMode: string;
  cpmRate: Prisma.Decimal | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: Prisma.JsonValue | null;
  /** ADD (CPM rides on top) | REPLACE (better of the two lanes). */
  cpmMode: string;
  /** CPM starting floor — null/0 = counts from the first view. */
  cpmMinViews: number | null;
  /** PER_VIDEO (default) | COMBINED_BRACKETED | COMBINED_FLAT. */
  tierEvaluationMode: string;
}

/**
 * A CreatorPaymentOverride's payment fields — ALL nullable (null = inherit).
 * Shape-compatible with the Prisma model so a DB row can be passed directly.
 */
export interface CreatorPayOverrideFields {
  paymentPerVideo: Prisma.Decimal | null;
  basePayMinViews: number | null;
  viewBonuses: Prisma.JsonValue | null;
  viewBonusMode: string | null;
  cpmRate: Prisma.Decimal | null;
  cpmViewUnit: number | null;
  cpmCapViews: number | null;
  cpmTiers: Prisma.JsonValue | null;
  cpmMode: string | null;
  cpmMinViews: number | null;
  tierEvaluationMode: string | null;
}

/**
 * Resolve the EFFECTIVE payment fields for one creator: per-field
 * `override.field ?? campaign.field`. Passing `override = null` (no override
 * row) returns the campaign fields unchanged, so callers never branch.
 */
export function resolveEffectivePayFields(
  campaign: CampaignPayFields,
  override: CreatorPayOverrideFields | null | undefined,
): CampaignPayFields {
  if (!override) return { ...campaign };
  return {
    paymentPerVideo: override.paymentPerVideo ?? campaign.paymentPerVideo,
    basePayMinViews: override.basePayMinViews ?? campaign.basePayMinViews,
    viewBonuses: override.viewBonuses ?? campaign.viewBonuses,
    viewBonusMode: override.viewBonusMode ?? campaign.viewBonusMode,
    cpmRate: override.cpmRate ?? campaign.cpmRate,
    cpmViewUnit: override.cpmViewUnit ?? campaign.cpmViewUnit,
    cpmCapViews: override.cpmCapViews ?? campaign.cpmCapViews,
    cpmTiers: override.cpmTiers ?? campaign.cpmTiers,
    cpmMode: override.cpmMode ?? campaign.cpmMode,
    cpmMinViews: override.cpmMinViews ?? campaign.cpmMinViews,
    tierEvaluationMode:
      override.tierEvaluationMode ?? campaign.tierEvaluationMode,
  };
}

/**
 * True when at least one field on the override row is set (non-null) — an
 * all-null row is indistinguishable from "no override" and callers may
 * delete it instead of keeping a no-op row around.
 *
 * `?? null` per field: a row shape minted before a column existed (narrow
 * select / legacy fixture) reads it as undefined, and undefined must mean
 * "not overridden", never "has an override" (same convention as
 * lib/pay-aggregate.ts resolveRowRate).
 */
export function overrideHasAnyField(
  override: CreatorPayOverrideFields,
): boolean {
  return (
    (override.paymentPerVideo ?? null) !== null ||
    (override.basePayMinViews ?? null) !== null ||
    (override.viewBonuses ?? null) !== null ||
    (override.viewBonusMode ?? null) !== null ||
    (override.cpmRate ?? null) !== null ||
    (override.cpmViewUnit ?? null) !== null ||
    (override.cpmCapViews ?? null) !== null ||
    (override.cpmTiers ?? null) !== null ||
    (override.cpmMode ?? null) !== null ||
    (override.cpmMinViews ?? null) !== null ||
    (override.tierEvaluationMode ?? null) !== null
  );
}

/** Typed accessor for the viewBonuses JSON column (null-safe). */
export function parseViewBonuses(
  value: Prisma.JsonValue | null | undefined,
): ViewBonusTier[] {
  return (value as ViewBonusTier[] | null | undefined) ?? [];
}

/** Typed accessor for the cpmTiers JSON column (null-safe). */
export function parseCpmTiers(
  value: Prisma.JsonValue | null | undefined,
): CpmTier[] {
  return (value as CpmTier[] | null | undefined) ?? [];
}
