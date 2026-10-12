/**
 * wizard-core — types, constants, and pure helpers for the guided
 * first-campaign onboarding wizard (app/onboarding/page.tsx).
 *
 * The wizard replaces the old simulated demo tour: instead of fake seeded
 * data it walks a first-time creator through creating a REAL campaign
 * (name/color → hashtags → daily limit → pay structure → account connects)
 * and then a short tour of the essential pages.
 *
 * Everything here is client-safe and side-effect-free except the explicit
 * localStorage progress helpers (guarded for SSR). No new DB columns: resume
 * state = existing campaign data + a localStorage step marker.
 */

import type {
  CpmMode,
  PayStructureValues,
  TierEvaluationMode,
} from "@/components/campaigns/PayStructureForm";

// ─── Steps ──────────────────────────────────────────────────────────────────

export type WizardStepId =
  | "campaign"
  | "hashtags"
  | "daily-limit"
  | "pay"
  | "accounts"
  | "tour";

export interface WizardStepDef {
  readonly id: WizardStepId;
  readonly label: string;
}

export const WIZARD_STEPS: readonly WizardStepDef[] = [
  { id: "campaign", label: "Choose your UGC deal" },
  { id: "hashtags", label: "Default hashtags" },
  { id: "daily-limit", label: "Daily video limit" },
  { id: "pay", label: "Pay structure" },
  { id: "accounts", label: "Connect your accounts" },
  { id: "tour", label: "Tour the essentials" },
];

export const TOTAL_WIZARD_STEPS = WIZARD_STEPS.length;

/** Clamp an arbitrary number into the valid 1-based step range. */
export function clampStep(step: number): number {
  if (!Number.isFinite(step)) return 1;
  return Math.min(Math.max(Math.round(step), 1), TOTAL_WIZARD_STEPS);
}

// ─── Campaign shape ─────────────────────────────────────────────────────────

/** One saved view-bonus tier on the campaign (Campaign.viewBonuses JSON). */
export interface ViewBonusTier {
  readonly views: number;
  readonly bonus: number;
}

/**
 * The slice of a campaign the wizard reads/writes. Carries the FULL pay
 * structure (base pay + min-views gate, view-bonus tiers XOR CPM) so the pay
 * step can render the same shared editor the Finances page uses and resume
 * correctly onto previously-saved values.
 */
export interface WizardCampaign {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly brandId: string | null;
  readonly defaultHashtags: string | null;
  readonly dailyVideos: number;
  readonly paymentPerVideo: number | null;
  readonly basePayMinViews: number;
  readonly viewBonuses: readonly ViewBonusTier[] | null;
  readonly viewBonusMode: "REPLACE" | "ADD";
  readonly cpmRate: number | null;
  readonly cpmViewUnit: number;
  readonly cpmCapViews: number | null;
  readonly cpmTiers: readonly { views: number; ratePerUnit: number }[] | null;
  readonly cpmMinViews: number | null;
  /** Advanced CPM shape — whether CPM stacks with view bonuses (ADD) or
   *  replaces them (REPLACE), and how tier schedules are evaluated. */
  readonly cpmMode: CpmMode;
  readonly tierEvaluationMode: TierEvaluationMode;
  /** Stack 2 — cross-platform view counting (HIGHEST = best platform, the
   *  default; COMBINED = platforms sum) + the freeze window (null = inherit). */
  readonly viewAggregationMode: "HIGHEST" | "COMBINED";
  readonly viewFreezeDays: number | null;
  /** Stack 2 — fixed per-cycle retainer (null amount = inactive). */
  readonly retainerEnabled: boolean;
  readonly retainerAmount: number | null;
  /** One-time flat rate — paid ONCE per creator per campaign, never per cycle
   *  and never per video (null amount = inactive). */
  readonly flatRateEnabled: boolean;
  readonly flatRateAmount: number | null;
  /** Brand-set required platforms (owner request 2026-07-22). Always an
   *  array — [] = no requirement (today's default). */
  readonly requiredPlatforms: readonly string[];
  /** Boosted only: cross-post boosted Instagram posts to the linked Facebook
   *  Page (Campaign.boostedFacebookCrosspost). ON by default. */
  readonly boostedFacebookCrosspost: boolean;
}

/**
 * Money fields arrive as plain numbers from PATCH responses but as
 * Decimal-serialized STRINGS from the GET /api/campaigns list (cpmRate is a
 * raw Prisma Decimal there) — accept both, reject junk.
 */
function toFiniteNumberOrNull(raw: unknown): number | null {
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** Integer view-count field; anything malformed → null. */
function toViewsOrNull(raw: unknown): number | null {
  const n = toFiniteNumberOrNull(raw);
  return n === null ? null : Math.round(n);
}

/** Validate + narrow an API campaign payload into the wizard's shape. */
export function parseWizardCampaign(raw: unknown): WizardCampaign | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.name !== "string") return null;
  const bonuses = Array.isArray(r.viewBonuses)
    ? r.viewBonuses.filter(
        (t): t is ViewBonusTier =>
          typeof t === "object" &&
          t !== null &&
          typeof (t as ViewBonusTier).views === "number" &&
          typeof (t as ViewBonusTier).bonus === "number",
      )
    : null;
  const cpmViewUnit = toViewsOrNull(r.cpmViewUnit);
  return {
    id: r.id,
    name: r.name,
    color: typeof r.color === "string" ? r.color : CAMPAIGN_COLORS[0],
    brandId: typeof r.brandId === "string" ? r.brandId : null,
    defaultHashtags:
      typeof r.defaultHashtags === "string" ? r.defaultHashtags : null,
    dailyVideos:
      typeof r.dailyVideos === "number" && Number.isFinite(r.dailyVideos)
        ? r.dailyVideos
        : 1,
    paymentPerVideo:
      typeof r.paymentPerVideo === "number" &&
      Number.isFinite(r.paymentPerVideo)
        ? r.paymentPerVideo
        : null,
    basePayMinViews: Math.max(0, toViewsOrNull(r.basePayMinViews) ?? 0),
    viewBonuses: bonuses,
    viewBonusMode: r.viewBonusMode === "ADD" ? "ADD" : "REPLACE",
    cpmRate: toFiniteNumberOrNull(r.cpmRate),
    cpmViewUnit: cpmViewUnit !== null && cpmViewUnit > 0 ? cpmViewUnit : 1000,
    cpmCapViews: toViewsOrNull(r.cpmCapViews),
    cpmTiers: Array.isArray(r.cpmTiers)
      ? r.cpmTiers.filter(
          (t): t is { views: number; ratePerUnit: number } =>
            typeof t === "object" &&
            t !== null &&
            typeof (t as { views: unknown }).views === "number" &&
            typeof (t as { ratePerUnit: unknown }).ratePerUnit === "number",
        )
      : null,
    cpmMinViews: toViewsOrNull(r.cpmMinViews),
    cpmMode: r.cpmMode === "REPLACE" ? "REPLACE" : "ADD",
    tierEvaluationMode:
      r.tierEvaluationMode === "COMBINED_BRACKETED"
        ? "COMBINED_BRACKETED"
        : r.tierEvaluationMode === "COMBINED_FLAT"
          ? "COMBINED_FLAT"
          : "PER_VIDEO",
    viewAggregationMode: r.viewAggregationMode === "COMBINED" ? "COMBINED" : "HIGHEST",
    viewFreezeDays: toViewsOrNull(r.viewFreezeDays),
    retainerEnabled: r.retainerEnabled === true,
    retainerAmount: toFiniteNumberOrNull(r.retainerAmount),
    flatRateEnabled: r.flatRateEnabled === true,
    flatRateAmount: toFiniteNumberOrNull(r.flatRateAmount),
    requiredPlatforms: Array.isArray(r.requiredPlatforms)
      ? r.requiredPlatforms.filter((p): p is string => typeof p === "string")
      : [],
    // Missing key = the column default (ON). Only an explicit false is off.
    boostedFacebookCrosspost: r.boostedFacebookCrosspost !== false,
  };
}

/** Brand-sponsored replicas — hashtags, limits, and pay are brand-controlled. */
export function isBrandCampaign(campaign: WizardCampaign): boolean {
  return campaign.brandId !== null;
}

/**
 * First wizard step after step 1 completes (or on resume). Own campaigns
 * configure hashtags → limit → pay; brand replicas skip straight to accounts.
 */
export function firstStepAfterCampaignPick(campaign: WizardCampaign): number {
  return isBrandCampaign(campaign) ? 5 : 2;
}

/**
 * Pick the campaign a returning user resumes onto: prefer their first OWN
 * campaign; otherwise the first brand-joined replica (open-campaign join or
 * invite-code connect).
 */
export function pickResumeCampaign(
  campaigns: readonly WizardCampaign[],
): WizardCampaign | null {
  return (
    campaigns.find((c) => c.brandId === null) ??
    campaigns[0] ??
    null
  );
}

// ─── Step 1: colors ─────────────────────────────────────────────────────────

/** Same palette the campaigns page offers. */
export const CAMPAIGN_COLORS: readonly string[] = [
  "#2563eb",
  "#3b82f6",
  "#8b5cf6",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#06b6d4",
  "#84cc16",
];

// ─── Step 2: hashtags ───────────────────────────────────────────────────────

export const MAX_DEFAULT_HASHTAGS = 5;

/** Count `#word` tokens the same way the campaigns API validates them. */
export function countHashtags(value: string): number {
  return (value.match(/#\S+/g) ?? []).length;
}

// ─── Step 3: daily limit ────────────────────────────────────────────────────

export const MIN_DAILY_VIDEOS = 1;
// Unified at 30 (owner-approved small-UI batch, 2026-07-24) to match the
// server-side cap (app/api/campaigns/joinable/[id]/join/route.ts's finish
// schema, and PATCH /api/campaigns/[id]'s validation) and the campaign
// detail page's own posting-target input, both already max 30. Was 10 —
// this stepper is shared by the join wizard, the create wizard, and
// onboarding (StepDailyLimit), so raising it unifies all three UI surfaces
// with the one server-side ceiling.
export const MAX_DAILY_VIDEOS = 30;

// ─── Step 4: pay structure ──────────────────────────────────────────────────

/**
 * Map the wizard campaign onto the shared pay editor's initial values
 * (components/campaigns/PayStructureForm — the same editor the Finances
 * page renders).
 *
 * viewBonusMode: campaigns with NO saved tiers keep the wizard's historical
 * "bonuses ADD on top of base pay" semantics (the step copy promises that;
 * the DB column default is REPLACE, which would silently change what a
 * fresh onboarding campaign pays). Campaigns resuming with saved tiers keep
 * whatever mode they already persisted.
 */
export function wizardCampaignToPayValues(
  campaign: WizardCampaign,
): PayStructureValues {
  const tiers = (campaign.viewBonuses ?? []).map((t) => ({ ...t }));
  return {
    paymentPerVideo: campaign.paymentPerVideo,
    basePayMinViews: campaign.basePayMinViews,
    viewBonuses: tiers,
    viewBonusMode: tiers.length > 0 ? campaign.viewBonusMode : "ADD",
    cpmRate: campaign.cpmRate,
    cpmViewUnit: campaign.cpmViewUnit,
    cpmCapViews: campaign.cpmCapViews,
    cpmTiers: campaign.cpmTiers ? campaign.cpmTiers.map((t) => ({ ...t })) : null,
    cpmMinViews: campaign.cpmMinViews,
    cpmMode: campaign.cpmMode,
    tierEvaluationMode: campaign.tierEvaluationMode,
    viewAggregationMode: campaign.viewAggregationMode,
    viewFreezeDays: campaign.viewFreezeDays,
    retainerEnabled: campaign.retainerEnabled,
    retainerAmount: campaign.retainerAmount,
    flatRateEnabled: campaign.flatRateEnabled,
    flatRateAmount: campaign.flatRateAmount,
  };
}

// ─── Resume progress (localStorage, no new columns) ─────────────────────────

const PROGRESS_KEY = "ripple-onboarding-progress";

interface StoredProgress {
  readonly campaignId: string;
  readonly step: number;
}

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

/** Read the stored step for this campaign; null when absent/foreign. */
export function readStoredStep(campaignId: string): number | null {
  if (!isBrowser()) return null;
  try {
    const raw = window.localStorage.getItem(PROGRESS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredProgress>;
    if (parsed.campaignId !== campaignId || typeof parsed.step !== "number") {
      return null;
    }
    return clampStep(parsed.step);
  } catch {
    return null;
  }
}

/** Persist the furthest step reached for this campaign. */
export function storeStep(campaignId: string, step: number): void {
  if (!isBrowser()) return;
  try {
    const next: StoredProgress = { campaignId, step: clampStep(step) };
    window.localStorage.setItem(PROGRESS_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable (private mode) — resume falls back to data-derived.
  }
}

/** Clear stored progress once onboarding finishes. */
export function clearStoredStep(): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.removeItem(PROGRESS_KEY);
  } catch {
    // noop
  }
}

/**
 * Where a returning user lands:
 *  - no campaign yet → step 1;
 *  - own campaign exists → at least step 2; brand-joined → step 5;
 *    stored marker wins when it belongs to the same campaign.
 */
export function initialStepFor(campaign: WizardCampaign | null): number {
  if (!campaign) return 1;
  const minStep = firstStepAfterCampaignPick(campaign);
  const stored = readStoredStep(campaign.id) ?? 0;
  return clampStep(Math.max(minStep, stored));
}
