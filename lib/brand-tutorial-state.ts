/**
 * Brand tutorial state management with localStorage persistence.
 *
 * Parallel module to `tutorial-state.ts` — tracks brand-specific tour phases
 * and progress for users with role = BRAND.
 */

// ─── Constants ─────────────────────────────────────────────────────────────

const STORAGE_KEY_ACTIVE = "brand-tutorial-active";
const STORAGE_KEY_PHASE = "brand-tutorial-current-phase";
const STORAGE_KEY_STEP = "brand-tutorial-current-step";
const STORAGE_KEY_COMPLETED = "brand-tutorial-completed";

export type BrandTutorialPhase =
  | "brand-dashboard"
  | "brand-creators"
  | "brand-creator-detail"
  | "brand-approval"
  | "brand-payments"
  | "brand-team"
  | "brand-settings";

export const BRAND_PHASE_ORDER: readonly BrandTutorialPhase[] = [
  "brand-dashboard",
  "brand-creators",
  "brand-creator-detail",
  "brand-approval",
  "brand-payments",
  "brand-team",
  "brand-settings",
] as const;

export const BRAND_TOTAL_PHASES = BRAND_PHASE_ORDER.length;

export const BRAND_PHASE_LABELS: Record<BrandTutorialPhase, string> = {
  "brand-dashboard": "Dashboard",
  "brand-creators": "Creators",
  "brand-creator-detail": "Creator Detail",
  "brand-approval": "Content Approval",
  "brand-payments": "Payments",
  "brand-team": "Team",
  "brand-settings": "Settings",
};

export const BRAND_PHASE_ROUTES: Record<BrandTutorialPhase, string> = {
  "brand-dashboard": "/brand/dashboard",
  "brand-creators": "/brand/creators",
  "brand-creator-detail": "/brand/creators/demo",
  "brand-approval": "/brand/approval",
  "brand-payments": "/brand/payments",
  "brand-team": "/brand/team",
  "brand-settings": "/brand/settings",
};

// ─── State helpers (localStorage) ──────────────────────────────────────────

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

export function isBrandTutorialActive(): boolean {
  if (!isBrowser()) return false;
  return localStorage.getItem(STORAGE_KEY_ACTIVE) === "true";
}

export function isBrandTutorialCompleted(): boolean {
  if (!isBrowser()) return false;
  return localStorage.getItem(STORAGE_KEY_COMPLETED) === "true";
}

export function getBrandCurrentPhaseIndex(): number {
  if (!isBrowser()) return 0;
  const stored = localStorage.getItem(STORAGE_KEY_PHASE);
  const idx = stored ? parseInt(stored, 10) : 0;
  return Number.isNaN(idx) ? 0 : Math.min(idx, BRAND_TOTAL_PHASES - 1);
}

export function getBrandCurrentPhase(): BrandTutorialPhase {
  return BRAND_PHASE_ORDER[getBrandCurrentPhaseIndex()];
}

export function getBrandCurrentStepIndex(): number {
  if (!isBrowser()) return 0;
  const stored = localStorage.getItem(STORAGE_KEY_STEP);
  const idx = stored ? parseInt(stored, 10) : 0;
  return Number.isNaN(idx) ? 0 : idx;
}

export function startBrandTutorial(): void {
  if (!isBrowser()) return;
  localStorage.setItem(STORAGE_KEY_ACTIVE, "true");
  localStorage.setItem(STORAGE_KEY_PHASE, "0");
  localStorage.setItem(STORAGE_KEY_STEP, "0");
  localStorage.removeItem(STORAGE_KEY_COMPLETED);
}

export function setBrandPhase(index: number): void {
  if (!isBrowser()) return;
  localStorage.setItem(STORAGE_KEY_PHASE, String(index));
  localStorage.setItem(STORAGE_KEY_STEP, "0");
}

export function setBrandStepIndex(index: number): void {
  if (!isBrowser()) return;
  localStorage.setItem(STORAGE_KEY_STEP, String(index));
}

export function advanceBrandPhase(): BrandTutorialPhase | null {
  const next = getBrandCurrentPhaseIndex() + 1;
  if (next >= BRAND_TOTAL_PHASES) {
    completeBrandTutorial();
    return null;
  }
  setBrandPhase(next);
  return BRAND_PHASE_ORDER[next];
}

export function completeBrandTutorial(): void {
  if (!isBrowser()) return;
  localStorage.setItem(STORAGE_KEY_COMPLETED, "true");
  localStorage.removeItem(STORAGE_KEY_ACTIVE);
  localStorage.removeItem(STORAGE_KEY_PHASE);
  localStorage.removeItem(STORAGE_KEY_STEP);
}

/**
 * Complete the brand tutorial AND mark onboardingCompleted=true on the user record.
 * No server-side data cleanup required since the brand tour uses fully fake/demo data.
 */
export async function completeBrandTutorialWithCleanup(): Promise<void> {
  completeBrandTutorial();
  await fetch("/api/user/onboarding-complete", { method: "PATCH" }).catch(() => {});
}

export function resetBrandTutorial(): void {
  if (!isBrowser()) return;
  localStorage.removeItem(STORAGE_KEY_ACTIVE);
  localStorage.removeItem(STORAGE_KEY_PHASE);
  localStorage.removeItem(STORAGE_KEY_STEP);
  localStorage.removeItem(STORAGE_KEY_COMPLETED);
}
