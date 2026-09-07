/**
 * Partner scrape HTTP client. THE REQUEST/RESPONSE SHAPE IS A GUESS and lives
 * only in `parsePartnerAnalyticsResponse` + the POST body below. Replace those
 * two sites when the real partner contract lands.
 *
 * Callers: worker/partner-analytics-refresh.ts, __tests__/client.test.ts.
 * No data files. Envelope POST { accounts: [{ platform, handle }] }.
 * User: "Partner API shape may be a guess — isolate it."
 */
import type { PartnerAnalyticsConfig } from "./config";
import {
  PartnerAnalyticsCircuitOpenError,
  PartnerAnalyticsConfigError,
  PartnerAnalyticsRateLimitError,
  PartnerAnalyticsTransientError,
} from "./errors";
import type {
  PartnerAnalyticsAccountRequest,
  PartnerAnalyticsHandleResult,
  PartnerAnalyticsPost,
  PartnerAnalyticsResponse,
} from "./types";

export type PartnerAnalyticsStatusClass = "OK" | "CONFIG" | "RATE_LIMIT" | "TRANSIENT";

const TIMEOUT_MS = 15_000;
const BREAKER_TRIP_THRESHOLD = 5;
const BREAKER_COOLDOWN_MS = 5 * 60 * 1000;

const breakerState = {
  consecutiveFailures: 0,
  openUntil: 0,
};

export function resetPartnerAnalyticsBreaker(): void {
  breakerState.consecutiveFailures = 0;
  breakerState.openUntil = 0;
}

export function classifyPartnerAnalyticsStatus(
  status: number,
): PartnerAnalyticsStatusClass {
  if (status >= 200 && status < 300) return "OK";
  if (status === 401 || status === 403) return "CONFIG";
  if (status === 429) return "RATE_LIMIT";
  return "TRANSIENT";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

function parsePost(raw: unknown): PartnerAnalyticsPost | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  return {
    url: typeof rec.url === "string" ? rec.url : null,
    id: typeof rec.id === "string" ? rec.id : rec.id != null ? String(rec.id) : null,
    views: typeof rec.views === "number" ? rec.views : null,
    likes: typeof rec.likes === "number" ? rec.likes : null,
    comments: typeof rec.comments === "number" ? rec.comments : null,
    postedAt: typeof rec.postedAt === "string" ? rec.postedAt : null,
  };
}

/**
 * ⚠️ GUESSED ENVELOPE. The only parser that knows the partner JSON shape.
 */
export function parsePartnerAnalyticsResponse(
  json: unknown,
): PartnerAnalyticsResponse {
  const root = asRecord(json);
  const rawResults = root && Array.isArray(root.results) ? root.results : null;
  if (!rawResults) return { results: [] };

  const results: PartnerAnalyticsHandleResult[] = [];
  for (const item of rawResults) {
    const rec = asRecord(item);
    if (!rec || typeof rec.handle !== "string" || rec.handle.trim().length === 0) {
      continue;
    }
    const posts = Array.isArray(rec.posts)
      ? rec.posts.map(parsePost).filter((p): p is PartnerAnalyticsPost => p !== null)
      : [];
    const platform =
      typeof rec.platform === "string" && rec.platform.trim().length > 0
        ? rec.platform.trim()
        : undefined;
    results.push({
      handle: rec.handle,
      ...(platform ? { platform } : {}),
      unknown: rec.unknown === true,
      posts,
    });
  }
  return { results };
}

function assertBreakerClosed(): void {
  if (breakerState.openUntil > Date.now()) {
    throw new PartnerAnalyticsCircuitOpenError(
      `Partner analytics circuit breaker open; fast-failing for ${Math.ceil(
        (breakerState.openUntil - Date.now()) / 1000,
      )}s`,
    );
  }
}

function recordSuccess(): void {
  breakerState.consecutiveFailures = 0;
  breakerState.openUntil = 0;
}

function recordTransientFailure(): void {
  breakerState.consecutiveFailures += 1;
  if (breakerState.consecutiveFailures >= BREAKER_TRIP_THRESHOLD) {
    breakerState.openUntil = Date.now() + BREAKER_COOLDOWN_MS;
  }
}

function throwForStatus(status: number, body: string): never {
  const kind = classifyPartnerAnalyticsStatus(status);
  const snippet = body.slice(0, 200);
  if (kind === "CONFIG") {
    throw new PartnerAnalyticsConfigError(
      `Partner analytics API returned ${status} — operator must fix PARTNER_ANALYTICS_API_TOKEN on this service. ${snippet}`,
    );
  }
  if (kind === "RATE_LIMIT") {
    throw new PartnerAnalyticsRateLimitError(
      `Partner analytics API returned 429. ${snippet}`,
    );
  }
  throw new PartnerAnalyticsTransientError(
    `Partner analytics API returned ${status}. ${snippet}`,
  );
}

export async function fetchPartnerAnalytics(args: {
  config: PartnerAnalyticsConfig;
  accounts: PartnerAnalyticsAccountRequest[];
  fetchImpl?: typeof fetch;
}): Promise<PartnerAnalyticsResponse> {
  assertBreakerClosed();
  const fetchImpl = args.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(args.config.apiUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${args.config.apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ accounts: args.accounts }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    if (
      err instanceof PartnerAnalyticsConfigError ||
      err instanceof PartnerAnalyticsRateLimitError ||
      err instanceof PartnerAnalyticsCircuitOpenError
    ) {
      throw err;
    }
    recordTransientFailure();
    throw new PartnerAnalyticsTransientError(
      err instanceof Error ? err.message : String(err),
    );
  }

  if (classifyPartnerAnalyticsStatus(response.status) !== "OK") {
    const body = await response.text().catch(() => "");
    const kind = classifyPartnerAnalyticsStatus(response.status);
    if (kind === "TRANSIENT") recordTransientFailure();
    throwForStatus(response.status, body);
  }

  let json: unknown = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  recordSuccess();
  return parsePartnerAnalyticsResponse(json);
}
