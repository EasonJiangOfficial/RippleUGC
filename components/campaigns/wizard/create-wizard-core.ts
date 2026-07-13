/**
 * create-wizard-core — step registry, constants, and pure helpers for the
 * guided "create your own campaign" wizard (app/campaigns/new/page.tsx).
 *
 * This is the STANDARD creator campaign-creation flow (owner feature #70): the
 * old one-shot name+color modal form is replaced by a multi-screen wizard that
 * mirrors the onboarding first-campaign setup — one step per campaign facet,
 * progress rail, back/next — for creators who are NOT joining an open campaign.
 *
 * It deliberately REUSES the onboarding leaf steps (StepHashtags,
 * StepDailyLimit, StepPay, StepAccounts) and the shared WizardCampaign shape
 * from components/onboarding/wizard-core, rather than forking that critical
 * funnel. Everything here is client-safe and side-effect-free.
 */

import type { WizardCampaign } from "@/components/onboarding/wizard-core";

// ─── Steps ──────────────────────────────────────────────────────────────────

export type CreateWizardStepId =
  | "basics"
  | "hashtags"
  | "daily-limit"
  | "pay"
  | "accounts"
  | "review";

export interface CreateWizardStepDef {
  readonly id: CreateWizardStepId;
  readonly label: string;
}

/**
 * Step order. Mirrors onboarding steps 1-5 (create → hashtags → daily limit →
 * pay → connect accounts) then a review/finish screen in place of onboarding's
 * app tour. The 1-based index of a step here MUST match the hardcoded "Step N"
 * kicker inside each reused onboarding leaf (StepHashtags = "Step 2", …,
 * StepAccounts = "Step 5") — keep this list and those kickers in lockstep.
 */
export const CREATE_WIZARD_STEPS: readonly CreateWizardStepDef[] = [
  { id: "basics", label: "Name & color" },
  { id: "hashtags", label: "Default hashtags" },
  { id: "daily-limit", label: "Daily video limit" },
  { id: "pay", label: "Pay structure" },
  { id: "accounts", label: "Connect accounts" },
  { id: "review", label: "Review & finish" },
];

export const TOTAL_CREATE_STEPS = CREATE_WIZARD_STEPS.length;

/** Clamp an arbitrary number into the valid 1-based step range. */
export function clampCreateStep(step: number): number {
  if (!Number.isFinite(step)) return 1;
  return Math.min(Math.max(Math.round(step), 1), TOTAL_CREATE_STEPS);
}

// ─── Review-screen summaries (pure) ─────────────────────────────────────────

/** Compact view count for the review pay line (100000 → 100K). */
export function fmtViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

/** The `#word` tokens saved on the campaign (empty when none/null). */
export function summarizeHashtags(
  campaign: Pick<WizardCampaign, "defaultHashtags">,
): readonly string[] {
  return campaign.defaultHashtags?.match(/#\S+/g) ?? [];
}

/**
 * One-line pay summary for the review screen, matching the join-card phrasing
 * the rest of the app uses (CPM takes precedence over base pay; "No pay set
 * yet" when neither is configured).
 */
export function summarizePay(
  campaign: Pick<
    WizardCampaign,
    | "cpmRate"
    | "cpmViewUnit"
    | "cpmCapViews"
    | "paymentPerVideo"
    | "basePayMinViews"
  >,
): string {
  if (campaign.cpmRate != null) {
    const cap = campaign.cpmCapViews
      ? ` · cap ${fmtViews(campaign.cpmCapViews)}`
      : "";
    return `$${campaign.cpmRate} per ${fmtViews(campaign.cpmViewUnit)} views${cap}`;
  }
  if (campaign.paymentPerVideo != null) {
    const min =
      campaign.basePayMinViews > 0
        ? ` · min ${fmtViews(campaign.basePayMinViews)} views`
        : "";
    return `$${campaign.paymentPerVideo}/video${min}`;
  }
  return "No pay set yet";
}

/** Human daily-cadence label for the review screen. */
export function dailyVideosLabel(
  campaign: Pick<WizardCampaign, "dailyVideos">,
): string {
  return campaign.dailyVideos === 1
    ? "1 video / day"
    : `${campaign.dailyVideos} videos / day`;
}
