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

/** Shadow dispatch config (lib/swello/shadow-transport.ts). Null while live
 * dispatch is ON: a live system must never silently shadow instead of sending.
 * Never returns the live key, and never requires one. */
export function swelloShadowDispatchConfig(): SwelloConfig | null {
  if (process.env.SWELLO_SCHEDULE_DISPATCH_ENABLED === "true") return null;
  return { apiKey: SWELLO_SHADOW_CREDENTIAL };
}
