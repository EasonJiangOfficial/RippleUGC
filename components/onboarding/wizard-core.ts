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
  { id: "campaign", label: "Create your campaign" },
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

/** The slice of a campaign the wizard reads/writes. */
export interface WizardCampaign {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly brandId: string | null;
  readonly defaultHashtags: string | null;
  readonly dailyVideos: number;
  readonly paymentPerVideo: number | null;
  readonly viewBonuses: readonly ViewBonusTier[] | null;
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
    viewBonuses: bonuses,
  };
}

/**
 * Pick the campaign a returning user resumes onto: their first OWN campaign
 * (brand-sponsored campaigns are excluded — hashtags/limits/pay on those are
 * brand-controlled and the PATCH route strips creator edits to them).
 */
export function pickResumeCampaign(
  campaigns: readonly WizardCampaign[],
): WizardCampaign | null {
  return campaigns.find((c) => c.brandId === null) ?? null;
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
export const MAX_DAILY_VIDEOS = 10;

// ─── Step 4: pay structure ──────────────────────────────────────────────────

/** Pre-seeded view-bonus thresholds shown as blank rows on the pay step. */
export const DEFAULT_BONUS_VIEWS: readonly number[] = [
  10_000, 50_000, 100_000, 500_000, 1_000_000,
];

/** One editable tier row: fixed threshold + free-text bonus amount. */
export interface BonusTierRow {
  readonly views: number;
  readonly bonus: string;
}

/** Compact label for a view threshold (10000 → "10K", 1000000 → "1M"). */
export function viewsLabel(views: number): string {
  if (views >= 1_000_000) {
    const m = views / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (views >= 1_000) {
    const k = views / 1_000;
    return `${Number.isInteger(k) ? k : k.toFixed(1)}K`;
  }
  return String(views);
}

/**
 * Build the pay step's tier rows: the 5 default thresholds (blank bonus),
 * pre-filled from any bonuses already saved on the campaign, plus any extra
 * saved thresholds appended so a resume never hides existing tiers.
 */
export function seedTierRows(
  existing: readonly ViewBonusTier[] | null,
): readonly BonusTierRow[] {
  const saved = existing ?? [];
  const defaults = DEFAULT_BONUS_VIEWS.map((views) => {
    const match = saved.find((t) => t.views === views);
    return { views, bonus: match ? String(match.bonus) : "" };
  });
  const extras = saved
    .filter((t) => !DEFAULT_BONUS_VIEWS.includes(t.views))
    .map((t) => ({ views: t.views, bonus: String(t.bonus) }));
  return [...defaults, ...extras].sort((a, b) => a.views - b.views);
}

/** Replace one row's bonus text, immutably. */
export function withRowBonus(
  rows: readonly BonusTierRow[],
  views: number,
  bonus: string,
): readonly BonusTierRow[] {
  return rows.map((r) => (r.views === views ? { ...r, bonus } : r));
}

/**
 * Convert the edited rows into the API payload: only rows with a non-empty,
 * valid, positive bonus save; blank rows are simply omitted.
 */
export function tierRowsToPayload(
  rows: readonly BonusTierRow[],
): readonly ViewBonusTier[] {
  return rows
    .filter((r) => r.bonus.trim() !== "")
    .map((r) => ({ views: r.views, bonus: Number(r.bonus) }))
    .filter((t) => Number.isFinite(t.bonus) && t.bonus > 0)
    .sort((a, b) => a.views - b.views);
}

/** Parse the base-pay input; null = blank/unset, NaN-safe. */
export function parseBasePay(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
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
 *  - campaign exists → at least step 2 (never re-create), advanced further
 *    by the stored marker when it belongs to the same campaign.
 */
export function initialStepFor(campaign: WizardCampaign | null): number {
  if (!campaign) return 1;
  const stored = readStoredStep(campaign.id) ?? 0;
  return clampStep(Math.max(2, stored));
}
