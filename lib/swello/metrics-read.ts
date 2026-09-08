import type { SwelloClient } from "./client";
import type { SwelloPost } from "./types";

export interface MetricsReadInput {
  client: Pick<SwelloClient, "posts">;
  identity: { clientReference: string; remotePostId: string; remoteAccountId: number; remoteContentId: number; platform: string };
  deadline: number;
  maxRequests: number;
  shouldContinue: () => boolean;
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
  while (result.requests < input.maxRequests && Date.now() < input.deadline && input.shouldContinue()) {
    result.requests++;
    input.onRequest?.();
    const page = await input.client.posts({ client_reference: expected.clientReference, status: "all", limit: 500, ...(cursor ? { cursor } : {}) });
    for (const row of page.data.posts) {
      if (ids.has(row.id) || row.id !== expected.remotePostId || row.account_id !== expected.remoteAccountId || row.content_id !== expected.remoteContentId || row.platform.toUpperCase() !== expected.platform || ("client_reference" in row && row.client_reference !== expected.clientReference)) return result;
      ids.add(row.id);
      match = row;
      measuredAt = page.data.metrics_as_of;
    }
    if (!page.data.has_more) {
      result.complete = true;
      // A shutdown during HTTP must not lead to a fresh write afterwards.
      if (Date.now() < input.deadline && input.shouldContinue() && match?.status === "posted") {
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
