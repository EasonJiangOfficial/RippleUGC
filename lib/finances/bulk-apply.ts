/**
 * Client-side orchestration for the finances bulk-select bar.
 *
 * Walks every selected earning id and PATCHes /api/finances/post-payment
 * with the same body shape the click-row → modal flow uses. We deliberately
 * reuse the per-row endpoint (called concurrently) so the bulk path has
 * zero divergence from the modal path — one source of truth on the server.
 *
 * Returns a summary so the caller can show a toast and decide whether to
 * keep partial selections vs. clear everything.
 */
import { buildBulkActionBody, type FinancesBulkAction } from "./selection";

export interface BulkApplyResult {
  total: number;
  succeeded: string[];
  failed: { earningId: string; error: string }[];
}

/**
 * Lightweight fetch contract — we inject it in tests instead of stubbing
 * global `fetch` so each call is observable.
 */
export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export async function applyBulkAction(args: {
  earningIds: readonly string[];
  action: FinancesBulkAction;
  /**
   * Required when `action === "setCustomPrice"`. Non-negative dollar amount
   * stamped onto every selected row's paymentOverride. Ignored for the
   * other actions.
   */
  amount?: number;
  /**
   * Each earning's OWN deal (the finances row's campaignId), keyed by earning
   * id. Every PATCH carries its own row's deal — never one value shared
   * across the batch — so each group write is scoped to the deal that row
   * is paid under.
   */
  campaignIdByEarning?: ReadonlyMap<string, string | null>;
  fetchImpl?: FetchLike;
}): Promise<BulkApplyResult> {
  const fetcher = args.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const total = args.earningIds.length;
  const succeeded: string[] = [];
  const failed: { earningId: string; error: string }[] = [];

  // Promise.all (not allSettled) parallelism — but we wrap each call in a
  // try/catch so a single failure doesn't reject the whole batch. This way
  // the UI gets a complete picture ("3 of 5 saved, 2 failed").
  await Promise.all(
    args.earningIds.map(async (earningId) => {
      try {
        const body = buildBulkActionBody(
          args.action,
          earningId,
          args.amount,
          args.campaignIdByEarning?.get(earningId),
        );
        const res = await fetcher("/api/finances/post-payment", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          let msg = `HTTP ${res.status}`;
          try {
            const j = (await res.json()) as { error?: unknown };
            if (typeof j?.error === "string") msg = j.error;
          } catch {
            // ignore — fall through with HTTP status
          }
          failed.push({ earningId, error: msg });
          return;
        }
        succeeded.push(earningId);
      } catch (err) {
        failed.push({
          earningId,
          error: err instanceof Error ? err.message : "Network error",
        });
      }
    }),
  );

  return { total, succeeded, failed };
}
