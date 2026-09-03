/**
 * Thin instrumentation helpers wired into provider chokepoints so the capacity
 * cron has real usage numbers for providers with no first-party usage API.
 *
 * Everything here is FIRE-AND-FORGET and fail-open: a Redis blip must never
 * break scraping / publishing / embedding. Callers should NOT await these on the
 * hot path's critical result — they return promises that already swallow their
 * own errors, so `void`-ing them is safe.
 */
import { getPublisher } from "@/lib/redis-pubsub";
import { incrUsage } from "./counters";
import { rapidApiHeaderKey } from "./keys";

/**
 * Count one RapidAPI request for `id` — monthly bucket (capacity watcher)
 * PLUS a per-day bucket (48 h TTL, see counters.ts) that feeds the looter2
 * daily budget gate (lib/scrape/looter2-budget.ts). Fire-and-forget.
 */
export function meterRapidApiRequest(id: string): void {
  void incrUsage(id, 1, "month");
  void incrUsage(id, 1, "day");
}

/**
 * Capture the latest RapidAPI rate-limit headers (authoritative usage when
 * present) into Redis, keyed by host. Accepts a header bag of either a
 * `Headers`-like object (fetch) or a plain record (axios `response.headers`).
 *
 * RapidAPI exposes `x-ratelimit-requests-remaining` / `-limit` on responses for
 * most providers. When both are present we stash `{ remaining, limit }` so the
 * collector can compute `used = limit - remaining` exactly. Best-effort — a
 * missing header or Redis error is silently ignored.
 */
export function captureRapidApiHeaders(host: string, headers: unknown): void {
  const remaining = readHeaderNumber(headers, "x-ratelimit-requests-remaining");
  const limit = readHeaderNumber(headers, "x-ratelimit-requests-limit");
  if (remaining === null || limit === null) return;

  let redis: ReturnType<typeof getPublisher>;
  try {
    redis = getPublisher();
  } catch {
    return;
  }
  const payload = JSON.stringify({
    remaining,
    limit,
    capturedAt: new Date().toISOString(),
  });
  // Keep the snapshot for 45 days so a quiet provider's last-known headers
  // outlive the monthly window.
  redis
    .set(rapidApiHeaderKey(host), payload, "EX", 45 * 24 * 60 * 60)
    .catch(() => {});
}

/**
 * Count `units` of YouTube Data API v3 quota — monthly bucket (capacity
 * watcher) PLUS a per-day bucket (48 h TTL) that feeds the daily unit gate
 * in lib/scrape/youtube-data-budget.ts.
 *
 * ⚠️ UNITS, NOT CALLS. YouTube prices endpoints unevenly (channels/
 * playlistItems/videos = 1 unit, search = 100), so callers pass the
 * endpoint's real cost. Fire-and-forget.
 */
export function meterYouTubeApiUnits(units: number): void {
  if (!Number.isFinite(units) || units <= 0) return;
  void incrUsage("google:youtube-data-v3", units, "month");
  void incrUsage("google:youtube-data-v3", units, "day");
}

/** Count Post-for-Me publish (monthly bucket). Fire-and-forget. */
export function meterPostForMePublish(): void {
  void incrUsage("post-for-me", 1, "month");
}

/**
 * Count OpenAI embedding token usage. `inputChars` is converted to an approx
 * token count (~4 chars/token). Fire-and-forget.
 */
export function meterOpenAiEmbedding(inputChars: number): void {
  if (!Number.isFinite(inputChars) || inputChars <= 0) return;
  const approxTokens = Math.ceil(inputChars / 4);
  void incrUsage("openai:embeddings", approxTokens, "month");
}

/**
 * Read a numeric HTTP header from either a fetch `Headers` instance or a plain
 * record (axios). Returns null when absent or non-numeric.
 */
function readHeaderNumber(headers: unknown, name: string): number | null {
  let raw: string | null = null;
  if (
    headers &&
    typeof headers === "object" &&
    typeof (headers as { get?: unknown }).get === "function"
  ) {
    // Headers-like (fetch Response.headers).
    raw = (headers as { get(n: string): string | null }).get(name);
  } else if (headers && typeof headers === "object") {
    // Plain record (axios). Header keys are case-insensitive; axios lowercases.
    const rec = headers as Record<string, unknown>;
    const v = rec[name] ?? rec[name.toLowerCase()];
    if (typeof v === "string") raw = v;
    else if (typeof v === "number") raw = String(v);
    else if (Array.isArray(v) && typeof v[0] === "string") raw = v[0];
  }
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
