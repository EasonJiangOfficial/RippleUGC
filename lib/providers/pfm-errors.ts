/**
 * Standalone PFM error types — kept dependency-free (no axios, no prisma, no
 * heavy provider imports) so consumers like lib/posts/publish-error.ts can
 * reference them without dragging in the whole provider module, and so the
 * publish-classification logic is trivially unit-testable in isolation.
 */

/**
 * Thrown by the publish poller when PFM accepted the POST (a social-post id
 * exists) but the result didn't settle within the poll window. The post is
 * NOT failed — it is deferred to the reconciliation cron, which asks PFM the
 * authoritative outcome. Distinct class so callers can branch on it.
 */
export class PfmPublishPendingError extends Error {
  readonly name = "PfmPublishPendingError";
}

/**
 * Meta's Graph API error shape carries the decisive fields — `code` /
 * `error_subcode` / `fbtrace_id` — that actually distinguish failure classes
 * whose PROSE can look near-identical (e.g. the transient never-granted-
 * Page-permission shape vs a genuinely dead session). PFM doesn't
 * consistently nest them the same way in every response body: some forward
 * Meta's own `{ error: { code, error_subcode, ... } }` object verbatim,
 * others flatten those keys onto the top-level body. Check both shapes so a
 * real Graph code is found regardless of which one THIS response used.
 * Returns null when neither shape yields anything (e.g. a non-Meta provider
 * error, or a PFM validation error with no Graph error behind it at all).
 */
function extractMetaGraphErrorFields(
  data: unknown,
): { code: unknown; error_subcode: unknown; fbtrace_id: unknown } | null {
  if (typeof data !== "object" || data === null) return null;
  const top = data as Record<string, unknown>;
  const nested =
    typeof top.error === "object" && top.error !== null
      ? (top.error as Record<string, unknown>)
      : null;
  const code = nested?.code ?? top.code;
  const error_subcode = nested?.error_subcode ?? top.error_subcode;
  const fbtrace_id = nested?.fbtrace_id ?? top.fbtrace_id;
  if (code === undefined && error_subcode === undefined && fbtrace_id === undefined) {
    return null;
  }
  return { code, error_subcode, fbtrace_id };
}

/** Surface PFM HTTP validation errors in publish logs (400 bodies are often actionable). */
export function formatPfmHttpError(err: unknown): string {
  const message = err instanceof Error ? err.message : "Unknown error";
  if (typeof err !== "object" || err === null || !("response" in err)) {
    return message;
  }
  const response = (err as { response?: { data?: unknown; status?: number } })
    .response;
  const status = response?.status ?? "unknown";
  const body =
    response?.data != null ? JSON.stringify(response.data) : "No response body";

  // Surface Meta's Graph code/error_subcode/fbtrace_id (when present) as their
  // OWN labeled segment rather than leaving them buried inside the free-text
  // `API:` JSON blob — a future occurrence of a similarly-worded failure is
  // then a single `message LIKE '%meta_code=...%'` query away instead of the
  // four manual probes this took to settle before (2026-07 recon). Omitted
  // entirely (no segment) when the response carries none of these fields, so
  // a non-Meta / non-Graph error's log line stays unchanged.
  const metaFields = extractMetaGraphErrorFields(response?.data);
  const metaSegment = metaFields
    ? ` | meta_code=${metaFields.code ?? "?"} meta_error_subcode=${
        metaFields.error_subcode ?? "?"
      } meta_fbtrace_id=${metaFields.fbtrace_id ?? "?"}`
    : "";

  return `${message} | HTTP ${status}${metaSegment} | API: ${body}`;
}
