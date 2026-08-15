/**
 * lib/discord/trending/validate.ts — the ONE cadence/ceiling validator for
 * DiscordTrendingFeedConfig writes.
 *
 * Shared by the org-scoped brand route
 * (app/api/brand/messaging/discord/trending-feed/route.ts) and the
 * admin-only platform-feed route (app/api/admin/discord-trending-feed/route.ts)
 * so the two can never accept a value the other rejects — lifted verbatim out
 * of the brand route's inline checks, not reimplemented.
 */
export const VALID_CADENCES = new Set(["DAILY", "WEEKDAYS", "WEEKLY"]);
export const MAX_PER_DROP_CEILING = 10;
export const RECENCY_DAYS_CEILING = 90;

export interface TrendingFeedInput {
  readonly channelId: string;
  readonly channelName: string | null;
  readonly enabled: boolean;
  readonly cadence: string;
  readonly maxPerDrop: number;
  readonly recencyDays: number;
}

export type TrendingFeedValidation =
  | { readonly ok: true; readonly value: TrendingFeedInput }
  | { readonly ok: false; readonly error: string };

interface RawTrendingFeedBody {
  channelId?: unknown;
  channelName?: unknown;
  enabled?: unknown;
  cadence?: unknown;
  maxPerDrop?: unknown;
  recencyDays?: unknown;
}

/** Defaults on a missing/malformed field match the brand route's original behavior: cadence DAILY, maxPerDrop 3, recencyDays 14, enabled false. */
export function validateTrendingFeedInput(body: RawTrendingFeedBody): TrendingFeedValidation {
  const channelId = typeof body.channelId === "string" ? body.channelId.trim() : "";
  if (channelId.length === 0) {
    return { ok: false, error: "channelId is required" };
  }

  const cadence = typeof body.cadence === "string" ? body.cadence : "DAILY";
  if (!VALID_CADENCES.has(cadence)) {
    return { ok: false, error: `cadence must be one of ${[...VALID_CADENCES].join(", ")}` };
  }

  const maxPerDrop =
    typeof body.maxPerDrop === "number" && Number.isInteger(body.maxPerDrop)
      ? body.maxPerDrop
      : 3;
  if (maxPerDrop < 1 || maxPerDrop > MAX_PER_DROP_CEILING) {
    return { ok: false, error: `maxPerDrop must be between 1 and ${MAX_PER_DROP_CEILING}` };
  }

  const recencyDays =
    typeof body.recencyDays === "number" && Number.isInteger(body.recencyDays)
      ? body.recencyDays
      : 14;
  if (recencyDays < 1 || recencyDays > RECENCY_DAYS_CEILING) {
    return { ok: false, error: `recencyDays must be between 1 and ${RECENCY_DAYS_CEILING}` };
  }

  const enabled = typeof body.enabled === "boolean" ? body.enabled : false;
  const channelName = typeof body.channelName === "string" ? body.channelName : null;

  return { ok: true, value: { channelId, channelName, enabled, cadence, maxPerDrop, recencyDays } };
}
