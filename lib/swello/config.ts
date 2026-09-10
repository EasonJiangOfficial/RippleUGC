export const SWELLO_ORIGIN = "https://api.swello.ai";

export interface SwelloConfig {
  apiKey: string;
  timeoutMs?: number;
  maxPages?: number;
}

export function swelloConfig(): SwelloConfig | null {
  const apiKey = process.env.SWELLO_API_KEY?.trim();
  return apiKey ? { apiKey } : null;
}

export function validateSwelloConfig(
  config: SwelloConfig,
): Required<SwelloConfig> {
  if (typeof window !== "undefined") throw new Error("Swello is server-only.");
  if (!config.apiKey || /\s/.test(config.apiKey))
    throw new Error("Invalid Swello API configuration.");
  const timeoutMs = config.timeoutMs ?? 10_000;
  const maxPages = config.maxPages ?? 100;
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30_000 ||
    !Number.isInteger(maxPages) ||
    maxPages < 1 ||
    maxPages > 1_000
  ) {
    throw new Error("Invalid Swello client bounds.");
  }
  return { apiKey: config.apiKey, timeoutMs, maxPages };
}

/** Dispatch is separately opt-in. Account import does not authorize posting. */
export function swelloScheduleDispatchConfig(): SwelloConfig | null {
  if (process.env.SWELLO_SCHEDULE_DISPATCH_ENABLED !== "true") return null;
  return swelloConfig();
}

/** SHADOW MODE credential. Deliberately NOT a key: shadow mode never reads
 * `SWELLO_API_KEY`, so a shadow request carries no secret to redact, log or
 * leak, and could not authenticate even if something tried to send it. */
export const SWELLO_SHADOW_CREDENTIAL = "shadow-mode-no-live-credential";

/** ⛳ EVERY SWELLO_* SWITCH THAT PUTS THIS PROCESS ON THE LIVE PROVIDER.
 *
 * This list exists because "shadow and live are mutually exclusive" used to be
 * true of ONE flag. `swelloShadowDispatchConfig()` consulted only
 * `SWELLO_SCHEDULE_DISPATCH_ENABLED`, while the receipt reconciler runs under
 * `SWELLO_RECEIPT_RECONCILIATION_ENABLED` (account-sync.ts:14) and the status
 * and metrics sweeps under their own flags — so a box with dispatch off and any
 * other sweep on was, by that check, a legitimate shadow box that was
 * simultaneously making live provider calls. Shadow mode now refuses while ANY
 * of these is "true".
 *
 * ⚠️ ENUMERATED, NOT SAMPLED. `__tests__/swello-shadow-isolation.test.ts` scans
 * the repository for `process.env.SWELLO_…` reads and FAILS when a switch exists
 * that is not listed here, so a new Swello flag cannot quietly stay outside the
 * shadow exclusion. `SWELLO_API_KEY` is a credential, not a switch, and is
 * excluded there by name — shadow mode never reads it either way. */
export const SWELLO_LIVE_FLAGS = [
  "SWELLO_SCHEDULE_DISPATCH_ENABLED",
  "SWELLO_ACCOUNT_SYNC_ENABLED",
  "SWELLO_RECEIPT_RECONCILIATION_ENABLED",
  "SWELLO_STATUS_SYNC_ENABLED",
  "SWELLO_METRICS_SYNC_ENABLED",
] as const;

export type SwelloLiveFlag = (typeof SWELLO_LIVE_FLAGS)[number];

/** Which live switches are on right now, in declaration order. Read fresh on
 * every call: a flag flipped after module load must still be seen. */
export function swelloLiveFlagsEnabled(): readonly SwelloLiveFlag[] {
  return SWELLO_LIVE_FLAGS.filter((flag) => process.env[flag] === "true");
}

/** Shadow dispatch config (lib/swello/shadow-transport.ts). Null while ANY live
 * Swello switch is on: a system that is talking to the provider on any path
 * must never answer a send question with a shadow, and must never mint rows a
 * differently-flagged sweep will pick up. Never returns the live key, and never
 * requires one. */
export function swelloShadowDispatchConfig(): SwelloConfig | null {
  if (swelloLiveFlagsEnabled().length > 0) return null;
  return { apiKey: SWELLO_SHADOW_CREDENTIAL };
}
