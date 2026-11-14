export const HARNESS_STATES = [
  "bubble",
  "bubble-connected",
  "bubble-claude",
  "bubble-drawer",
  "card-loading",
  "card-empty",
  "card-connected",
  "card-confirm",
  "card-revoke-error",
  "card-ineligible",
  "card-brand",
  "card-error",
] as const;

export type HarnessState = (typeof HARNESS_STATES)[number];
