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
import { formatCompactCount } from "@/lib/format-views";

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

/** 1-based index of the "connect accounts" screen (the connect step). */
export const CONNECT_ACCOUNTS_STEP =
  CREATE_WIZARD_STEPS.findIndex((s) => s.id === "accounts") + 1;

/** Clamp an arbitrary number into the valid 1-based step range. */
export function clampCreateStep(step: number): number {
  if (!Number.isFinite(step)) return 1;
  return Math.min(Math.max(Math.round(step), 1), TOTAL_CREATE_STEPS);
}

/**
 * Resolve which step a resumed draft should open on.
 *
 * THE MOBILE DRAFT LOOP: the connect step (5) is a full-page OAuth redirect on
 * mobile that lands on /campaigns/<id>?success=<platform>, NEVER back on
 * /campaigns/new — so the localStorage draft stays pinned at step 5 forever and
 * every later visit re-shows "Connect" even though the account is already
 * attached. When the draft sits at (or past) the connect step AND the campaign
 * already has a live connected account, advance to the review step so the
 * creator can finish instead of re-looping the connect screen.
 *
 * A genuinely in-progress draft — no connected account yet, or a draft still on
 * an earlier step — is preserved exactly where it was left (never skipped).
 */
export function resolveResumeStep(
  draftStep: number,
  hasConnectedAccount: boolean,
): number {
  const step = clampCreateStep(draftStep);
  if (hasConnectedAccount && step >= CONNECT_ACCOUNTS_STEP) {
    return TOTAL_CREATE_STEPS; // review & finish
  }
  return step;
}

// ─── Review-screen summaries (pure) ─────────────────────────────────────────

/** Compact view count for the review pay line (100000 → 100K). */
export function fmtViews(n: number): string {
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n).replace(/\.0(?=[KMB]$)/, "");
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

// ─── Draft resume (localStorage) ────────────────────────────────────────────

/**
 * A NAMESPACED SIBLING of onboarding's storeStep/readStoredStep. It reuses the
 * exact same technique but under its OWN key so the two wizards never collide
 * in localStorage — onboarding keeps "ripple-onboarding-progress" untouched.
 * No new DB columns: a draft = the created campaign's id + the furthest step.
 */
const CREATE_DRAFT_KEY = "ripple-create-campaign-progress";

export interface CreateDraft {
  readonly campaignId: string;
  readonly step: number;
}

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

/** Read the stored create-wizard draft (id + clamped step); null when absent. */
export function readCreateDraft(): CreateDraft | null {
  if (!isBrowser()) return null;
  try {
    const raw = window.localStorage.getItem(CREATE_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CreateDraft>;
    if (typeof parsed.campaignId !== "string" || typeof parsed.step !== "number") {
      return null;
    }
    return { campaignId: parsed.campaignId, step: clampCreateStep(parsed.step) };
  } catch {
    return null;
  }
}

/** Persist the furthest step reached for the draft campaign. */
export function storeCreateDraft(campaignId: string, step: number): void {
  if (!isBrowser()) return;
  try {
    const next: CreateDraft = { campaignId, step: clampCreateStep(step) };
    window.localStorage.setItem(CREATE_DRAFT_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable (private mode) — resume silently falls back to fresh.
  }
}

/** Clear the stored draft (on finish or discard). */
export function clearCreateDraft(): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.removeItem(CREATE_DRAFT_KEY);
  } catch {
    // noop
  }
}
