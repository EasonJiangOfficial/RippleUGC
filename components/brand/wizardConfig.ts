/**
 * Shared configuration for the Wise and PayPal onboarding wizards.
 *
 * Keeping step definitions here (as plain data, separate from the React
 * component) makes the wizards easy to unit-test in a node environment
 * — tests can assert on step IDs, titles, and ordering without needing
 * to mount React components or configure jsdom.
 */

export type WizardStepId =
  | "welcome"
  | "login"
  | "navigate"
  | "create"
  | "paste"
  | "success";

export interface WizardStepMeta {
  id: WizardStepId;
  index: number; // 1-based — used in "Step X of 6" indicator
  title: string;
  /** Short label used in progress dots / aria-labels */
  shortLabel: string;
}

export interface WizardScreenshotPlaceholder {
  /** Path (relative to /public) of a future real screenshot */
  path: string;
  /** Fallback description shown while the image does not exist */
  description: string;
}

// ─── Wise ──────────────────────────────────────────────────────────────────

export const WISE_STEPS: readonly WizardStepMeta[] = [
  { id: "welcome", index: 1, title: "Connect your Wise account", shortLabel: "Welcome" },
  { id: "login", index: 2, title: "Log into Wise", shortLabel: "Log in" },
  { id: "navigate", index: 3, title: "Navigate to API tokens", shortLabel: "Find" },
  { id: "create", index: 4, title: "Create a Full Access token", shortLabel: "Create" },
  { id: "paste", index: 5, title: "Paste your API token", shortLabel: "Paste" },
  { id: "success", index: 6, title: "Connected!", shortLabel: "Done" },
] as const;

export const WISE_SCREENSHOTS: Record<
  Exclude<WizardStepId, "welcome" | "paste" | "success">,
  WizardScreenshotPlaceholder
> = {
  login: {
    path: "/images/wise-wizard/step2-settings.png",
    description:
      "Wise Settings page showing the Business profile selector in the top-left.",
  },
  navigate: {
    path: "/images/wise-wizard/step3-api-tokens.png",
    description:
      "Settings → Integrations and tools → API tokens section (may appear under different names).",
  },
  create: {
    path: "/images/wise-wizard/step4-create-token.png",
    description:
      "Add new token form with 'Full Access' permission selected and a token name filled in.",
  },
};

export const WISE_LINKS = {
  businessSignup: "https://wise.com/business",
  settings: "https://wise.com/settings/",
  apiTokens: "https://wise.com/settings/api-tokens",
  supportEmail: "mailto:api@wise.com?subject=Requesting%20API%20access",
} as const;

// ─── PayPal ────────────────────────────────────────────────────────────────

export const PAYPAL_STEPS: readonly WizardStepMeta[] = [
  { id: "welcome", index: 1, title: "Connect your PayPal account", shortLabel: "Welcome" },
  { id: "login", index: 2, title: "Open the PayPal Developer Dashboard", shortLabel: "Open" },
  { id: "navigate", index: 3, title: "Create a REST API app", shortLabel: "Create app" },
  { id: "create", index: 4, title: "Copy your Client ID and Secret", shortLabel: "Copy keys" },
  { id: "paste", index: 5, title: "Paste your credentials", shortLabel: "Paste" },
  { id: "success", index: 6, title: "Connected!", shortLabel: "Done" },
] as const;

export const PAYPAL_SCREENSHOTS: Record<
  Exclude<WizardStepId, "welcome" | "paste" | "success">,
  WizardScreenshotPlaceholder
> = {
  login: {
    path: "/images/paypal-wizard/step2-dashboard.png",
    description:
      "PayPal Developer Dashboard → Apps & Credentials page with the Sandbox tab selected.",
  },
  navigate: {
    path: "/images/paypal-wizard/step3-create-app.png",
    description:
      "'Create App' form — name it 'RippleUGC' and select the REST API app type.",
  },
  create: {
    path: "/images/paypal-wizard/step4-credentials.png",
    description:
      "App detail page showing the Client ID and Secret with copy buttons.",
  },
};

export const PAYPAL_LINKS = {
  developerDashboard: "https://developer.paypal.com/dashboard/applications",
  apps: "https://developer.paypal.com/dashboard/applications/sandbox",
  docs: "https://developer.paypal.com/api/rest/",
} as const;

// ─── Helpers ───────────────────────────────────────────────────────────────

export function getStepByIndex(
  steps: readonly WizardStepMeta[],
  index: number,
): WizardStepMeta | undefined {
  return steps.find((step) => step.index === index);
}

export function getNextStepIndex(
  steps: readonly WizardStepMeta[],
  current: number,
): number {
  return Math.min(current + 1, steps.length);
}

export function getPrevStepIndex(current: number): number {
  return Math.max(current - 1, 1);
}
