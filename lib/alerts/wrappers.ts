/**
 * Wrapper helpers that turn `recordAlert` into a one-liner at the call site.
 *
 * The codex review flagged wiring overhead — pasting an `await recordAlert(...)`
 * into every catch block bloats the codebase and invites a missed catch. These
 * wrappers compose around the existing handlers so:
 *
 *   - BullMQ worker `processor` callbacks get `withWorkerAlerts` —
 *     unhandled throws inside the processor record one alert then re-throw
 *     so BullMQ retries normally.
 *
 *   - Next.js route handlers get `withRouteAlerts` — unhandled throws
 *     inside the handler record one alert then return a 500 (or pass
 *     through to the framework if no res was returned, depending on
 *     wrapper variant).
 *
 *   - `attachWorkerEventAlerts(worker, source)` wires worker-level
 *     `.on("failed")` and `.on("stalled")` events to recordAlert, so even
 *     a job that threw outside our processor function (e.g. timeout from
 *     BullMQ's runtime) still surfaces.
 *
 * CRITICAL invariant — preserve handler semantics. Specifically:
 *   - The Stripe webhook handler intentionally returns 200 on failure so
 *     Stripe stops retrying. `withRouteAlerts` MUST NOT change a 200
 *     response into a 500. We record the alert and pass the original
 *     response through unchanged.
 */
import type { Worker, Job } from "bullmq";
import { NextResponse } from "next/server";
import { recordAlert } from "./record";
import { noteAlertRecovery } from "./recovery";
import {
  ALERT_CODES,
  type AlertCode,
  type AlertSeverity,
  type AlertSource,
} from "./registry";

// ─── BullMQ processor wrapper ───────────────────────────────────────────────

export interface WithWorkerAlertsOptions<TData> {
  source: AlertSource;
  /** Default code for unhandled exceptions; overridable via `mapError`. */
  code?: AlertCode;
  severity?: AlertSeverity;
  /**
   * Build per-job context for the alert. Receives the job. Should NOT include
   * sensitive data (the redactor will scrub anyway, but be principled).
   */
  buildContext?: (job: Job<TData>) => Record<string, unknown>;
  /** Map an Error to a more specific code (e.g. detect ASR vs OpenAI). */
  mapError?: (err: unknown, job: Job<TData>) => { code?: AlertCode; severity?: AlertSeverity } | void;
}

/**
 * Wrap a BullMQ processor so unhandled throws record one alert then
 * re-throw (so BullMQ's normal retry / failed-events flow still fires).
 */
export function withWorkerAlerts<TData, TReturn>(
  options: WithWorkerAlertsOptions<TData>,
  processor: (job: Job<TData>) => Promise<TReturn>,
): (job: Job<TData>) => Promise<TReturn> {
  const successCode = options.code ?? ALERT_CODES.WORKER_UNHANDLED_ERROR;
  return async (job: Job<TData>): Promise<TReturn> => {
    try {
      const result = await processor(job);
      // The CLOSE half — see lib/alerts/recovery.ts. This job just proved the
      // exact (source, code) path the catch below files under still works, so
      // if that row has ALSO been quiet long enough it is retired. Only the
      // wrapper's own code is closed, never a `mapError` code: those are
      // per-entity classes where one entity succeeding says nothing about the
      // one that failed.
      void noteAlertRecovery({ source: options.source, code: successCode });
      return result;
    } catch (err) {
      const mapped = options.mapError?.(err, job);
      await recordAlert({
        severity: mapped?.severity ?? options.severity ?? "ERROR",
        source: options.source,
        code: mapped?.code ?? options.code ?? ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
        context: {
          jobId: job.id,
          jobName: job.name,
          attemptsMade: job.attemptsMade,
          ...(options.buildContext?.(job) ?? {}),
        },
      });
      throw err;
    }
  };
}

// ─── Worker-level event wiring ──────────────────────────────────────────────

export interface AttachWorkerEventAlertsOptions {
  /**
   * Skip the generic WORKER_JOB_FAILED alert on the terminal `failed` event.
   *
   * Set this when the worker's processor is wrapped with `withWorkerAlerts`
   * using a SPECIFIC code (e.g. SCRAPE_FAILED / SCRAPE_RATE_LIMITED). That
   * wrapper already records the terminal throw under its specific code, so the
   * failed-event WORKER_JOB_FAILED alert becomes a redundant SECOND row for the
   * SAME failure — different code ⇒ different fingerprint ⇒ a duplicate that
   * double-logs the ERROR tier and feeds the influx detector.
   *
   * `stalled` alerts are ALWAYS wired regardless — the processor wrapper can't
   * observe a stall (the lock expires without the processor ever acking).
   */
  skipFailedAlert?: boolean;
}

/**
 * Wire the worker's failed + stalled events to recordAlert. Call ONCE per
 * worker instance, right after constructing it.
 *
 * The `failed` event fires after a processor throw _and_ after BullMQ's
 * retry budget is exhausted — so this surfaces the final, terminal failure
 * (the processor wrapper above already recorded the in-flight throw, with
 * the same fingerprint, so the alert's occurrenceCount increments).
 *
 * When the processor wrapper records a DIFFERENT (more specific) code than
 * WORKER_JOB_FAILED, pass `{ skipFailedAlert: true }` so this doesn't file a
 * second, differently-fingerprinted row for the same failure.
 *
 * The `stalled` event fires when the lock expires without the processor
 * acking — typically a crashed worker. It's INFO-level on first stall and
 * gets auto-escalated by the severity logic if it recurs.
 */
export function attachWorkerEventAlerts(
  worker: Worker,
  source: AlertSource,
  options: AttachWorkerEventAlertsOptions = {},
): void {
  if (!options.skipFailedAlert) {
    worker.on("failed", (job, err) => {
      if (!job) return;
      // Fire-and-forget — recordAlert is non-throwing and self-bounded.
      void recordAlert({
        severity: "ERROR",
        source,
        code: ALERT_CODES.WORKER_JOB_FAILED,
        message: err.message,
        error: err,
        context: {
          jobId: job.id,
          jobName: job.name,
          attemptsMade: job.attemptsMade,
          failedReason: job.failedReason,
        },
      });
    });
  }

  // Symmetric close for the two event-sourced alerts above: a completed job is
  // direct evidence both that the queue drains (WORKER_STALLED) and that the
  // processor finishes (WORKER_JOB_FAILED). WORKER_JOB_FAILED is only closed
  // when this wiring is the thing that opens it.
  worker.on("completed", () => {
    if (!options.skipFailedAlert) {
      void noteAlertRecovery({ source, code: ALERT_CODES.WORKER_JOB_FAILED });
    }
    void noteAlertRecovery({ source, code: ALERT_CODES.WORKER_STALLED });
    // WORKER_UNHANDLED_ERROR is what these workers' own processor catch blocks
    // file (`withWorkerAlerts` has no production call site yet), and it is
    // consistently the twin of the WORKER_JOB_FAILED row above — drive-watch
    // carried 329 occurrences of each. Same evidence, same seam: a completed
    // job proves the processor path runs to the end.
    void noteAlertRecovery({
      source,
      code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
    });
  });

  worker.on("stalled", (jobId) => {
    void recordAlert({
      severity: "WARN",
      source,
      code: ALERT_CODES.WORKER_STALLED,
      message: `Job ${jobId} stalled`,
      context: { jobId },
    });
  });
}

// ─── Next.js route wrapper ──────────────────────────────────────────────────

type RouteHandler<Args extends unknown[]> = (...args: Args) => Promise<Response>;

export interface WithRouteAlertsOptions {
  source: AlertSource;
  code?: AlertCode;
  severity?: AlertSeverity;
  /**
   * Optional callback that produces the Response the wrapper returns
   * after recording the alert. Use this when the handler has its own
   * response contract that must be preserved (e.g. Stripe webhook
   * returning 200 to stop retries — pass `() => NextResponse.json({
   * received: true })`). When omitted, the wrapper returns a generic
   * 500. The error is NEVER re-thrown (codex HIGH #7 — the old
   * `preserveResponseOnError` flag re-threw, which gave the framework's
   * default 500, the opposite of preserving the response).
   *
   * IMPORTANT for the Stripe webhook: prefer recording inside the
   * existing catch block instead of wrapping with this helper. The
   * webhook's catch must be in full control of the 200-ack contract.
   */
  onErrorResponse?: (err: unknown) => Response;
}

/**
 * Wrap a Next.js App Router handler. On a throw the wrapper records ONE
 * alert and returns a Response — either the `onErrorResponse` callback's
 * value or a generic 500. The error is NEVER re-thrown — that would
 * defeat the wrapper's purpose by handing failures off to the framework
 * (codex HIGH #7).
 *
 * Handlers with custom-contract responses (Stripe webhook 200-ack) should
 * NOT use this wrapper at all — they should call `recordAlert(...)`
 * directly inside their own catch.
 */
export function withRouteAlerts<Args extends unknown[]>(
  options: WithRouteAlertsOptions,
  handler: RouteHandler<Args>,
): RouteHandler<Args> {
  const successCode = options.code ?? ALERT_CODES.ROUTE_UNHANDLED_ERROR;
  return async (...args: Args): Promise<Response> => {
    try {
      const res = await handler(...args);
      // Only a 2xx is evidence. A handler that returns its own 4xx/5xx has
      // NOT demonstrated the failing path recovered.
      if (res.ok) {
        void noteAlertRecovery({ source: options.source, code: successCode });
      }
      return res;
    } catch (err) {
      await recordAlert({
        severity: options.severity ?? "ERROR",
        source: options.source,
        code: options.code ?? ALERT_CODES.ROUTE_UNHANDLED_ERROR,
        message: err instanceof Error ? err.message : String(err),
        error: err,
      });
      if (options.onErrorResponse) {
        try {
          return options.onErrorResponse(err);
        } catch {
          // Last-ditch fallback if the user's onErrorResponse callback
          // itself throws — still return a Response.
          return NextResponse.json(
            { error: "Internal server error" },
            { status: 500 },
          );
        }
      }
      return NextResponse.json(
        { error: "Internal server error" },
        { status: 500 },
      );
    }
  };
}
