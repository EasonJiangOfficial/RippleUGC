/**
 * lib/community/opportunities/errors.ts — the typed abort error for the
 * Community Opportunities write paths.
 *
 * A route runs its state re-read + transition decision INSIDE the
 * `prisma.$transaction` (under THE ONE LOCK ORDER). When a re-read reveals the
 * operation is illegal (missing/cross-tenant row, disabled feature, illegal
 * transition, full slots, …) the code THROWS one of these — which rolls the
 * transaction back (no partial write) and propagates out. The route's own
 * `catch` maps it to the exact HTTP status/code; anything that is NOT an
 * {@link OpportunityHttpError} (and not a retryable conflict) falls through to
 * `withJsonErrorBoundary` → 500.
 *
 * Kept deliberately tiny + free of `next/server` so it is importable from the
 * pure state-machine helper as well as the route handlers.
 */

/** A mapped HTTP failure raised from inside an opportunity write transaction. */
export class OpportunityHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = "OpportunityHttpError";
    this.status = status;
    this.code = code;
  }
}

export function isOpportunityHttpError(
  err: unknown,
): err is OpportunityHttpError {
  return err instanceof OpportunityHttpError;
}

/** 404 — the community/opportunity/application row is absent or cross-tenant. */
export function notFound(code = "not_found"): OpportunityHttpError {
  return new OpportunityHttpError(404, code);
}

/** 403 — the caller is not (or no longer) a roster member. */
export function forbidden(code = "forbidden"): OpportunityHttpError {
  return new OpportunityHttpError(403, code);
}

/** 409 — an illegal state transition / slots-full / already-closed conflict. */
export function conflict(code: string): OpportunityHttpError {
  return new OpportunityHttpError(409, code);
}
