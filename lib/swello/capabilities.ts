import { z } from "zod";
import { SwelloClient } from "./client";
import { swelloConfig } from "./config";
import { LAST_KNOWN_BOOSTED_LIMITS, type BoostedLimits } from "@/lib/scheduling/boosted-window";

/**
 * Swello's live scheduling limits, read from `GET /v1/capabilities`.
 *
 * Cached in process for {@link CAPABILITIES_TTL_MS}. A failed read never blocks
 * scheduling: it falls back to the last good read in this process, then to
 * `LAST_KNOWN_BOOSTED_LIMITS` (the values Swello returned on 2026-10-05). A
 * failure is retried after {@link CAPABILITIES_RETRY_MS}, not on every request.
 */
export const CAPABILITIES_TTL_MS = 15 * 60_000;
export const CAPABILITIES_RETRY_MS = 60_000;

const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const limitsSchema = z.object({
  data: z.object({
    limits: z.object({
      spacing_warning_hours: z.number().positive().max(48).optional(),
      min_lead_hours: z.number().min(0).max(48).optional(),
      max_days_out: z.number().int().positive().max(3650).optional(),
      posting_window_et: z.object({ open: hm, close: hm }).optional(),
      timezone: z.string().min(1).optional(),
      // Lenient: a bad stale window falls back to 24 on its own, never the other limits.
      stale_after_hours: z.number().positive().max(24 * 30).optional().catch(undefined),
    }).passthrough(),
  }).passthrough(),
}).passthrough();

function validZone(zone: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return true; } catch { return false; }
}

/** Parse a capabilities envelope onto the fallback. Unknown or absent fields keep the last-known value. */
export function parseBoostedLimits(envelope: unknown): BoostedLimits | null {
  const parsed = limitsSchema.safeParse(envelope);
  if (!parsed.success) return null;
  const l = parsed.data.data.limits;
  const zone = l.timezone && validZone(l.timezone) ? l.timezone : LAST_KNOWN_BOOSTED_LIMITS.timezone;
  return {
    spacingHours: l.spacing_warning_hours ?? LAST_KNOWN_BOOSTED_LIMITS.spacingHours,
    windowOpen: l.posting_window_et?.open ?? LAST_KNOWN_BOOSTED_LIMITS.windowOpen,
    windowClose: l.posting_window_et?.close ?? LAST_KNOWN_BOOSTED_LIMITS.windowClose,
    timezone: zone,
    minLeadHours: l.min_lead_hours ?? LAST_KNOWN_BOOSTED_LIMITS.minLeadHours,
    maxDaysOut: l.max_days_out ?? LAST_KNOWN_BOOSTED_LIMITS.maxDaysOut,
    staleAfterHours: l.stale_after_hours ?? LAST_KNOWN_BOOSTED_LIMITS.staleAfterHours,
    source: "live",
  };
}

let lastGood: BoostedLimits | null = null;
let freshUntil = 0;
let lastReadFailed = false;

/** Test seam only. */
export function resetBoostedLimitsCache(): void {
  lastGood = null;
  freshUntil = 0;
  lastReadFailed = false;
}

export async function getBoostedLimits(dependencies: { fetch?: typeof fetch; now?: () => number } = {}): Promise<BoostedLimits> {
  const now = (dependencies.now ?? Date.now)();
  const fallback = (): BoostedLimits => lastGood ? { ...lastGood, source: "cached" } : LAST_KNOWN_BOOSTED_LIMITS;
  if (now < freshUntil) return lastReadFailed || !lastGood ? fallback() : lastGood;
  const config = swelloConfig();
  if (!config) return fallback();
  try {
    const envelope = await new SwelloClient({ ...config, timeoutMs: 3_000 }, { fetch: dependencies.fetch }).capabilities();
    const limits = parseBoostedLimits(envelope);
    if (!limits) throw new Error("Unreadable Swello capabilities.");
    lastGood = limits;
    freshUntil = now + CAPABILITIES_TTL_MS;
    lastReadFailed = false;
    return limits;
  } catch (error) {
    console.warn("[swello/capabilities] read failed, using last-known limits:", error instanceof Error ? error.message : error);
    freshUntil = now + CAPABILITIES_RETRY_MS;
    lastReadFailed = true;
    return fallback();
  }
}
