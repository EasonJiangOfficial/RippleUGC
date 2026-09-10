/** SHADOW DISPATCH — the whole authorize → claim → build-payload → dispatch
 * chain, executed against a transport that has no network primitive.
 *
 * ⚠️ THIS RUNS THE REAL DISPATCHER AGAINST THE REAL DATABASE. It takes the
 * operation's claim (version bump, attempt token) and records an attempt in the
 * journal exactly as a live run would — with unmistakably synthetic remote
 * identifiers (`shadow-post-…`, content id `SWELLO_SHADOW_CONTENT_ID`). Run it
 * against a QA or local database only; it is a wire/chain probe, not a dry run
 * that leaves the operation untouched.
 *
 * ⛔ It cannot send. The transport is built here and passed to the dispatcher by
 * this function — there is no parameter through which a real `fetch` could
 * arrive — and it refuses outright while live dispatch is enabled.
 *
 * ⛔ THE RETURNED RECORD IS CONTENT, NOT AN ARTIFACT TO HAND OUT. Credentials
 * are redacted, but the body is the operation's real caption and its signed
 * media URL. The partner-facing payload is the FIXTURE one
 * (`scripts/check-swello-readiness.ts --shadow-schedule`), which contains
 * nothing real; never paste a record from this function into a ticket or chat.
 */
import { swelloShadowDispatchConfig } from "./config";
import {
  dispatchSwelloSchedule,
  type SwelloDispatchResult,
} from "./dispatcher";
import {
  createSwelloShadowTransport,
  SwelloShadowRefused,
  type SwelloShadowOptions,
  type SwelloShadowRequestRecord,
} from "./shadow-transport";

export interface SwelloShadowDispatchOutcome {
  readonly sent: false;
  /** Whatever the real dispatcher concluded from the synthetic acceptance. */
  readonly result: SwelloDispatchResult;
  /** Null when the chain returned before reaching the provider call — that is
   * itself the finding: the payload was never built. */
  readonly request: SwelloShadowRequestRecord | null;
}

export async function dispatchSwelloScheduleInShadow(
  input: { operationId: string; userId: string },
  options: SwelloShadowOptions = {},
): Promise<SwelloShadowDispatchOutcome> {
  if (!swelloShadowDispatchConfig())
    throw new SwelloShadowRefused("DISPATCH_ENABLED");
  const transport = createSwelloShadowTransport(options);
  const result = await dispatchSwelloSchedule(input, {
    fetch: transport.fetch,
    ...(options.now ? { now: options.now } : {}),
  });
  return { sent: false, result, request: transport.last() ?? null };
}
