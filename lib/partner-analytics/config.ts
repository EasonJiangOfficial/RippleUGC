/**
 * Env gate for the partner scrape API.
 *
 * Callers: worker/partner-analytics-refresh.ts, lib/partner-analytics/__tests__/config.test.ts.
 * No data files. Env: PARTNER_ANALYTICS_API_URL, PARTNER_ANALYTICS_API_TOKEN.
 * User: "Build partner scrape refresh + permalink passthrough on writeback."
 *
 * Mirrors `lib/sheets/handoff-config.ts`: absent, empty, and whitespace-only
 * are all "not configured". The worker skips with `skipped-no-token` rather
 * than crashing when these are unset.
 *
 * THE PARTNER API SHAPE IS A GUESS. These two names are the seam — replace
 * them when the real contract lands. See `./client.ts`.
 */
export const PARTNER_ANALYTICS_ENV_VARS = [
  "PARTNER_ANALYTICS_API_URL",
  "PARTNER_ANALYTICS_API_TOKEN",
] as const;

export interface PartnerAnalyticsConfig {
  apiUrl: string;
  apiToken: string;
}

export type PartnerAnalyticsConfigLookup =
  | { readonly configured: true; readonly value: PartnerAnalyticsConfig }
  | { readonly configured: false; readonly missing: readonly string[] };

function readTrimmed(name: string): string | null {
  const raw = process.env[name];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Names (in fixed order) of partner-analytics env vars missing or blank. */
export function missingPartnerAnalyticsEnvVars(): string[] {
  return PARTNER_ANALYTICS_ENV_VARS.filter((name) => readTrimmed(name) === null);
}

export function getPartnerAnalyticsConfig(): PartnerAnalyticsConfigLookup {
  const missing = missingPartnerAnalyticsEnvVars();
  if (missing.length > 0) return { configured: false, missing };
  return {
    configured: true,
    value: {
      apiUrl: readTrimmed("PARTNER_ANALYTICS_API_URL") ?? "",
      apiToken: readTrimmed("PARTNER_ANALYTICS_API_TOKEN") ?? "",
    },
  };
}
