/** The harness states (page.tsx documents each). Not in the client file: a server page can't read its values. */
export const HARNESS_STATES = [
  "read-write",
  "write-off",
  "leader",
  "chatgpt",
  "loopback",
  "local",
  "read-only",
  "expired",
  "mode-off",
  "plan",
  "brand-only",
  "staff",
  "impersonating",
  "admin",
] as const;
export type HarnessState = (typeof HARNESS_STATES)[number];
