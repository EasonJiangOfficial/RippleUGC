/** REFUSED means this call was rejected locally before HTTP. It does not prove
 * that a previous attempt with the same operation identity did not commit. */
export type SwelloOutcome = "READ_FAILED" | "REFUSED" | "UNKNOWN_COMMIT";
export type SwelloErrorKind =
  | "TIMEOUT"
  | "TRANSPORT"
  | "BACKOFF"
  | "HTTP"
  | "INVALID_RESPONSE"
  | "PAGINATION"
  | "INVALID_INPUT";

/** The raw provider envelope is accessible for reconciliation but deliberately
 * non-enumerable: logging the Error must not print content, captions or tokens. */
export class SwelloError extends Error {
  declare readonly response: unknown;
  constructor(
    readonly kind: SwelloErrorKind,
    readonly outcome: SwelloOutcome,
    readonly status: number | null = null,
    readonly retryAfterMs: number | null = null,
    response?: unknown,
  ) {
    super(
      `Swello ${kind.toLowerCase()} (${outcome.toLowerCase()})${status ? `: HTTP ${status}` : ""}.`,
    );
    this.name = "SwelloError";
    Object.defineProperty(this, "response", {
      value: response,
      enumerable: false,
    });
  }
}

/** Retry-After can be seconds or an HTTP date. It is guidance to the caller,
 * never permission to blindly retry a mutation whose commit is unknown. */
export function swelloRetryAfter(
  value: string | null,
  now = Date.now(),
): number | null {
  if (!value) return null;
  if (/^\d+(?:\.\d+)?$/.test(value.trim()))
    return Math.ceil(Number(value) * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}
