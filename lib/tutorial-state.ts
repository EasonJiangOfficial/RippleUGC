/**
 * Tutorial state management with localStorage persistence.
 *
 * Tracks which phase the user is on, whether tutorial mode is active,
 * and provides helpers to advance / reset progress.
 */

// ─── Constants ─────────────────────────────────────────────────────────────

const STORAGE_KEY_ACTIVE = "tutorial-active";
const STORAGE_KEY_PHASE = "tutorial-current-phase";
const STORAGE_KEY_STEP = "tutorial-current-step";
const STORAGE_KEY_COMPLETED = "tutorial-completed";
const STORAGE_KEY_FAKE_POST = "tutorial-fake-post-created";

export type TutorialPhase =
  | "dashboard"
  | "campaigns"
  | "campaign-detail"
  | "inspiration"
  | "create-post"
  | "calendar"
  | "finances"
  | "accounts"
  | "settings"
  | "engagement";

export const PHASE_ORDER: TutorialPhase[] = [
  "dashboard",
  "campaigns",
  "campaign-detail",
  "inspiration",
  "create-post",
  "finances",
  "engagement",
];

export const TOTAL_PHASES = PHASE_ORDER.length;

export const PHASE_ROUTES: Record<TutorialPhase, string> = {
  dashboard: "/dashboard",
  campaigns: "/campaigns",
  "campaign-detail": "/campaigns", // Will be resolved dynamically to /campaigns/[id]
  inspiration: "/inspiration",
  "create-post": "/posts/create",
  calendar: "/calendar",
  finances: "/finances",
  accounts: "/accounts",
  settings: "/settings",
  engagement: "/engagement",
};

export const PHASE_LABELS: Record<TutorialPhase, string> = {
  dashboard: "Welcome & Dashboard",
  campaigns: "Your Campaigns",
  "campaign-detail": "Campaign Details",
  inspiration: "Inspiration",
  "create-post": "Post Planner",
  calendar: "Calendar View",
  finances: "Finances",
  accounts: "Connect Accounts",
  settings: "Settings & Wrap-up",
  engagement: "Engagement",
};

// ─── State helpers (localStorage) ──────────────────────────────────────────

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

export function isTutorialActive(): boolean {
  if (!isBrowser()) return false;
  return localStorage.getItem(STORAGE_KEY_ACTIVE) === "true";
}

export function isTutorialCompleted(): boolean {
  if (!isBrowser()) return false;
  return localStorage.getItem(STORAGE_KEY_COMPLETED) === "true";
}

export function getCurrentPhaseIndex(): number {
  if (!isBrowser()) return 0;
  const stored = localStorage.getItem(STORAGE_KEY_PHASE);
  const idx = stored ? parseInt(stored, 10) : 0;
  return Number.isNaN(idx) ? 0 : Math.min(idx, TOTAL_PHASES - 1);
}

export function getCurrentPhase(): TutorialPhase {
  return PHASE_ORDER[getCurrentPhaseIndex()];
}

export function getCurrentStepIndex(): number {
  if (!isBrowser()) return 0;
  const stored = localStorage.getItem(STORAGE_KEY_STEP);
  const idx = stored ? parseInt(stored, 10) : 0;
  return Number.isNaN(idx) ? 0 : idx;
}

export function startTutorial(): void {
  if (!isBrowser()) return;
  localStorage.setItem(STORAGE_KEY_ACTIVE, "true");
  localStorage.setItem(STORAGE_KEY_PHASE, "0");
  localStorage.setItem(STORAGE_KEY_STEP, "0");
  localStorage.removeItem(STORAGE_KEY_COMPLETED);
  localStorage.removeItem(STORAGE_KEY_FAKE_POST);
}

export function setPhase(index: number): void {
  if (!isBrowser()) return;
  localStorage.setItem(STORAGE_KEY_PHASE, String(index));
  localStorage.setItem(STORAGE_KEY_STEP, "0");
}

export function setStepIndex(index: number): void {
  if (!isBrowser()) return;
  localStorage.setItem(STORAGE_KEY_STEP, String(index));
}

export function advancePhase(): TutorialPhase | null {
  const next = getCurrentPhaseIndex() + 1;
  if (next >= TOTAL_PHASES) {
    completeTutorial();
    return null;
  }
  setPhase(next);
  return PHASE_ORDER[next];
}

export function completeTutorial(): void {
  if (!isBrowser()) return;
  localStorage.setItem(STORAGE_KEY_COMPLETED, "true");
  localStorage.removeItem(STORAGE_KEY_ACTIVE);
  localStorage.removeItem(STORAGE_KEY_PHASE);
  localStorage.removeItem(STORAGE_KEY_STEP);
  localStorage.removeItem(STORAGE_KEY_FAKE_POST);
}

/**
 * Complete the tutorial AND clean up server-side:
 * - Delete all [Tutorial]-prefixed demo data
 * - Mark onboardingCompleted = true on the user record
 */
export async function completeTutorialWithCleanup(): Promise<void> {
  completeTutorial();
  await Promise.all([
    fetch("/api/tutorial/cleanup", { method: "POST" }).catch(() => {}),
    fetch("/api/user/onboarding-complete", { method: "PATCH" }).catch(() => {}),
  ]);
}

// ─── Tutorial fake post tracking ───────────────────────────────────────────

export function markTutorialPostCreated(): void {
  if (!isBrowser()) return;
  localStorage.setItem(STORAGE_KEY_FAKE_POST, "true");
}

export function isTutorialPostCreated(): boolean {
  if (!isBrowser()) return false;
  return localStorage.getItem(STORAGE_KEY_FAKE_POST) === "true";
}

// ─── Tutorial campaign ID (stored after seed) ──────────────────────────────

const STORAGE_KEY_CAMPAIGN_ID = "tutorial-campaign-id";

export function setTutorialCampaignId(id: string): void {
  if (!isBrowser()) return;
  localStorage.setItem(STORAGE_KEY_CAMPAIGN_ID, id);
}

export function getTutorialCampaignId(): string | null {
  if (!isBrowser()) return null;
  return localStorage.getItem(STORAGE_KEY_CAMPAIGN_ID);
}

export function resetTutorial(): void {
  if (!isBrowser()) return;
  localStorage.removeItem(STORAGE_KEY_ACTIVE);
  localStorage.removeItem(STORAGE_KEY_PHASE);
  localStorage.removeItem(STORAGE_KEY_STEP);
  localStorage.removeItem(STORAGE_KEY_COMPLETED);
  localStorage.removeItem(STORAGE_KEY_FAKE_POST);
  localStorage.removeItem(STORAGE_KEY_CAMPAIGN_ID);
  // Also clear the old single-page tutorial key
  localStorage.removeItem("tutorial-dashboard-completed");
}
