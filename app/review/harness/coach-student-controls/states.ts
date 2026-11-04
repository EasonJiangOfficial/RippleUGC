/** The harness states (page.tsx documents each). Not in the client file: a server page can't read its values. */
export const HARNESS_STATES = [
  "chips",
  "editor",
  "editor-revenue",
  "conflict",
  "join-list",
  "join-sponsored",
  "join-open",
  "join-empty",
  "accounts-brand-disabled",
  "bind-errors",
  "add-deal",
  "create-full",
  "cap",
  "accounts",
  "handle-error",
  "handle-warning",
  "archived",
  "readonly",
] as const;
export type HarnessState = (typeof HARNESS_STATES)[number];
