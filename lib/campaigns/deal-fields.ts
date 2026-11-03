/**
 * The fields of a UGC deal its owner sets: the create body, the edit body, and
 * the editable values a deal editor shows.
 *
 * ⛔ CLIENT-SAFE: zod and types only. No prisma, no next, no server module.
 * A coach's deal editor imports this in the browser; the server writes live in
 * lib/campaigns/deal-write.ts.
 *
 * `dealPatchSchema` is PATCH /api/campaigns/[id]'s body, moved here unchanged.
 * The creator's own PATCH and a coach's PATCH both parse through it, so the
 * two can never accept different values.
 */
import { z } from "zod";
import { countHashtags, MAX_HASHTAGS } from "@/lib/hashtags";
import {
  DUPLICATE_VIEWS_MESSAGE,
  hasUniqueViewThresholds,
  MAX_PAY_RATE,
  MAX_PAY_VIEWS,
} from "@/lib/pay-validation";

// .finite()/.max() + the unique-thresholds refine: see lib/pay-validation.ts
// (Infinity/1e300 500s at the Decimal write; duplicate thresholds pay
// order-dependently — adversarial review findings 4 + 5, PR #280).
const viewBonusTierSchema = z.object({
  views: z.number().int().nonnegative().max(MAX_PAY_VIEWS),
  bonus: z.number().nonnegative().finite().max(MAX_PAY_RATE),
});

const cpmTierSchema = z.object({
  views: z.number().int().positive().max(MAX_PAY_VIEWS),
  ratePerUnit: z.number().nonnegative().finite().max(MAX_PAY_RATE),
});

export type ViewBonusTier = z.infer<typeof viewBonusTierSchema>;
export type CpmTier = z.infer<typeof cpmTierSchema>;

export const dealPatchSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  description: z.string().max(500).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  paymentPerVideo: z
    .number()
    .nonnegative()
    .finite()
    .max(MAX_PAY_RATE)
    .nullable()
    .optional(),
  basePayMinViews: z.number().int().nonnegative().max(MAX_PAY_VIEWS).optional(),
  viewBonuses: z
    .array(viewBonusTierSchema)
    .refine(hasUniqueViewThresholds, DUPLICATE_VIEWS_MESSAGE)
    .optional(),
  viewBonusMode: z.enum(["REPLACE", "ADD"]).optional(),
  // CPM component — composable with base pay + bonuses (lib/pay-cpm.ts).
  cpmRate: z.number().nonnegative().finite().max(MAX_PAY_RATE).nullable().optional(),
  cpmViewUnit: z.number().int().positive().max(MAX_PAY_VIEWS).optional(),
  cpmCapViews: z.number().int().nonnegative().max(MAX_PAY_VIEWS).nullable().optional(),
  cpmTiers: z
    .array(cpmTierSchema)
    .refine(hasUniqueViewThresholds, DUPLICATE_VIEWS_MESSAGE)
    .optional(),
  // ADD = CPM rides on top of base pay (default, today's behavior);
  // REPLACE = the creator earns the better of base+bonus or CPM.
  cpmMode: z.enum(["ADD", "REPLACE"]).optional(),
  // The floor where CPM starts counting. null/0 = from the first view.
  cpmMinViews: z.number().int().nonnegative().max(MAX_PAY_VIEWS).nullable().optional(),
  // CPM rate-tier evaluation mode. Brand campaigns STRIP this (brand-only,
  // set via /api/brand/campaign); a creator's OWN campaign may set it, mirroring
  // cpmMode.
  tierEvaluationMode: z
    .enum(["PER_VIDEO", "COMBINED_BRACKETED", "COMBINED_FLAT"])
    .optional(),
  // Stack 2: how a cross-platform video group's views feed pay math (mirrors
  // PATCH /api/brand/campaign). HIGHEST (default, today) = best platform's
  // count; COMBINED = platforms sum. Brand campaigns STRIP it, a creator's OWN
  // campaign may set it.
  viewAggregationMode: z.enum(["HIGHEST", "COMBINED"]).optional(),
  // Stack 2: per-campaign view counting window in days (1-365, matching the
  // admin site-setting bounds). null = inherit the admin site setting.
  viewFreezeDays: z.number().int().min(1).max(365).nullable().optional(),
  // Stack 2: fixed per-creator-per-cycle retainer, paid at cycle close to every
  // active roster member (zero-post creators included; no proration). Brand
  // campaigns STRIP these; a creator's OWN campaign may set them.
  retainerEnabled: z.boolean().optional(),
  retainerAmount: z.number().min(0).finite().max(MAX_PAY_RATE).nullable().optional(),
  // One-time flat rate: a SINGLE payment per creator per campaign (not per
  // cycle like the retainer, not per video like base pay). Brand campaigns
  // STRIP these; a creator's OWN campaign may set them. Editing the amount
  // never re-pays a creator who was already paid — once-only is enforced by
  // CampaignFlatRateClaim, not by this config.
  flatRateEnabled: z.boolean().optional(),
  flatRateAmount: z.number().min(0).finite().max(MAX_PAY_RATE).nullable().optional(),
  dailyVideos: z.number().int().min(1).max(30).optional(),
  // Brand-only PLANNING number — an optional $ cap on this campaign's current
  // pay-cycle spend. Positive when set (a $0 cap is meaningless — use null to
  // clear it instead), nullable/optional so it can be cleared or left
  // untouched. Never a hard stop — no posting/payout code path reads it; it
  // only drives the 80%/100% spend alerts (lib/alerts/budget-cap/). Stripped
  // on write for every row but the org's own master (lib/campaigns/deal-write.ts).
  budgetCap: z.number().positive().finite().max(MAX_PAY_RATE).nullable().optional(),
  defaultHashtags: z.string().max(2200).nullable().optional().refine(
    (val) => val === null || val === undefined || countHashtags(val) <= MAX_HASHTAGS,
    { message: "Maximum 5 hashtags allowed" }
  ),
  notes: z.string().max(10_000).nullable().optional(),
  // ⛔ `boostedFacebookCrosspost` is no longer accepted (boosted posting ended
  // 2026-10-21). zod strips it, so an old client's save still succeeds.
});

export type DealPatch = z.infer<typeof dealPatchSchema>;

/**
 * A new UGC deal: POST /api/campaigns's four fields plus the posting target
 * (`dailyVideos`, PATCH's own 1-30 range). POST /api/campaigns itself still
 * takes only the four; a coach's create takes all five.
 */
export const dealCreateSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(500).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color")
    .optional(),
  defaultHashtags: z.string().max(2200).optional().refine(
    (val) => !val || countHashtags(val) <= MAX_HASHTAGS,
    { message: "Maximum 5 hashtags allowed" }
  ),
  dailyVideos: dealPatchSchema.shape.dailyVideos,
});

export type DealCreate = z.infer<typeof dealCreateSchema>;

/**
 * The fields a deal editor shows and writes: every PATCH field a creator edits
 * on their own deal, minus `budgetCap` (written only on an org's own master,
 * never on a creator's deal) and `notes` (the creator's private notes).
 */
export const DEAL_EDITABLE_FIELDS = [
  "name",
  "description",
  "color",
  "defaultHashtags",
  "dailyVideos",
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
  "viewAggregationMode",
  "viewFreezeDays",
  "retainerEnabled",
  "retainerAmount",
  "flatRateEnabled",
  "flatRateAmount",
] as const satisfies readonly (keyof DealPatch)[];

export type DealEditableField = (typeof DEAL_EDITABLE_FIELDS)[number];

/**
 * The current value of every {@link DEAL_EDITABLE_FIELDS} field, JSON-safe:
 * money as numbers, every key present, null where unset.
 */
export interface DealEditableValues {
  name: string;
  description: string | null;
  color: string;
  defaultHashtags: string | null;
  /** The posting target: posts a day. */
  dailyVideos: number;
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonuses: ViewBonusTier[] | null;
  viewBonusMode: NonNullable<DealPatch["viewBonusMode"]>;
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: CpmTier[] | null;
  cpmMode: NonNullable<DealPatch["cpmMode"]>;
  cpmMinViews: number | null;
  tierEvaluationMode: NonNullable<DealPatch["tierEvaluationMode"]>;
  viewAggregationMode: NonNullable<DealPatch["viewAggregationMode"]>;
  viewFreezeDays: number | null;
  retainerEnabled: boolean;
  retainerAmount: number | null;
  flatRateEnabled: boolean;
  flatRateAmount: number | null;
}
