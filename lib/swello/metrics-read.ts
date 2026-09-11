import type { SwelloClient } from "./client";
import type { SwelloPost, SwelloPlatform } from "./types";

export interface MetricsReadInput {
  client: Pick<SwelloClient, "posts">;
  identity: { clientReference: string; remotePostId: string; remoteAccountId: number; remoteContentId: number; platform: string };
  deadline: number;
  maxRequests: number;
  /** May be async: the Swello gate is `SiteSettings.swelloEnabled`, a database
   * read, not an env lookup. Awaited before every provider request. */
  shouldContinue: () => boolean | Promise<boolean>;
  onRequest?: () => void;
}
export interface MetricsReadResult {
  requests: number;
  observation: SwelloPost | null;
  metricsAsOf: string | null;
  complete: boolean;
}
export async function readSwelloMetrics(input: MetricsReadInput): Promise<MetricsReadResult> {
  if (!Number.isInteger(input.maxRequests) || input.maxRequests < 1 || input.maxRequests > 6 || !Number.isFinite(input.deadline)) throw new Error("Invalid metrics read budget");
  const result: MetricsReadResult = { requests: 0, observation: null, metricsAsOf: null, complete: false };
  const ids = new Set<string>(), cursors = new Set<string>();
  let cursor: string | undefined;
  let match: SwelloPost | null = null, measuredAt: string | null = null;
  const expected = input.identity;
  if (!["INSTAGRAM", "TIKTOK", "YOUTUBE"].includes(expected.platform)) return result;
  while (result.requests < input.maxRequests && Date.now() < input.deadline && (await input.shouldContinue())) {
    result.requests++;
    input.onRequest?.();
    const page = await input.client.posts({ platform: [expected.platform.toLowerCase() as SwelloPlatform], status: "posted", limit: 500, ...(cursor ? { cursor } : {}) });
    for (const row of page.data.posts) {
      if (ids.has(row.id)) return result;
      ids.add(row.id);
      // This is a multi-account history feed, not an exact-reference lookup.
      if (row.id !== expected.remotePostId) continue;
      if ((row.account_id !== undefined && row.account_id !== expected.remoteAccountId) || row.content_id !== expected.remoteContentId || row.platform.toUpperCase() !== expected.platform || ("client_reference" in row && row.client_reference !== expected.clientReference)) return result;
      match = row;
      // Envelope observation time, not a per-post scrape freshness claim.
      measuredAt = page.data.metrics_as_of;
    }
    // Post IDs are globally unique by contract. After validating the whole
    // observed page, an exact match completes this lookup; scanning all later
    // history would starve every match once the roster exceeds our budget.
    // We reject duplicates we observe, but do not invent an unbounded audit of
    // the provider's uniqueness guarantee. Missing matches still fail closed.
    if (match || !page.data.has_more) {
      result.complete = true;
      // A shutdown during HTTP must not lead to a fresh write afterwards.
      if (Date.now() < input.deadline && (await input.shouldContinue()) && match?.status === "posted") {
        result.observation = match;
        result.metricsAsOf = measuredAt;
      }
      return result;
    }
    const next = page.data.next_cursor;
    if (!next || cursors.has(next)) return result;
    cursors.add(next); cursor = next;
  }
  return result;
}
